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
  env: Record<string, string>;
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
   * session on reattach is an expected, common outcome, not an error. */
  reattach?(backendSessionId: string): BackendSession | null;
  /** Best-effort recent scrollback for a session `reattach()` just
   * reconnected to, so it isn't a blank terminal — empty string (never a
   * throw) if unavailable. Only meaningful alongside `reattach`. */
  captureScrollback?(backendSessionId: string): Promise<string>;
}
