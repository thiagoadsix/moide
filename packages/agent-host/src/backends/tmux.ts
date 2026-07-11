import type { SessionBackendDriver } from './types.js';

/**
 * FASE 2 — TmuxBackend (macOS/Linux e Windows+WSL).
 *
 * Plano de implementação (validado pelo padrão do claude-squad):
 *  - create : `tmux new-session -d -s <id> -c <cwd> -x <cols> -y <rows> <cmd>`
 *  - attach : spawn de `tmux attach-session -t <id>` DENTRO de um pty
 *             (reusa o ptyDriver como transporte — o stream continua
 *             sendo bytes de terminal, o resto do daemon não muda)
 *  - list   : `tmux list-sessions -F '#{session_name}'` p/ readotar sessões
 *             que sobreviveram a um restart do daemon
 *  - kill   : `tmux kill-session -t <id>`
 *  - Windows: prefixar comandos com `wsl.exe -e` quando o tmux vier do WSL
 *
 * Capacidades extras que este driver desbloqueia:
 *  - sessões sobrevivem a crash/restart do daemon
 *  - attach externo: o usuário pode abrir a MESMA sessão num terminal real
 */
export const tmuxDriver: SessionBackendDriver = {
  id: 'tmux',
  caps: { survivesDaemonRestart: true, externalAttach: true },

  spawn() {
    throw new Error('TmuxBackend é fase 2 — veja o roadmap no README.');
  },
};
