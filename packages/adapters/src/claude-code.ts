import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdapterUnavailableError, type AgentAdapter } from './types.js';

const execFileP = promisify(execFile);

const INSTALL_HINT =
  'Claude Code não encontrado. Instale pelo guia oficial (https://code.claude.com/docs) e reabra o app.';

/**
 * Resolve o binário `claude` de forma cross-platform:
 * 1) `which`/`where` no PATH do daemon;
 * 2) caminhos conhecidos do instalador nativo (~/.local/bin) e do Homebrew.
 *
 * Obs.: apps GUI no macOS/Linux podem herdar um PATH mais curto que o do
 * terminal do usuário — por isso os fallbacks explícitos.
 */
async function resolveClaudeBinary(): Promise<string | null> {
  const finder = process.platform === 'win32' ? 'where' : 'which';
  try {
    const { stdout } = await execFileP(finder, ['claude'], { timeout: 4000 });
    const first = stdout.split(/\r?\n/).find((l) => l.trim().length > 0);
    if (first) return first.trim();
  } catch {
    // segue para os fallbacks
  }

  const home = os.homedir();
  const candidates =
    process.platform === 'win32'
      ? [path.join(home, '.local', 'bin', 'claude.exe')]
      : [
          path.join(home, '.local', 'bin', 'claude'),
          '/opt/homebrew/bin/claude',
          '/usr/local/bin/claude',
        ];

  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // tenta o próximo
    }
  }
  return null;
}

async function readVersion(binaryPath: string): Promise<string | null> {
  try {
    const { stdout } = await execFileP(binaryPath, ['--version'], { timeout: 6000 });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

export const claudeCodeAdapter: AgentAdapter = {
  id: 'claude-code',
  label: 'Claude Code',
  // BYOK (fase 3): chave do usuário injetada aqui a partir do keychain do SO.
  // Compliance Anthropic: autenticação de terceiros deve ser via API key.
  authEnvVars: ['ANTHROPIC_API_KEY'],

  async detect() {
    const binaryPath = await resolveClaudeBinary();
    if (!binaryPath) {
      return { available: false, version: null, binaryPath: null, hint: INSTALL_HINT };
    }
    return {
      available: true,
      version: await readVersion(binaryPath),
      binaryPath,
      hint: null,
    };
  },

  async launch(opts: { cwd: string; name?: string }) {
    const binaryPath = await resolveClaudeBinary();
    if (!binaryPath) {
      throw new AdapterUnavailableError('claude-code', INSTALL_HINT);
    }
    // `-n/--name`: sets the session's display name in Claude Code's own
    // prompt box, `/resume` picker, and terminal title — the daemon's
    // title-watcher then picks that same title back up via the standard
    // OSC mechanism, so our UI and Claude Code's own state stay in sync.
    const args = opts.name ? ['-n', opts.name] : [];
    return { command: binaryPath, args };
  },
};
