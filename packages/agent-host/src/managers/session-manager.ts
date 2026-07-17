import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentAdapter } from '@moide/adapters';
import type { AdapterLaunchOptions, ServerMessage, SessionInfo } from '@moide/protocol';
import type { BackendSession, SessionBackendDriver } from '../backends/types.js';
import {
  ACTIVITY_SWEEP_MS,
  ensureSessionUsageDir,
  ensureTranscriptsDir,
  IDLE_AFTER_MS,
  readJsonFile,
  SENDTEXT_MAX_BYTES,
  sessionUsageFilePath,
  sessionsFilePath,
  tmuxExitStatusFilePath,
  transcriptFilePath,
  writeJsonFile,
} from '../lib/config.js';
import { createBelScanner, sanitizeTextPayload } from '../lib/term-scan.js';
import { createTitleWatcher } from '../watchers/title-watcher.js';

/** Max scrollback kept per session for replay-on-attach (~200 KB). */
const MAX_BUFFER_CHARS = 200_000;
/** Where dropped files land — the OS temp dir, never the session's own cwd,
 * so a drop never dirties the user's actual git worktree. */
const DROP_FILE_DIR_NAME = 'moide-drops';
const MAX_DROP_FILE_BYTES = 25 * 1024 * 1024;

export type Subscriber = (msg: ServerMessage) => void;

type ActivityState = NonNullable<SessionInfo['activity']>;

/** One pending `awaitFirstSettle` caller — cleaned up on resolve and on
 * session removal. */
interface SettleWaiter {
  onActivity: () => void;
  finish: (result: 'settled' | 'timeout') => void;
}

interface ManagedSession {
  info: SessionInfo;
  session: BackendSession | null;
  buffer: string[];
  bufferChars: number;
  subscribers: Set<Subscriber>;
  disposers: Array<() => void>;
  exitWaiters: Set<() => void>;
  /** Last-known terminal geometry, tracked so a persisted session reattaches
   * at the right size after a daemon restart instead of flashing 80x24. */
  cols: number;
  rows: number;
  /** Immutable backend-native id (tmux `#{session_id}`) captured at spawn —
   * the canonical target for detached driver operations. `reattach()` can't
   * recapture it, so restarts restore it from persistence. `undefined` on `pty`. */
  nativeId?: string;
  /** Backend session NAME, kept here because exit nulls `session` — `remove()`
   * still needs it to locate the transcript file to delete. */
  backendSessionId?: string;
  /** Lazy per-session BEL scanner — OSC-open state must persist across chunks. */
  belScanner?: (chunk: Buffer) => boolean;
  /** Daemon-side transcript tee, opened only when the driver keeps no native
   * transcript (pty) AND session history is enabled in Settings. */
  transcriptStream?: fs.WriteStream;
}

/** What survives a daemon restart (mirrors `WorkspaceManager`'s
 * `PersistedWorkspace`) — only written for backends with
 * `caps.survivesDaemonRestart`. `status`/`exitCode` aren't persisted: a
 * restored entry is assumed running until `reconcile()` proves otherwise. */
interface PersistedSession {
  id: string;
  title: string;
  adapterId: string;
  cwd: string;
  command: string;
  backend: SessionInfo['backend'];
  backendSessionId: string;
  createdAt: number;
  /** Optional: entries written before size was tracked fall back to 80x24. */
  cols?: number;
  rows?: number;
  /** Immutable tmux `#{session_id}` — persisted because `reattach()` can't
   * recapture it. Optional (and dropped by JSON.stringify when `undefined`)
   * so pre-teams files keep parsing and keep their on-disk shape. */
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
  private settleWaiters = new Map<string, Set<SettleWaiter>>();
  /** Sessions with an in-flight respawn, so a double-click can't fire a second
   * `respawn-pane -k` that would kill the freshly restarted process. */
  private respawning = new Set<string>();
  /** ONE idle-demotion sweep for all sessions — never a timer per session.
   * `unref()` so it never keeps the daemon process alive on its own. */
  private readonly activitySweepTimer = setInterval(
    () => this.sweepIdleActivity(),
    ACTIVITY_SWEEP_MS,
  ).unref();

