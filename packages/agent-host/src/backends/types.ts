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
}

export interface BackendSession {
  /** Backend-native handle for reattaching after a daemon restart — e.g.
   * the tmux session name. `undefined` for backends where
   * `caps.survivesDaemonRestart` is false (a `pty` session has nothing to
   * reattach to; it dies with the daemon by construction). */
  backendSessionId?: string;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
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
}
