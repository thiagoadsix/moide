/**
 * A decisão de arquitetura central do multi-OS: sessões falam com um
 * `SessionBackendDriver`, nunca com tmux ou node-pty diretamente.
 *
 *  - `pty`  → portável (macOS/Linux/Windows via ConPTY). Sessões vivem
 *             enquanto o daemon viver.
 *  - `tmux` → upgrade Unix (fase 2): sessões sobrevivem a crash do daemon
 *             e podem ser anexadas por um terminal externo.
 */

export interface SpawnOptions {
  command: string;
  args: string[];
  cwd: string;
  /** Full base environment for the session (parent env + TERM/COLORTERM).
   * The `pty` driver launches the process directly in this env; the `tmux`
   * driver ignores it for the session itself — the private server's global
   * env, frozen from the daemon at first spawn, already supplies the base —
   * and only threads `sessionEnv` through per session. */
  env: Record<string, string>;
  /** The per-session allow-list *delta* on top of `env` — the adapter's own
   * launch env plus the injected `MOIDE_*` session vars. Kept separate from
   * `env` so the `tmux` driver can pass *only* these via `-e` (never the whole
   * parent env, which would be world-readable via `tmux show-environment` —
   * research §3.8); the `pty` driver simply merges `{ ...env, ...sessionEnv }`,
   * so its resulting env is unchanged. */
  sessionEnv: Record<string, string>;
  cols: number;
  rows: number;
  /** Human-meaningful backend session name (e.g. `<team>--<member>` for team
   * members). The driver still applies its own namespace prefix on top — the
   * prefix is how reconcile/orphan sweeps recognize the daemon's own sessions,
   * so callers never supply it. Omitted → the driver picks a random name
   * (the pre-teams behavior, unchanged). */
  sessionName?: string;
  /** Backend-native metadata tags. The `tmux` driver stores each entry as a
   * `@<key>` session user option on the created session (inspectable from
   * the server even with no client attached); the `pty` driver has no
   * native store and ignores them. */
  tags?: Record<string, string>;
}

export interface BackendSession {
  /** Backend-native handle for reattaching after a daemon restart — e.g.
   * the tmux session name. `undefined` for backends where
   * `caps.survivesDaemonRestart` is false (a `pty` session has nothing to
   * reattach to; it dies with the daemon by construction). */
  backendSessionId?: string;
  /** Immutable backend-native id captured at spawn — tmux `#{session_id}`,
   * e.g. `"$5"` — the canonical target for driver operations addressed at
   * the live server (names can be renamed/ambiguous; ids never are).
   * Distinct from `backendSessionId`, which stays the NAME and keeps keying
   * `.exit` files, `reattach()` and `attachCommand`. `undefined` on `pty`
   * (no backend-native handle exists) and on sessions restored via
   * `reattach()` (the persisted value is the daemon's to restore). */
  nativeId?: string;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  /** Releases our attach client without ending the backend session — the
   * `tmux` dead pane (`remain-on-exit`) lingers so it can later be respawned.
   * `pty` has no such split and omits it. */
  detachClient?(): void;
  /** Retorna uma função de dispose. */
  onData(cb: (data: string) => void): () => void;
  /** Retorna uma função de dispose. */
  onExit(cb: (exitCode: number | null) => void): () => void;
}

export interface BackendCapabilities {
  survivesDaemonRestart: boolean;
  externalAttach: boolean;
}

export interface SessionBackendDriver {
  id: 'pty' | 'tmux';
  caps: BackendCapabilities;
  spawn(opts: SpawnOptions): BackendSession;
  /** Only called (and only meaningful) when `caps.survivesDaemonRestart` —
   * reconnects to a backend-native session a *previous* daemon process
   * created, keyed by `BackendSession.backendSessionId` as persisted by
   * `SessionManager`. Returns `null` if it no longer exists (the user
   * ended it, the machine rebooted, ...) rather than throwing — a missing
   * session on reattach is an expected, common outcome, not an error.
   * `cols`/`rows` are the session's last-known geometry (persisted by
   * `SessionManager`) so the reattached client starts at the right size
   * instead of a fixed 80x24 that flashes until the next resize. */
  reattach?(backendSessionId: string, cols: number, rows: number): BackendSession | null;
  /** Best-effort recent scrollback for a session `reattach()` just
   * reconnected to, so it isn't a blank terminal — empty string (never a
   * throw) if unavailable. Only meaningful alongside `reattach`. */
  captureScrollback?(backendSessionId: string): Promise<string>;
  /** Current visible screen as plain text (deliberately no color escapes —
   * future work) — empty string (never a throw) if unavailable. Backends
   * with no server to query (`pty`) must not implement it. */
  capturePreview?(backendSessionId: string): Promise<string>;
  /** Absolute path of the session's append-only transcript file, keyed by
   * `BackendSession.backendSessionId` (the session NAME). Omitted ⇒ the
   * backend keeps no transcripts (`pty` must not implement it). */
  transcriptPath?(backendSessionId: string): string;
  /** The exact shell command a user can run in a plain terminal to attach the
   * same live session (`SessionInfo.attachCommand`). Only meaningful for a
   * driver whose `caps.externalAttach` is true (tmux); omitted on `pty`, whose
   * sessions have no external handle. Kept on the driver so `SessionManager`
   * stays backend-agnostic. */
  externalAttachCommand?(backendSessionId: string): string;
  /** Ends a backend-native session addressed only by id, with no live
   * `BackendSession` handle — used at boot to clean up a dead-but-lingering
   * pane (`remain-on-exit on` keeps it) whose real exit code was already
   * recovered from a leftover exit file. Only meaningful when
   * `caps.survivesDaemonRestart`; a no-op if the session is already gone. */
  killSession?(backendSessionId: string): void;
  /** The daemon's own backend session names currently on the server — used at
   * boot to sweep orphaned (exited-while-up, unpersisted) sessions whose dead
   * pane would otherwise linger. Only meaningful when `caps.survivesDaemonRestart`. */
  listSessions?(): string[];
  /** Delivers `text` to a session addressed by its backend-native id (tmux
   * `#{session_id}`, i.e. `BackendSession.nativeId`) and SUBMITS it (trailing
   * Enter), fully detached. Multiline or long text rides a bracketed-paste
   * buffer so a TUI receives ONE block, not N submitted lines; short
   * single-line text goes literal. Callers pass already-sanitized text (see
   * `sanitizeTextPayload`). `pty` omits it — nothing to address detached. */
  sendKeys?(target: string, text: string): Promise<void>;
  /** Raw control bytes to a pane addressed by its backend-native id, NOT
   * sanitized (interrupt sequences are the point). `pty` omits it — its own
   * `write` already delivers bytes. */
  sendBytes?(target: string, bytes: Uint8Array | string): Promise<void>;
  /** Resurrects an EXITED session's pane in place — tmux reruns the original
   * argv (scrollback kept), then the transcript is re-armed. Rejects if the
   * pane is gone. Only meaningful when `caps.survivesDaemonRestart`; `pty`
   * omits it (an exited pty process has no pane to reuse). */
  respawn?(backendSessionId: string): Promise<void>;
}