  constructor(
    private driver: SessionBackendDriver,
    private adapters: Map<string, AgentAdapter>,
    /** Global listeners (every connection) for lifecycle events. */
    private broadcastAll: Subscriber,
    /** Reads Settings' `adapterLaunchOptions` entry for an adapter; a missing
     * entry means `{ options: {}, extraArgs: [] }` — "use adapter defaults". */
    private getAdapterLaunchOptions: (adapterId: string) => AdapterLaunchOptions,
    /** Whether the usage badge is enabled in Settings — read live at launch
     * time; optional so callers/tests that don't care compile unchanged. */
    private getContextCaptureEnabled: () => boolean = () => false,
    /** Whether Settings' session-history retention is on — read live, so
     * remove/sweep decisions honor the value at the moment they run. */
    private getSessionHistoryEnabled: () => boolean = () => false,
  ) {}

  list(): SessionInfo[] {
    return [...this.sessions.values()].map((m) => m.info);
  }

  async create(opts: {
    adapterId: string;
    cwd?: string;
    /** Set at launch (see `AgentAdapter.launch`'s `name`) and used as the
     * initial title, so the sidebar shows it before the title-watcher's OSC
     * round-trip. */
    name?: string;
    cols: number;
    rows: number;
    /** Rendered role instruction for a team member — mapped by the adapter
     * (claude-code: `--append-system-prompt`) or ignored. Omitted for normal
     * sessions, keeping their launch args byte-identical. */
    roleInstruction?: string;
    /** Human-meaningful backend session name (`<team>--<member>`); the driver
     * still applies its own namespace prefix. Omitted → random name. */
    backendSessionName?: string;
    /** Backend-native metadata tags (`@team`/`@role`/`@member` as tmux user
     * options); drivers with no native store ignore them. */
    tags?: Record<string, string>;
    /** Extra per-session env merged into `sessionEnv` (e.g. a team member's gate
     * identity `MOIDE_MEMBER_SLUG`/`MOIDE_GATES_DIR`). */
    env?: Record<string, string>;
  }): Promise<SessionInfo> {
    const adapter = this.adapters.get(opts.adapterId);
    if (!adapter) {
      throw new SessionError('adapter_not_found', `Adapter desconhecido: ${opts.adapterId}`);
    }

    const cwd = opts.cwd?.trim() || os.homedir();
    const name = opts.name?.trim() || undefined;
    const { options: launchOptions, extraArgs } = this.getAdapterLaunchOptions(opts.adapterId);

    /** Minted before launch so `MOIDE_SESSION_ID` can go into the agent's env,
     * letting the usage watcher map `<id>.json` straight back to this session. */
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

    const statusDir = ensureSessionUsageDir();
    /** The per-session allow-list delta on top of the base env — see
     * `SpawnOptions.sessionEnv` for the tmux `-e` vs pty merge contract. */
    const sessionEnv: Record<string, string> = {
      ...spec.env,
      ...opts.env,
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
    return this.mustGet(id).info;
  }

  /** Immutable backend-native id (tmux `#{session_id}`) for detached driver
   * operations — names can be renamed/ambiguous, ids never are. `undefined`
   * for `pty`, entries persisted before ids were tracked, or unknown/removed
   * ids (deliberately tolerant — callers are best-effort). */
  backendNativeId(sessionId: string): string | undefined {
    return this.sessions.get(sessionId)?.nativeId;
  }

  /** Resolves the internal session id for a backend session NAME. Uses the
   * exit-surviving `backendSessionId` copy (not the live `session`, which exit
   * nulls), so it still maps after the session ends — the team gate wiring
   * needs this from the exit path, which fires once the session is already
   * finalized. `undefined` when no session carries that name. */
  sessionIdByBackendName(backendSessionName: string): string | undefined {
    for (const [id, managed] of this.sessions) {
      if (managed.backendSessionId === backendSessionName) return id;
    }
    return undefined;
  }

  /** Absolute path of the session's transcript, or `undefined` when the
   * backend keeps none (`pty`). Keyed by the exit-surviving name copy, so an
   * ended session's transcript stays resolvable until `remove()` (OBS-01).
   * Unknown sessions throw `session_not_found`, like every session route. */
  transcriptPath(sessionId: string): string | undefined {
    const managed = this.mustGet(sessionId);
    return managed.backendSessionId
      ? this.driver.transcriptPath?.(managed.backendSessionId)
      : undefined;
  }

  /** Visible-screen snapshot via the driver — `''` when the backend can't
   * capture (`pty`) or the capture fails (dead session): absence is normal,
   * only an unknown `sessionId` throws (OBS-09). */
  async capturePreview(sessionId: string): Promise<string> {
    const managed = this.mustGet(sessionId);
    if (!managed.backendSessionId || !this.driver.capturePreview) return '';
    try {
      return await this.driver.capturePreview(managed.backendSessionId);
    } catch {
      return '';
    }
  }

  /** Feeds an adapter-native usage snapshot into the session's `usage` bag and
   * broadcasts it — called by the usage watcher. The session's own adapter maps
   * the shape (`parseUsage`); a null parse or unchanged bag is a no-op, so
   * partial writes never clobber a good value. */
  applyUsage(sessionId: string, raw: unknown): void {
    const managed = this.sessions.get(sessionId);
    if (!managed) return;
    const adapter = this.adapters.get(managed.info.adapterId);
    const bag = adapter?.parseUsage?.(raw);
    if (!bag) return;
    if (JSON.stringify(managed.info.usage) === JSON.stringify(bag)) return;
    managed.info = { ...managed.info, usage: bag };
    this.broadcastAll({ type: 'session.updated', session: managed.info });
  }

  /** Feeds appended transcript bytes into the activity state machine — called
   * by the transcript-watcher, keyed by tmux session name. Each chunk lands as
   * `attention` (BEL outside OSC) or `working`, so new output clears a previous
   * `attention` (OBS-10); broadcasts happen on state transitions only (OBS-03). */
  applyTranscriptActivity(backendSessionName: string, appended: Buffer, at: number): void {
    const entry = [...this.sessions.entries()].find(
      ([, m]) => m.session?.backendSessionId === backendSessionName,
    );
    if (!entry) return;
    const [id, managed] = entry;
    managed.belScanner ??= createBelScanner();
    this.setActivity(managed, managed.belScanner(appended) ? 'attention' : 'working', at);
    for (const waiter of this.settleWaiters.get(id) ?? []) waiter.onActivity();
  }

  /** Resolves `'settled'` once the session has produced at least one
   * transcript-activity event and then stayed quiet for `settleMs`, or
   * `'timeout'` after `timeoutMs` — event-driven, no polling (OBS-06). */
  awaitFirstSettle(
    sessionId: string,
    opts: { settleMs: number; timeoutMs: number },
  ): Promise<'settled' | 'timeout'> {
    return new Promise((resolve) => {
      const waiters = this.settleWaiters.get(sessionId) ?? new Set<SettleWaiter>();
      this.settleWaiters.set(sessionId, waiters);
      let settleTimer: NodeJS.Timeout | undefined;
      let timeoutTimer: NodeJS.Timeout | undefined;
      let done = false;
      const waiter: SettleWaiter = {
        onActivity: () => {
          clearTimeout(settleTimer);
          settleTimer = setTimeout(() => waiter.finish('settled'), opts.settleMs);
        },
        finish: (result) => {
          if (done) return;
          done = true;
          clearTimeout(settleTimer);
          clearTimeout(timeoutTimer);
          waiters.delete(waiter);
          if (waiters.size === 0) this.settleWaiters.delete(sessionId);
          resolve(result);
        },
      };
      waiters.add(waiter);
      timeoutTimer = setTimeout(() => waiter.finish('timeout'), opts.timeoutMs);
    });
  }

  /** Applies an activity transition, broadcasting only when the STATE changed —
   * `lastOutputAt` updates silently and piggybacks on transition frames. */
  private setActivity(
    managed: ManagedSession,
    activity: ActivityState,
    lastOutputAt?: number,
  ): void {
    const changed = managed.info.activity !== activity;
    managed.info = {
      ...managed.info,
      activity,
      ...(lastOutputAt === undefined ? {} : { lastOutputAt }),
    };
    if (changed) this.broadcastAll({ type: 'session.updated', session: managed.info });
  }

  /** Demotes quiet `working` sessions to `idle`. `attention` is sticky — the
   * sweep never touches it; only new output or user input clears it (OBS-10). */
  private sweepIdleActivity(): void {
    const now = Date.now();
    for (const managed of this.sessions.values()) {
      if (managed.info.activity !== 'working') continue;
      if (now - (managed.info.lastOutputAt ?? 0) < IDLE_AFTER_MS) continue;
      this.setActivity(managed, 'idle');
    }
  }

  /** Spawns a raw command as a fully-tracked streaming session, bypassing
   * `adapter.launch` (worktree setup scripts run arbitrary `bash -lc`); reuses
   * `register()` so buffering/replay/exit behave like a normal session.
   * `exited` resolves with the exit code; `adapterId` is metadata only. */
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
      if (managed.info.status === 'exited') {
        resolve(managed.info.exitCode);
        return;
      }
      managed.exitWaiters.add(() => resolve(managed.info.exitCode));
    });
    return { info, exited };
  }

  /** Restores tmux-backed sessions a previous daemon left running — called once
   * from `index.ts` before the server accepts connections. A no-op on `pty`.
   * Never throws (an unreattachable session is dropped, not fatal); persists at
   * the end so dropped entries are pruned from disk immediately. */
  async reconcile(): Promise<void> {
    const persisted = readJsonFile<PersistedSession[]>(sessionsFilePath(), []);
    if (this.driver.caps.survivesDaemonRestart) {
      const keep = new Set(persisted.map((e) => e.backendSessionId));
      this.sweepOrphanExitFiles(keep);
      this.sweepOrphanTranscriptFiles(keep);
      this.sweepOrphanSessions(keep);
    }
    if (persisted.length === 0) return;

    let reattached = 0;
    let exited = 0;
    for (const entry of persisted) {
      /** A leftover `.exit` file means the command died while the daemon was
       * down — reconciled as exited (with its real code) BEFORE any reattach,
       * so a live client is never attached to a corpse. */
      const leftoverCode = this.readLeftoverExit(entry.backendSessionId);
      if (leftoverCode !== undefined) {
        this.registerExited(entry, leftoverCode);
        fs.rm(tmuxExitStatusFilePath(entry.backendSessionId), { force: true }, () => {});
        exited++;
        continue;
      }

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
    this.seedActivityFromTranscripts();
    const dropped = persisted.length - reattached - exited;
    console.log(
      `[session-manager] reconcile: ${reattached} reattached, ${exited} exited-while-down, ${dropped} dropped (no longer alive)`,
    );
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
      return;
    }
    for (const file of entries) {
      if (!file.endsWith('.exit')) continue;
      if (keep.has(file.slice(0, -'.exit'.length))) continue;
      fs.rm(path.join(dir, file), { force: true }, () => {});
    }
  }

  /** Deletes `<name>.log` transcripts with no matching persisted session —
   * the transcript mirror of `sweepOrphanExitFiles` (OBS-01). Best-effort.
   * Skipped entirely while session history is enabled: kept transcripts of
   * removed sessions ARE the history. */
  private sweepOrphanTranscriptFiles(keep: Set<string>): void {
    if (!this.driver.transcriptPath) return;
    if (this.getSessionHistoryEnabled()) return;
    const dir = ensureTranscriptsDir();
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const file of entries) {
      if (!file.endsWith('.log')) continue;
      if (keep.has(file.slice(0, -'.log'.length))) continue;
      fs.rm(path.join(dir, file), { force: true }, () => {});
    }
  }

  /** Kills the daemon's own tmux sessions not in `keep` — orphaned dead panes
   * from sessions that exited while the daemon was up (unpersisted, so
   * `reconcile` won't restore them) whose `remain-on-exit` pane would otherwise
   * linger. The session-level mirror of the file sweeps. Best-effort. */
  private sweepOrphanSessions(keep: Set<string>): void {
    if (!this.driver.listSessions || !this.driver.killSession) return;
    for (const name of this.driver.listSessions()) {
      if (keep.has(name)) continue;
      this.driver.killSession(name);
    }
  }

  /** Seeds activity from each transcript's mtime after `reconcile()`: a session
   * that worked while the daemon was down must not boot as stale/absent. Runs
   * before the server accepts connections, so no broadcast is needed. */
  private seedActivityFromTranscripts(): void {
    if (!this.driver.transcriptPath) return;
    const now = Date.now();
    for (const managed of this.sessions.values()) {
      const name = managed.session?.backendSessionId;
      if (!name) continue;
      let mtimeMs: number;
      try {
        mtimeMs = fs.statSync(this.driver.transcriptPath(name)).mtimeMs;
      } catch {
        continue;
      }
      managed.info = {
        ...managed.info,
        activity: now - mtimeMs < IDLE_AFTER_MS ? 'working' : 'idle',
        lastOutputAt: mtimeMs,
      };
    }
  }

  /** Reads a leftover tmux exit file left by the `pane-died` hook: the parsed
   * exit code, `null` when present but malformed (exited, code unknown), or
   * `undefined` when absent (the session is still alive → reattach it). */
  private readLeftoverExit(backendSessionName: string): number | null | undefined {
    let raw: string;
    try {
      raw = fs.readFileSync(tmuxExitStatusFilePath(backendSessionName), 'utf8');
    } catch {
      return undefined;
    }
    const parsed = Number.parseInt(raw.trim(), 10);
    return Number.isFinite(parsed) ? parsed : null;
  }

  /** Adds a session that died while the daemon was down straight to the map in
   * its terminal `exited` state — no backend, no watchers, nothing to dispose;
   * the first `hello` carries it and the user can remove it. */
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
      nativeId: entry.nativeId,
      backendSessionId: entry.backendSessionId,
    });
  }

  /** Wires a freshly spawned or reattached `BackendSession` into a tracked
   * `ManagedSession` — shared by `create()` and `reconcile()` so the
   * output/exit/title plumbing exists once. Enriches `info` with
   * `attachCommand` (tmux), so callers must read back the registered copy. */
  private register(
    id: string,
    info: SessionInfo,
    session: BackendSession,
    initialBuffer = '',
    cols = 80,
    rows = 24,
    /** `reattach()` can't recapture `nativeId`, so `reconcile()` threads the
     * value persisted at spawn time back in here. */
    persistedNativeId?: string,
  ): void {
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
      backendSessionId: session.backendSessionId,
    };
    this.sessions.set(id, managed);

    if (!this.driver.transcriptPath && this.getSessionHistoryEnabled()) {
      try {
        ensureTranscriptsDir();
        const stream = fs.createWriteStream(transcriptFilePath(id), { flags: 'a', mode: 0o600 });
        stream.on('error', (err) => console.error('[session-manager] transcript tee error:', err));
        managed.transcriptStream = stream;
        managed.disposers.push(() => stream.end());
      } catch (err) {
        console.error('[session-manager] transcript tee failed:', err);
      }
    }

    this.wireBackend(id, managed, session);
    this.persist();
  }

  /** Wires a backend session's output/exit/title streaming into an existing
   * `ManagedSession` — shared by `register()` (fresh spawn/reattach) and
   * `respawn()` (resurrection re-attach), so the streaming plumbing lives once.
   * OSC title-watching stays gated on the adapter's `dynamicTitle` opt-in (a
   * raw shell re-emits its own OSC title on every redraw, clobbering the name). */
  private wireBackend(id: string, managed: ManagedSession, session: BackendSession): void {
    const dynamicTitle = this.adapters.get(managed.info.adapterId)?.dynamicTitle === true;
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
        managed.transcriptStream?.write(data);
        titleWatcher?.feed(data);
        const msg: ServerMessage = { type: 'session.output', sessionId: id, data };
        for (const sub of managed.subscribers) sub(msg);
      }),
    );
    managed.disposers.push(session.onExit((exitCode) => this.finalizeExit(id, exitCode)));
  }

  /** Transitions a session to `exited` exactly once — shared by the
   * attach-client `onExit` fallback and `applyBackendExit`, so whichever
   * observes the exit first records it and the second is a no-op. Disposes
   * watchers, notifies subscribers/waiters, persists and broadcasts. */
  private finalizeExit(id: string, exitCode: number | null): void {
    const managed = this.sessions.get(id);
    if (!managed || managed.info.status === 'exited') return;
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

  /** Records a tmux session's *real* exit code, sourced from the `pane-died`
   * hook (keyed by tmux session NAME). Record-once via `finalizeExit`; then
   * detaches our attach client but KEEPS the dead pane (`remain-on-exit on`) so
   * the session stays respawnable — `remove()` and the boot orphan-sweep reap
   * it. Unknown or already-exited names just clear the file. */
  applyBackendExit(backendSessionName: string, code: number | null): void {
    fs.rm(tmuxExitStatusFilePath(backendSessionName), { force: true }, () => {});
    const entry = [...this.sessions.entries()].find(
      ([, m]) => m.session?.backendSessionId === backendSessionName,
    );
    if (!entry) return;
    const [id, managed] = entry;
    if (managed.info.status === 'exited') return;
    /** Captured before `finalizeExit` nulls it. */
    const backend = managed.session;
    this.finalizeExit(id, code);
    backend?.detachClient?.();
  }

  /** Subscribes a client to the session and returns the accumulated scrollback. */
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

  /** Drops a subscriber from every session (e.g. its WebSocket closed). */
  detachEverywhere(subscriber: Subscriber): void {
    for (const managed of this.sessions.values()) {
      managed.subscribers.delete(subscriber);
    }
  }

  /** User input clears `attention` back to working/idle by the normal
   * freshness rule (OBS-10) — the user answered the agent's prompt. */
  input(sessionId: string, data: string): void {
    const managed = this.mustGet(sessionId);
    if (!managed.session) {
      throw new SessionError('session_exited', 'A sessão já foi encerrada.');
    }
    managed.session.write(data);
    if (managed.info.activity === 'attention') {
      const fresh = Date.now() - (managed.info.lastOutputAt ?? 0) < IDLE_AFTER_MS;
      this.setActivity(managed, fresh ? 'working' : 'idle');
    }
  }

  /** Delivers a message to a session and submits it — sanitized, size-capped.
   * tmux rides the driver's bracketed-paste `sendKeys` (multiline-safe); pty
   * writes it with a trailing Enter. Returns delivered-ok: `false` (never a
   * throw) when the target can't take detached input (dead pane, exited pty);
   * only an oversized payload throws the typed `payload_too_large`. */
  async sendText(sessionId: string, text: string): Promise<boolean> {
    const managed = this.mustGet(sessionId);
    const clean = sanitizeTextPayload(text);
    if (Buffer.byteLength(clean, 'utf8') > SENDTEXT_MAX_BYTES) {
      throw new SessionError('payload_too_large', 'Mensagem excede o tamanho máximo.');
    }
    if (this.driver.sendKeys && managed.nativeId) {
      try {
        await this.driver.sendKeys(managed.nativeId, clean);
        return true;
      } catch {
        return false;
      }
    }
    if (managed.session) {
      managed.session.write(`${clean}\r`);
      return true;
    }
    return false;
  }

  /** Sends the session adapter's interrupt byte sequence (default 0x03, Claude
   * Code ESC) — fire-and-forget, no reply, no activity mutation (the transcript
   * going quiet demotes to idle by the normal rules). Unknown/dead sessions are
   * a silent no-op, matching `input()`'s posture. */
  interrupt(sessionId: string): void {
    const managed = this.sessions.get(sessionId);
    if (!managed) return;
    const seq = this.adapters.get(managed.info.adapterId)?.interruptSequence ?? '\x03';
    if (this.driver.sendBytes && managed.nativeId) {
      void this.driver.sendBytes(managed.nativeId, seq).catch(() => {});
    } else {
      managed.session?.write(seq);
    }
  }

  /** Writes a dropped file's bytes to a temp path and returns it — the browser
   * hands the UI a path-less `File` blob, so this is the only way to give the
   * PTY an openable path. `name` is client-supplied: only its basename is
   * trusted, else a `../../` could write outside the temp dir. */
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

  /** Tracks geometry even without a live backend to resize, so the last size
   * persists for a future reattach. */
  resize(sessionId: string, cols: number, rows: number): void {
    const managed = this.sessions.get(sessionId);
    if (!managed) return;
    managed.cols = cols;
    managed.rows = rows;
    managed.session?.resize(cols, rows);
  }

  /** Sets `title` directly — no PTY involved, so nothing here can race the
   * title-watcher (a themed shell prompt re-emitting its own OSC title on the
   * next redraw would otherwise win that race a moment later). */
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
  }

  /** Resurrects an EXITED session in place: re-runs the original argv via the
   * driver (scrollback + transcript preserved), re-attaches a client, and flips
   * `exited → running` (exitCode cleared, activity/BEL scanner reset so the
   * first new output re-derives state). Serialized per session so a double-click
   * can't fire a second `respawn-pane -k`. The `.exit` file is removed BEFORE
   * respawn, so a daemon crash mid-flow can't resurrect a ghost at boot. Returns
   * `false` (never a throw) when the pane is gone; typed errors for a running
   * session or a backend without respawn (pty). */
  async respawn(sessionId: string): Promise<boolean> {
    const managed = this.mustGet(sessionId);
    if (managed.info.status !== 'exited') {
      throw new SessionError('session_running', 'A sessão ainda está ativa.');
    }
    const driverRespawn = this.driver.respawn?.bind(this.driver);
    const driverReattach = this.driver.reattach?.bind(this.driver);
    const name = managed.backendSessionId;
    if (!driverRespawn || !driverReattach || !name) {
      throw new SessionError('respawn_unavailable', 'Este backend não suporta respawn.');
    }
    if (this.respawning.has(sessionId)) return false;
    this.respawning.add(sessionId);
    try {
      fs.rmSync(tmuxExitStatusFilePath(name), { force: true });
      await driverRespawn(name);
      const session = driverReattach(name, managed.cols, managed.rows);
      if (!session) return false;
      managed.session = session;
      managed.nativeId = session.nativeId ?? managed.nativeId;
      managed.belScanner = undefined;
      managed.info = {
        ...managed.info,
        status: 'running',
        exitCode: null,
        activity: undefined,
        lastOutputAt: undefined,
      };
      this.wireBackend(sessionId, managed, session);
      this.persist();
      this.broadcastAll({ type: 'session.updated', session: managed.info });
      return true;
    } catch {
      return false;
    } finally {
      this.respawning.delete(sessionId);
    }
  }

  /** Resolves once the session actually exits, or after `timeoutMs` (logs and
   * proceeds rather than hanging on a stuck process). `kill()` only *requests*
   * termination — callers that need the process gone before touching its cwd
   * (e.g. worktree deletion) must await this instead. */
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

  /** Removes an already-exited session from the list, dropping its usage
   * snapshot and — unless session history is enabled — its transcript file
   * (OBS-01), and resolving pending settle waiters. */
  remove(sessionId: string): void {
    const managed = this.mustGet(sessionId);
    if (managed.info.status === 'running') {
      throw new SessionError('session_running', 'Encerre a sessão antes de removê-la.');
    }
    this.sessions.delete(sessionId);
    fs.rm(sessionUsageFilePath(sessionId), { force: true }, () => {});
    if (!this.getSessionHistoryEnabled()) {
      const transcript = managed.backendSessionId
        ? this.driver.transcriptPath?.(managed.backendSessionId)
        : transcriptFilePath(sessionId);
      if (transcript) fs.rm(transcript, { force: true }, () => {});
    }
    for (const waiter of [...(this.settleWaiters.get(sessionId) ?? [])]) waiter.finish('timeout');
    this.persist();
    this.broadcastAll({ type: 'session.removed', sessionId });
  }

  /** Daemon shutdown. `pty` sessions can't outlive the daemon, so they're
   * killed — same as always. `tmux` sessions deliberately are NOT: only our
   * attach *client* dies here (the real session lives in tmux's own server
   * process; killing it would defeat the driver's entire point). */
  disposeAll(): void {
    clearInterval(this.activitySweepTimer);
    for (const waiters of [...this.settleWaiters.values()]) {
      for (const waiter of [...waiters]) waiter.finish('timeout');
    }
    if (!this.driver.caps.survivesDaemonRestart) {
      for (const managed of this.sessions.values()) {
        managed.transcriptStream?.end();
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

  /** Persists every tracked session whose backend survives a restart (mirrors
   * `WorkspaceManager.persist()`); `pty` sessions are skipped — there's no
   * `backendSessionId` to reattach to. Called after every mutation touching a
   * persisted field; each is low-frequency, so no batching/debounce. */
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

/** `process.env` without `undefined` values + adapter overrides + correct TERM. */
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
