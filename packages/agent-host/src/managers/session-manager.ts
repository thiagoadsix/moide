import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentAdapter } from '@moide/adapters';
import type { AdapterLaunchOptions, ServerMessage, SessionInfo } from '@moide/protocol';
import type { BackendSession, SessionBackendDriver } from '../backends/types.js';
import {
  ensureSessionUsageDir,
  readJsonFile,
  sessionUsageFilePath,
  sessionsFilePath,
  tmuxExitStatusFilePath,
  writeJsonFile,
} from '../lib/config.js';
import { createTitleWatcher } from '../watchers/title-watcher.js';

/** Máximo de scrollback guardado por sessão para replay no attach (~200 KB). */
const MAX_BUFFER_CHARS = 200_000;
/** Where dropped files land — the OS temp dir, never the session's own cwd,
 * so a drop never dirties the user's actual git worktree. */
const DROP_FILE_DIR_NAME = 'moide-drops';
const MAX_DROP_FILE_BYTES = 25 * 1024 * 1024;

export type Subscriber = (msg: ServerMessage) => void;

interface ManagedSession {
  info: SessionInfo;
  session: BackendSession | null;
  buffer: string[];
  bufferChars: number;
  subscribers: Set<Subscriber>;
  disposers: Array<() => void>;
  exitWaiters: Set<() => void>;
  /** Last-known terminal geometry, tracked so a persisted session reattaches
   * at the right size after a daemon restart instead of flashing 80x24 until
   * the next resize. Updated on every attach/resize. */
  cols: number;
  rows: number;
  /** Immutable backend-native id (tmux `#{session_id}`) captured at spawn —
   * the canonical target for detached driver operations (`sendKeys`). Kept
   * here rather than read off `session`: `reattach()` can't recapture it
   * (see `BackendSession.nativeId`), so after a restart it comes back from
   * the persisted entry instead. `undefined` on `pty`. */
  nativeId?: string;
}

/** What actually survives a daemon restart — mirrors
 * `WorkspaceManager`'s `PersistedWorkspace`. Only written for sessions on a
 * backend with `caps.survivesDaemonRestart` (a `pty` session has no
 * `backendSessionId` to reattach to, so persisting it would just be a
 * zombie row `reconcile()` immediately drops on the next boot — skipped
 * entirely instead, see `persist()`). `status`/`exitCode` aren't persisted:
 * a restored entry is assumed running until `reconcile()`'s `reattach()`
 * call proves otherwise. */
