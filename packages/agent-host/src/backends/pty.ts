import * as pty from '@lydell/node-pty';
import type { SessionBackendDriver } from './types.js';

/**
 * Driver portável baseado em pseudoterminal.
 * `@lydell/node-pty` = fork do node-pty da Microsoft com binários
 * pré-compilados (linux/win32/darwin × x64/arm64) — ninguém precisa de
 * toolchain C++ para rodar o projeto. No Windows usa ConPTY (Win10 1809+).
 */
export const ptyDriver: SessionBackendDriver = {
  id: 'pty',
  caps: { survivesDaemonRestart: false, externalAttach: false },

  spawn({ command, args, cwd, env, cols, rows }) {
    const proc = pty.spawn(command, args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env,
    });

    return {
      write: (data) => proc.write(data),
      resize: (c, r) => {
        try {
          proc.resize(c, r);
        } catch {
          // redimensionar após o exit do processo lança erro — ignorável
        }
      },
      kill: () => {
        try {
          proc.kill();
        } catch {
          // já encerrado
        }
      },
      onData: (cb) => {
        const d = proc.onData(cb);
        return () => d.dispose();
      },
      onExit: (cb) => {
        const d = proc.onExit(({ exitCode }) => cb(exitCode ?? null));
        return () => d.dispose();
      },
    };
  },
};
