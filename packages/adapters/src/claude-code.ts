import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdapterUnavailableError, type AgentAdapter, type SettingsField } from './types.js';

const execFileP = promisify(execFile);

const DOCS_URL = 'https://code.claude.com/docs/en/cli-reference';

/** See the CLI reference (`DOCS_URL`): `--permission-mode` accepts
 * `default|acceptEdits|plan|bypassPermissions` (among others not exposed in
 * Settings — `auto`/`dontAsk`/`manual` add nothing distinct worth surfacing
 * here). `default` needs no flag at all — it's already Claude Code's own
 * built-in default, see `launch()` below. */
const PERMISSION_MODE_FIELD: SettingsField = {
  key: 'permissionMode',
  type: 'select',
  default: 'default',
  options: [
    { value: 'default' },
    { value: 'acceptEdits' },
    { value: 'plan' },
    // Exact equivalent of --dangerously-skip-permissions.
    { value: 'bypassPermissions', dangerous: true },
  ],
};

/** `--model` (see `DOCS_URL`) also accepts a full model name, not just these
 * aliases — that's covered by the universal "extra arguments" field, not
 * worth a second control here. */
const MODEL_FIELD: SettingsField = {
  key: 'model',
  type: 'select',
  default: 'default',
  options: [{ value: 'default' }, { value: 'sonnet' }, { value: 'opus' }, { value: 'haiku' }, { value: 'fable' }],
};

/** `--effort` (see `DOCS_URL`). */
const EFFORT_FIELD: SettingsField = {
  key: 'effort',
  type: 'select',
  default: 'default',
  options: [
    { value: 'default' },
    { value: 'low' },
    { value: 'medium' },
    { value: 'high' },
    { value: 'xhigh' },
    { value: 'max' },
    { value: 'ultracode' },
  ],
};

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
  settingsFields: [PERMISSION_MODE_FIELD, MODEL_FIELD, EFFORT_FIELD],
  docsUrl: DOCS_URL,
  // Claude Code drives its own terminal title via OSC (`-n`, `/rename`),
  // so the daemon tracks those updates as the live session title.
  dynamicTitle: true,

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

  async launch(opts: {
    cwd: string;
    name?: string;
    launchOptions?: Record<string, string>;
    extraArgs?: string[];
  }) {
    const binaryPath = await resolveClaudeBinary();
    if (!binaryPath) {
      throw new AdapterUnavailableError('claude-code', INSTALL_HINT);
    }
    // `-n/--name`: sets the session's display name in Claude Code's own
    // prompt box, `/resume` picker, and terminal title — the daemon's
    // title-watcher then picks that same title back up via the standard
    // OSC mechanism, so our UI and Claude Code's own state stay in sync.
    const args = opts.name ? ['-n', opts.name] : [];
    const permissionMode = opts.launchOptions?.permissionMode;
    if (permissionMode && permissionMode !== 'default') {
      args.push('--permission-mode', permissionMode);
    }
    const model = opts.launchOptions?.model;
    if (model && model !== 'default') {
      args.push('--model', model);
    }
    const effort = opts.launchOptions?.effort;
    if (effort && effort !== 'default') {
      args.push('--effort', effort);
    }
    args.push(...(opts.extraArgs ?? []));
    return { command: binaryPath, args };
  },
};
