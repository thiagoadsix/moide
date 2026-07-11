import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import type { AgentAdapter } from '@moide/adapters';
import type { ServerMessage, SessionInfo } from '@moide/protocol';
import type { BackendSession, SessionBackendDriver } from './backends/types.js';
import { createTitleWatcher } from './title-watcher.js';

/** Máximo de scrollback guardado por sessão para replay no attach (~200 KB). */
const MAX_BUFFER_CHARS = 200_000;

export type Subscriber = (msg: ServerMessage) => void;

interface ManagedSession {
  info: SessionInfo;
  session: BackendSession | null;
  buffer: string[];
  bufferChars: number;
  subscribers: Set<Subscriber>;
  disposers: Array<() => void>;
  exitWaiters: Set<() => void>;
}

export class SessionError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = 'SessionError';
  }
}

export class SessionManager {
  private sessions = new Map<string, ManagedSession>();

  constructor(
    private driver: SessionBackendDriver,
    private adapters: Map<string, AgentAdapter>,
    /** Ouvintes globais (todas as conexões) para eventos de ciclo de vida. */
    private broadcastAll: Subscriber,
  ) {}

  list(): SessionInfo[] {
    return [...this.sessions.values()].map((m) => m.info);
  }

  async create(opts: {
    adapterId: string;
    cwd?: string;
    /** Set at launch instead of renamed after the fact — see
     * `AgentAdapter.launch`'s `name` and the `claude-code` adapter's use of
     * `-n`. Also used directly as the initial title below (for adapters
     * with no CLI naming concept, and so the sidebar shows it immediately
     * rather than waiting on the title-watcher's OSC round-trip). */
    name?: string;
    cols: number;
    rows: number;
  }): Promise<SessionInfo> {
    const adapter = this.adapters.get(opts.adapterId);
    if (!adapter) {
      throw new SessionError('adapter_not_found', `Adapter desconhecido: ${opts.adapterId}`);
    }

    const cwd = opts.cwd?.trim() || os.homedir();
    const name = opts.name?.trim() || undefined;
    const spec = await adapter.launch({ cwd, name });
    const env = buildEnv(spec.env);

    const session = this.driver.spawn({
      command: spec.command,
      args: spec.args,
      cwd,
      env,
      cols: opts.cols,
      rows: opts.rows,
    });

    const id = randomUUID();
    const info: SessionInfo = {
      id,
      title: name || `${adapter.label} · ${path.basename(cwd) || cwd}`,
      adapterId: adapter.id,
      cwd,
      command: [spec.command, ...spec.args].join(' '),
      backend: this.driver.id,
      status: 'running',
      exitCode: null,
      createdAt: Date.now(),
    };

    const managed: ManagedSession = {
      info,
      session,
      buffer: [],
      bufferChars: 0,
      subscribers: new Set(),
      disposers: [],
      exitWaiters: new Set(),
    };
    this.sessions.set(id, managed);

    // Observes the PTY's own output for OSC "set terminal title" sequences
    // — the same mechanism Claude Code uses for `-n/--name` and the
    // interactive `/rename` command — so a rename made *inside* the agent
    // is reflected here without any adapter-specific handling.
    const titleWatcher = createTitleWatcher((title) => {
      if (managed.info.title === title) return;
      managed.info = { ...managed.info, title };
      this.broadcastAll({ type: 'session.updated', session: managed.info });
    });
    managed.disposers.push(titleWatcher.dispose);

    managed.disposers.push(
      session.onData((data) => {
        this.appendBuffer(managed, data);
        titleWatcher.feed(data);
        const msg: ServerMessage = { type: 'session.output', sessionId: id, data };
        for (const sub of managed.subscribers) sub(msg);
      }),
    );

    managed.disposers.push(
      session.onExit((exitCode) => {
        managed.info = { ...managed.info, status: 'exited', exitCode };
        managed.session = null;
        for (const dispose of managed.disposers.splice(0)) dispose();
        for (const sub of managed.subscribers) {
          sub({ type: 'session.exit', sessionId: id, exitCode });
        }
        this.broadcastAll({ type: 'session.updated', session: managed.info });
        for (const resolve of managed.exitWaiters.values()) resolve();
        managed.exitWaiters.clear();
      }),
    );

    return info;
  }

