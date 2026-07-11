import type { AgentAdapter } from './types.js';

/**
 * Adapter mínimo que abre o shell padrão do usuário. Sempre disponível —
 * útil para validar o pipeline (PTY ⇄ WS ⇄ xterm.js) e como sessão auxiliar
 * ao lado do agente (git, testes, logs).
 */
export const shellAdapter: AgentAdapter = {
  id: 'shell',
  label: 'Shell',
  authEnvVars: [],

  async detect() {
    return { available: true, version: null, binaryPath: null, hint: null };
  },

  // No CLI concept of "naming" a shell — an optional `name` may still be
  // passed by callers (see `AgentAdapter.launch`), it's just not used here.
  // `SessionManager.create()` sets the display title from it directly.
  async launch() {
    if (process.platform === 'win32') {
      // ConPTY + PowerShell é o par mais estável no Windows nativo.
      return { command: 'powershell.exe', args: ['-NoLogo'] };
    }
    // `-l` (login shell) garante PATH completo (nvm, ~/.local/bin etc.),
    // o que também ajuda o usuário a chamar `claude` manualmente daqui.
    return { command: process.env.SHELL || '/bin/bash', args: ['-l'] };
  },
};