interface PersistedSession {
  id: string;
  title: string;
  adapterId: string;
  cwd: string;
  command: string;
  backend: SessionInfo['backend'];
  backendSessionId: string;
  createdAt: number;
  /** Last-known geometry so `reconcile()` reattaches at the right size.
   * Optional: entries written before size was tracked lack it and fall back
   * to 80x24 in `reconcile()`. */
  cols?: number;
  rows?: number;
  /** Immutable tmux `#{session_id}` captured at spawn. Persisted because the
   * reattach path can't recapture it — without this, `sendKeys` targeting
   * (`backendNativeId()`) would be lost after a daemon restart. Optional:
   * entries written before teams lack it, and `readJsonFile` is a plain
   * `JSON.parse` cast, so old files keep parsing unchanged. */
  nativeId?: string;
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
    /** Reads Settings' `adapterLaunchOptions` entry for a given adapter —
     * same closure-injection style as `WorkspaceManager`'s
     * `getDefaultBaseBranch`. An adapter with no configured entry (the
     * common case) gets `{ options: {}, extraArgs: [] }`, which every
     * `AgentAdapter.launch()` implementation treats as "use my defaults". */
    private getAdapterLaunchOptions: (adapterId: string) => AdapterLaunchOptions,
    /** Whether the per-session usage badge is enabled in Settings — read live
     * at launch time so a session started while it's on gets usage capture
     * wired up (adapters honor it via the `captureUsage` launch flag). Same
     * closure-injection style as `getAdapterLaunchOptions`. Optional so
     * existing callers/tests that don't care compile unchanged. */
    private getContextCaptureEnabled: () => boolean = () => false,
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
    /** Rendered role instruction for a team member — threaded to
     * `adapter.launch`, which maps it to its own mechanism (claude-code:
     * `--append-system-prompt`) or ignores it. Omitted for normal sessions,
     * which keeps their launch args byte-identical. */
    roleInstruction?: string;
    /** Human-meaningful backend session name (`<team>--<member>`) — threaded
     * to `driver.spawn` as `sessionName`; the driver still applies its own
     * namespace prefix. Omitted → the driver picks a random name, unchanged. */
    backendSessionName?: string;
    /** Backend-native metadata tags (`@team`/`@role`/`@member` as tmux user
     * options); drivers with no native store ignore them. */
    tags?: Record<string, string>;
  }): Promise<SessionInfo> {
    const adapter = this.adapters.get(opts.adapterId);
    if (!adapter) {
      throw new SessionError('adapter_not_found', `Adapter desconhecido: ${opts.adapterId}`);
    }

    const cwd = opts.cwd?.trim() || os.homedir();
    const name = opts.name?.trim() || undefined;
    const { options: launchOptions, extraArgs } = this.getAdapterLaunchOptions(opts.adapterId);

    // Minted before launch so `MOIDE_SESSION_ID` can go into the agent's env,
    // letting an adapter write its usage snapshot to `<id>.json` and the
    // watcher map it straight back to this session.
    const id = randomUUID();
    const captureUsage = this.getContextCaptureEnabled();
    const spec = await adapter.launch({
      cwd,
      name,
      launchOptions,
      extraArgs,
      captureUsage,
      roleInstruction: opts.roleInstruction,
    });

    // Injected for every session regardless of adapter (generic); an adapter
    // with no usage mechanism simply never writes the file.
    const statusDir = ensureSessionUsageDir();
    // The per-session allow-list delta (adapter env + injected `MOIDE_*` vars),
    // kept separate from the full base env: the tmux driver passes *only* this
    // via `-e` (never the whole parent env, which would be world-readable via
    // `tmux show-environment`), while the pty driver merges it into the base —
    // so the resulting pty env is byte-for-byte what it was before the split.
    const sessionEnv: Record<string, string> = {
      ...spec.env,
      MOIDE_SESSION_ID: id,
      MOIDE_STATUS_DIR: statusDir,
    };

    const session = this.driver.spawn({
      command: spec.command,
      args: spec.args,
      cwd,
      env: buildEnv(),
      sessionEnv,
      cols: opts.cols,
      rows: opts.rows,
      sessionName: opts.backendSessionName,
      tags: opts.tags,
    });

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

    this.register(id, info, session, '', opts.cols, opts.rows);
    // Return the *registered* info, not the local one: `register` enriches it
    // with `attachCommand` (tmux). Returning `info` here would ship a
    // `session.created` without it, so the UI's attach affordance wouldn't
    // appear until the next `session.list` (reconnect). See `register`.
    return this.mustGet(id).info;
  }

  /** Immutable backend-native id (tmux `#{session_id}`) for detached driver
   * operations addressed at the live server (`driver.sendKeys`) — the
   * canonical target: names can be renamed/ambiguous, ids never are.
   * `undefined` for `pty` sessions, sessions persisted before the id was
   * tracked, or an unknown/removed `sessionId` (deliberately tolerant — the
   * caller's send is best-effort either way). */
  backendNativeId(sessionId: string): string | undefined {
    return this.sessions.get(sessionId)?.nativeId;
  }

  /** Feeds an adapter-native usage snapshot (raw parsed JSON from the session's
   * status file) into the session's `usage` bag and broadcasts it. Called by
   * the usage watcher. Delegates the shape → generic-bag mapping to the
   * session's own adapter (`parseUsage`); a `null`/absent parser or unchanged
   * bag is a no-op, so partial writes never clobber a good value. */
  applyUsage(sessionId: string, raw: unknown): void {
    const managed = this.sessions.get(sessionId);
    if (!managed) return;
    const adapter = this.adapters.get(managed.info.adapterId);
    const bag = adapter?.parseUsage?.(raw);
    if (!bag) return;
    // Skip the broadcast when nothing actually changed (statusLine fires often).
    if (JSON.stringify(managed.info.usage) === JSON.stringify(bag)) return;
    managed.info = { ...managed.info, usage: bag };
    this.broadcastAll({ type: 'session.updated', session: managed.info });
  }

  /** Spawns a raw command as a fully-tracked streaming session, bypassing
   * `adapter.launch` entirely — used for worktree setup scripts, which run
   * an arbitrary `bash -lc '…'` rather than an agent. Reuses `register()`
   * so buffering, replay-on-attach, title-watching and the `session.exit`
   * broadcast all behave identically to a normal session. Returns the
   * `SessionInfo` plus `exited`, a promise resolving with the process exit
   * code when it finishes (so the caller can decide whether to launch the
   * agent next). `adapterId` is metadata only (grouping/label) — no adapter
   * is looked up. */
  spawnCommand(opts: {
    command: string;
    args: string[];
    cwd: string;
    env?: Record<string, string>;
    title: string;
    adapterId: string;
    cols: number;
    rows: number;
  }): { info: SessionInfo; exited: Promise<number | null> } {
    const session = this.driver.spawn({
      command: opts.command,
      args: opts.args,
      cwd: opts.cwd,
      env: buildEnv(),
      // Same split as `create()`: the caller's extra vars are the per-session
      // allow-list (tmux `-e`), merged into the base env for pty — so a pty
      // setup script's env is unchanged.
      sessionEnv: opts.env ?? {},
      cols: opts.cols,
      rows: opts.rows,
    });

    const id = randomUUID();
    const info: SessionInfo = {
      id,
      title: opts.title,
      adapterId: opts.adapterId,
      cwd: opts.cwd,
      command: [opts.command, ...opts.args].join(' '),
      backend: this.driver.id,
      status: 'running',
      exitCode: null,
      createdAt: Date.now(),
    };

    this.register(id, info, session, '', opts.cols, opts.rows);

    const managed = this.sessions.get(id)!;
    const exited = new Promise<number | null>((resolve) => {
      // A session that somehow already exited (shouldn't happen right after
      // spawn, but guard anyway) resolves immediately rather than hanging.
      if (managed.info.status === 'exited') {
        resolve(managed.info.exitCode);
        return;
      }
      managed.exitWaiters.add(() => resolve(managed.info.exitCode));
    });
    return { info, exited };
  }

  /** Restores tmux-backed sessions a *previous* daemon process left running
   * — the counterpart to `WorkspaceManager.init()`, called once from
   * `index.ts` before the server starts accepting connections. A no-op on
   * the `pty` driver (nothing was ever persisted for it, see `persist()`)
   * or when nothing was persisted. Never throws — a session that can't be
   * reattached is dropped, not fatal to daemon startup. */
  async reconcile(): Promise<void> {
    const persisted = readJsonFile<PersistedSession[]>(sessionsFilePath(), []);
    // Sweep orphan `<name>.exit` files not tied to any persisted session before
    // touching anything — most notably the `detectTmux` probe's own pane-died
    // file (written during detect, before the exit-watcher is even up), plus
    // strays from a prior daemon whose session is long gone. Persisted names are
    // kept, so a session that died-while-down still gets processed by the loop
    // below. Only the tmux backend uses this dir.
    if (this.driver.caps.survivesDaemonRestart) {
      this.sweepOrphanExitFiles(new Set(persisted.map((e) => e.backendSessionId)));
    }
    if (persisted.length === 0) return;

    let reattached = 0;
    let exited = 0;
    for (const entry of persisted) {
      // A leftover `<name>.exit` means the command died while the daemon was
      // down (the `pane-died` hook recorded its real code): reconcile it as
      // exited-with-code and clean up the dead pane, rather than reattaching a
      // live client to a corpse. Checked BEFORE reattach on purpose.
      const leftoverCode = this.readLeftoverExit(entry.backendSessionId);
      if (leftoverCode !== undefined) {
        this.registerExited(entry, leftoverCode);
        this.driver.killSession?.(entry.backendSessionId);
        fs.rm(tmuxExitStatusFilePath(entry.backendSessionId), { force: true }, () => {});
        exited++;
        continue;
      }

      // Real geometry from the persisted entry; 80x24 only for old entries
      // saved before size was tracked.
      const cols = entry.cols ?? 80;
      const rows = entry.rows ?? 24;
      const session = this.driver.reattach?.(entry.backendSessionId, cols, rows) ?? null;
      if (!session) continue;
      const info: SessionInfo = {
        id: entry.id,
        title: entry.title,
        adapterId: entry.adapterId,
        cwd: entry.cwd,
        command: entry.command,
        backend: this.driver.id,
        status: 'running',
        exitCode: null,
        createdAt: entry.createdAt,
      };
      const scrollback = (await this.driver.captureScrollback?.(entry.backendSessionId)) ?? '';
      this.register(entry.id, info, session, scrollback, cols, rows, entry.nativeId);
      reattached++;
    }
    const dropped = persisted.length - reattached - exited;
    console.log(
      `[session-manager] reconcile: ${reattached} reattached, ${exited} exited-while-down, ${dropped} dropped (no longer alive)`,
    );
    // Prunes dropped/exited entries from disk immediately, rather than waiting
    // for the next unrelated mutation to happen to overwrite the file.
    this.persist();
  }

  /** Deletes `<name>.exit` files in the exit-status dir whose tmux session name
   * isn't among `keep` — orphans from the detect probe or a prior daemon whose
   * session no longer exists. Best-effort; a missing dir is a no-op. */
  private sweepOrphanExitFiles(keep: Set<string>): void {
    const dir = path.dirname(tmuxExitStatusFilePath('_'));
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      return; // dir absent (nothing recorded yet) — nothing to sweep
    }
    for (const file of entries) {
      if (!file.endsWith('.exit')) continue;
      if (keep.has(file.slice(0, -'.exit'.length))) continue;
      fs.rm(path.join(dir, file), { force: true }, () => {});
    }
  }

  /** Reads a leftover tmux exit file left by the `pane-died` hook. Returns the
   * parsed exit code, `null` if the file exists but is empty/malformed (exited,
   * code unknown), or `undefined` if there's no file (the session is still
   * alive and should be reattached). */
  private readLeftoverExit(backendSessionName: string): number | null | undefined {
    let raw: string;
    try {
      raw = fs.readFileSync(tmuxExitStatusFilePath(backendSessionName), 'utf8');
    } catch {
      return undefined; // no leftover — session is (or was) alive
    }
    const parsed = Number.parseInt(raw.trim(), 10);
    return Number.isFinite(parsed) ? parsed : null;
  }

  /** Adds a session that died while the daemon was down straight to the map in
   * its terminal `exited` state — no `BackendSession`, no watchers, nothing to
   * dispose. The server isn't up yet during `reconcile()`, so the first
   * `hello` carries it; the user sees `exited (code)` and can remove it. */
  private registerExited(entry: PersistedSession, exitCode: number | null): void {
    const info: SessionInfo = {
      id: entry.id,
      title: entry.title,
      adapterId: entry.adapterId,
      cwd: entry.cwd,
      command: entry.command,
      backend: this.driver.id,
      status: 'exited',
      exitCode,
      createdAt: entry.createdAt,
    };
    this.sessions.set(entry.id, {
      info,
      session: null,
      buffer: [],
      bufferChars: 0,
      subscribers: new Set(),
      disposers: [],
      exitWaiters: new Set(),
      cols: entry.cols ?? 80,
      rows: entry.rows ?? 24,
    });
  }

  /** Wires a freshly spawned or reattached `BackendSession` into a tracked
   * `ManagedSession` — shared by `create()` and `reconcile()` so the
   * output/exit/title-watcher plumbing only exists once. `initialBuffer`
   * seeds replay-on-attach scrollback for a reattached session (empty for a
   * brand new one — there's nothing to seed). */
  private register(
    id: string,
    info: SessionInfo,
    session: BackendSession,
    initialBuffer = '',
    cols = 80,
    rows = 24,
    /** Persisted `nativeId` for a reattached session — `reattach()` returns
     * it as `undefined` (only a fresh spawn captures it), so `reconcile()`
     * threads the value it persisted at spawn time back in here. */
    persistedNativeId?: string,
  ): void {
    // Fill `attachCommand` for any backend that supports external attach (tmux
    // exposes `externalAttachCommand`; pty doesn't, so it stays undefined) —
    // the manager stays backend-agnostic by going through the driver method.
    const attachCommand = session.backendSessionId
      ? this.driver.externalAttachCommand?.(session.backendSessionId)
      : undefined;
    const managed: ManagedSession = {
      info: attachCommand ? { ...info, attachCommand } : info,
      session,
      buffer: initialBuffer ? [initialBuffer] : [],
      bufferChars: initialBuffer.length,
      subscribers: new Set(),
      disposers: [],
      exitWaiters: new Set(),
      cols,
      rows,
      nativeId: session.nativeId ?? persistedNativeId,
    };
    this.sessions.set(id, managed);

    // Observes the PTY's own output for OSC "set terminal title" sequences
    // — the same mechanism Claude Code uses for `-n/--name` and the
    // interactive `/rename` command — so a rename made *inside* the agent
    // is reflected here without any adapter-specific handling. Gated on the
    // adapter opting in via `dynamicTitle`: a raw shell's themed prompt
    // re-emits its own OSC title on every redraw, which would clobber the
    // assigned session name, so its title stays fixed (`session.rename`
    // still updates it directly). Setup-script sessions (no adapter) keep
    // their fixed title too.
    const dynamicTitle = this.adapters.get(info.adapterId)?.dynamicTitle === true;
    const titleWatcher = dynamicTitle
      ? createTitleWatcher((title) => {
          if (managed.info.title === title) return;
          managed.info = { ...managed.info, title };
          this.persist();
          this.broadcastAll({ type: 'session.updated', session: managed.info });
        })
      : null;
    if (titleWatcher) managed.disposers.push(titleWatcher.dispose);

    managed.disposers.push(
      session.onData((data) => {
        this.appendBuffer(managed, data);
        titleWatcher?.feed(data);
        const msg: ServerMessage = { type: 'session.output', sessionId: id, data };
        for (const sub of managed.subscribers) sub(msg);
      }),
    );

    // The attach client's own exit is now only a *fallback* liveness signal
    // (e.g. the session was killed out from under us, or the tmux server died):
    // under `remain-on-exit on` the client doesn't even exit when the program
    // does — the real code arrives via the `pane-died` hook → `applyBackendExit`
    // instead. `finalizeExit` is record-once, so whichever fires first wins and
    // the other is a no-op (tolerating the kill-session ↔ hook race).
    managed.disposers.push(session.onExit((exitCode) => this.finalizeExit(id, exitCode)));

    this.persist();
  }

  /** Transitions a session to its terminal `exited` state exactly once —
   * shared by the attach-client `onExit` fallback and `applyBackendExit`, so
   * whichever observes the exit first records it and the second is a no-op.
   * Disposes watchers, notifies subscribers/waiters, persists and broadcasts. */
  private finalizeExit(id: string, exitCode: number | null): void {
    const managed = this.sessions.get(id);
    if (!managed || managed.info.status === 'exited') return; // record-once
    managed.info = { ...managed.info, status: 'exited', exitCode };
    managed.session = null;
    for (const dispose of managed.disposers.splice(0)) dispose();
    for (const sub of managed.subscribers) {
      sub({ type: 'session.exit', sessionId: id, exitCode });
    }
    this.persist();
    this.broadcastAll({ type: 'session.updated', session: managed.info });
    for (const resolve of managed.exitWaiters.values()) resolve();
    managed.exitWaiters.clear();
  }

  /** Records a tmux-backed session's *real* exit code, sourced from the
   * `pane-died` hook via the exit-watcher (keyed by tmux session name, not the
   * moIDE session id). Record-once via `finalizeExit`; then kills the session
   * so the dead-but-lingering pane (`remain-on-exit on`) is reaped, and unlinks
   * the exit file. Safe against the kill-session ↔ hook race and orphan files:
   * an unknown or already-exited name just clears the file and returns. */
  applyBackendExit(backendSessionName: string, code: number | null): void {
    // Always clear the file so the exit-status dir can't accumulate, even for
    // an orphan (session already removed) or an already-recorded exit.
    fs.rm(tmuxExitStatusFilePath(backendSessionName), { force: true }, () => {});
    const entry = [...this.sessions.entries()].find(
      ([, m]) => m.session?.backendSessionId === backendSessionName,
    );
    if (!entry) return;
    const [id, managed] = entry;
    if (managed.info.status === 'exited') return; // record-once
    const backend = managed.session; // capture before finalizeExit nulls it
    this.finalizeExit(id, code);
    // Reap the dead pane now that the real code is recorded. The attach
    // client's onExit then fires and is a no-op (already exited above).
    backend?.kill();
  }

  /** Inscreve um cliente na sessão e retorna o scrollback acumulado. */
  attach(sessionId: string, subscriber: Subscriber, cols: number, rows: number): string {
    const managed = this.mustGet(sessionId);
    managed.subscribers.add(subscriber);
    if (managed.session && managed.info.status === 'running') {
      managed.cols = cols;
      managed.rows = rows;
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

  /** Writes a dropped file's bytes to a temp path and returns it — the
   * browser gives the UI a `File` blob with no real filesystem path (and
   * Tauri's own native drag-drop, which does expose one, is off — see the
   * `session.dropFile` protocol comment), so this is the only way to hand
   * the PTY something it can actually open. `name` is client-supplied, so
   * only its basename is trusted — a `../../` in it would otherwise let a
   * drop write outside the temp dir. */
  async dropFile(sessionId: string, name: string, dataBase64: string): Promise<string> {
    this.mustGet(sessionId);
    const buffer = Buffer.from(dataBase64, 'base64');
    if (buffer.byteLength > MAX_DROP_FILE_BYTES) {
      throw new SessionError(
        'drop_file_too_large',
        `File too large (max ${Math.floor(MAX_DROP_FILE_BYTES / (1024 * 1024))}MB).`,
      );
    }
    const safeName = path.basename(name).trim() || 'file';
    const dir = path.join(os.tmpdir(), DROP_FILE_DIR_NAME);
    await fs.promises.mkdir(dir, { recursive: true });
    const filePath = path.join(dir, `${randomUUID()}-${safeName}`);
    await fs.promises.writeFile(filePath, buffer);
    return filePath;
  }

  resize(sessionId: string, cols: number, rows: number): void {
    const managed = this.sessions.get(sessionId);
    if (!managed) return;
    // Track geometry even if there's no live backend to resize, so the last
    // size persists for a future reattach.
    managed.cols = cols;
    managed.rows = rows;
    managed.session?.resize(cols, rows);
  }

  /** Sets `title` directly — no PTY involved, so nothing here can race the
   * title-watcher (a themed shell prompt re-emitting its own OSC title on
   * the next redraw would otherwise win that race a moment later). */
  rename(sessionId: string, title: string): void {
    const managed = this.mustGet(sessionId);
    if (managed.info.title === title) return;
    managed.info = { ...managed.info, title };
    this.persist();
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
    // Best-effort: drop the session's usage snapshot so the dir doesn't grow
    // unbounded and a stale file can't be re-read for a recycled id.
    fs.rm(sessionUsageFilePath(sessionId), { force: true }, () => {});
    this.persist();
    this.broadcastAll({ type: 'session.removed', sessionId });
  }

  /** Daemon shutdown. For `pty` (the common case), sessions can't outlive
   * the daemon anyway, so this kills them outright — same as always.
   * For `tmux`, this deliberately does NOT kill anything: the actual
   * session lives in tmux's own server process, entirely independent of
   * ours, and only our `attach-session` *client* dies here (its normal,
   * non-detached exit alongside the daemon) — which just disconnects, the
   * same as a user closing the window. Killing it here would defeat the
   * entire point of this driver. */
  disposeAll(): void {
    if (!this.driver.caps.survivesDaemonRestart) {
      for (const managed of this.sessions.values()) {
        managed.session?.kill();
      }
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

  /** Persists every currently-tracked session whose backend can actually
   * survive a restart (mirrors `WorkspaceManager.persist()`) — a `pty`
   * session has no `backendSessionId` to reattach to, so writing it would
   * just leave a zombie row `reconcile()` drops right back out on the next
   * boot; skipped up front instead. Called after every mutation that
   * touches a persisted field (create, rename/title-watcher, exit,
   * remove) — same as `WorkspaceManager`, there's no batching/debounce,
   * each is already a low-frequency, user-triggered event. */
  private persist(): void {
    if (!this.driver.caps.survivesDaemonRestart) return;
    const entries: PersistedSession[] = [];
    for (const managed of this.sessions.values()) {
      const { info, session } = managed;
      if (info.status !== 'running' || !session?.backendSessionId) continue;
      entries.push({
        id: info.id,
        title: info.title,
        adapterId: info.adapterId,
        cwd: info.cwd,
        command: info.command,
        backend: info.backend,
        backendSessionId: session.backendSessionId,
        createdAt: info.createdAt,
        cols: managed.cols,
        rows: managed.rows,
        // `undefined` is dropped by JSON.stringify, so non-team entries keep
        // their exact pre-teams shape on disk.
        nativeId: managed.nativeId,
      });
    }
    writeJsonFile(sessionsFilePath(), entries);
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