  /** Inscreve um cliente na sessão e retorna o scrollback acumulado. */
  attach(sessionId: string, subscriber: Subscriber, cols: number, rows: number): string {
    const managed = this.mustGet(sessionId);
    managed.subscribers.add(subscriber);
    if (managed.session && managed.info.status === 'running') {
      managed.session.resize(cols, rows);
    }
    return managed.buffer.join('');
  }

  detach(sessionId: string, subscriber: Subscriber): void {
    this.sessions.get(sessionId)?.subscribers.delete(subscriber);
  }

  /** Remove um inscrito de todas as sessões (ex.: WebSocket fechou). */
  detachEverywhere(subscriber: Subscriber): void {
    for (const managed of this.sessions.values()) {
      managed.subscribers.delete(subscriber);
    }
  }

  input(sessionId: string, data: string): void {
    const managed = this.mustGet(sessionId);
    if (!managed.session) {
      throw new SessionError('session_exited', 'A sessão já foi encerrada.');
    }
    managed.session.write(data);
  }

  resize(sessionId: string, cols: number, rows: number): void {
    this.sessions.get(sessionId)?.session?.resize(cols, rows);
  }

  /** Sets `title` directly — no PTY involved, so nothing here can race the
   * title-watcher (a themed shell prompt re-emitting its own OSC title on
   * the next redraw would otherwise win that race a moment later). */
  rename(sessionId: string, title: string): void {
    const managed = this.mustGet(sessionId);
    if (managed.info.title === title) return;
    managed.info = { ...managed.info, title };
    this.broadcastAll({ type: 'session.updated', session: managed.info });
  }

  kill(sessionId: string): void {
    const managed = this.mustGet(sessionId);
    if (!managed.session) {
      throw new SessionError('session_exited', 'A sessão já foi encerrada.');
    }
    managed.session.kill();
    // O evento onExit cuida de status/broadcast.
  }

  /**
   * Resolves once the session has actually exited, or after `timeoutMs` —
   * whichever comes first (logs and proceeds rather than hanging forever
   * on a stuck process). `kill()` only requests termination; the PTY exit
   * is observed asynchronously via `onExit`, so callers that need the
   * process gone before touching its cwd (e.g. deleting a workspace's
   * worktree) must await this instead of assuming `kill()` was enough.
   */
  async waitForExit(sessionId: string, timeoutMs: number): Promise<void> {
    const managed = this.mustGet(sessionId);
    if (!managed.session) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        console.warn(
          `[agent-host] session ${sessionId} didn't exit within ${timeoutMs}ms — proceeding anyway`,
        );
        resolve();
      }, timeoutMs);
      managed.exitWaiters.add(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /** Remove da lista uma sessão já encerrada. */
  remove(sessionId: string): void {
    const managed = this.mustGet(sessionId);
    if (managed.info.status === 'running') {
      throw new SessionError('session_running', 'Encerre a sessão antes de removê-la.');
    }
    this.sessions.delete(sessionId);
    this.broadcastAll({ type: 'session.removed', sessionId });
  }

  /** Encerramento limpo do daemon: mata tudo que estiver rodando. */
  disposeAll(): void {
    for (const managed of this.sessions.values()) {
      managed.session?.kill();
    }
    this.sessions.clear();
  }

  private mustGet(sessionId: string): ManagedSession {
    const managed = this.sessions.get(sessionId);
    if (!managed) {
      throw new SessionError('session_not_found', `Sessão não encontrada: ${sessionId}`);
    }
    return managed;
  }

  private appendBuffer(managed: ManagedSession, data: string): void {
    managed.buffer.push(data);
    managed.bufferChars += data.length;
    while (managed.bufferChars > MAX_BUFFER_CHARS && managed.buffer.length > 1) {
      const removed = managed.buffer.shift()!;
      managed.bufferChars -= removed.length;
    }
  }
}

/** `process.env` sem `undefined` + overrides do adapter + TERM correto. */
function buildEnv(extra?: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  Object.assign(env, extra ?? {});
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  return env;
}
