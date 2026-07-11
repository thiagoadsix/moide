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
}
