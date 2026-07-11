/**
 * Contrato de extensibilidade: cada agente de terminal (Claude Code, Codex,
 * Gemini CLI, Aider...) é um `AgentAdapter`. No modo terminal, adicionar um
 * agente novo é só declarar como detectá-lo e como lançá-lo — o resto
 * (PTY, tmux, streaming, UI) é genérico.
 */

export interface LaunchSpec {
  command: string;
  args: string[];
  /** Variáveis extras injetadas no ambiente da sessão (ex.: BYOK). */
  env?: Record<string, string>;
}

export interface AdapterDetection {
  available: boolean;
  version: string | null;
  binaryPath: string | null;
  /** Instrução curta para a UI quando `available === false`. */
  hint: string | null;
}

export interface AgentAdapter {
  id: string;
  label: string;
  /**
   * Variáveis de ambiente de autenticação que este adapter reconhece.
   * Fase 3 (BYOK): a UI coleta a chave, o daemon guarda no keychain do SO
   * e injeta aqui na hora do launch. Nunca persistir em texto plano.
   */
  authEnvVars: string[];
  detect(): Promise<AdapterDetection>;
  launch(opts: { cwd: string; name?: string }): Promise<LaunchSpec>;
}

export class AdapterUnavailableError extends Error {
  constructor(
    public adapterId: string,
    message: string,
  ) {
    super(message);
    this.name = 'AdapterUnavailableError';
  }
}
