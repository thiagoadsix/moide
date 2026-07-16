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
  } catch {}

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
    } catch {}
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
  /** BYOK (phase 3): the user's key is injected here from the OS keychain.
   * Anthropic compliance: third-party auth must be via API key, never plaintext. */
  authEnvVars: ['ANTHROPIC_API_KEY'],
  settingsFields: [PERMISSION_MODE_FIELD, MODEL_FIELD, EFFORT_FIELD],
  docsUrl: DOCS_URL,
  dynamicTitle: true,
  /** ESC stops Claude Code's current turn without killing the TUI — a raw 0x03
   * would risk the process. See `AgentAdapter.interruptSequence`. */
  interruptSequence: '\x1b',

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
    captureUsage?: boolean;
    roleInstruction?: string;
  }) {
    const binaryPath = await resolveClaudeBinary();
    if (!binaryPath) {
      throw new AdapterUnavailableError('claude-code', INSTALL_HINT);
    }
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
    if (opts.roleInstruction) {
      args.push('--append-system-prompt', opts.roleInstruction);
    }
    if (opts.captureUsage && process.platform !== 'win32') {
      const capture = 'tee "$MOIDE_STATUS_DIR/$MOIDE_SESSION_ID.json"';
      const original = readUserStatusLineCommand(opts.cwd);
      const command = original ? `${capture} | ${original}` : `${capture} >/dev/null`;
      const settings = JSON.stringify({ statusLine: { type: 'command', command } });
      args.push('--settings', settings);
    }
    args.push(...(opts.extraArgs ?? []));
    return { command: binaryPath, args };
  },

  /** Maps Claude Code's `statusLine` payload (dumped verbatim to the status
   * file) to the generic `SessionInfo.usage` bag. Keys mirror the pieces the
   * user's own statusline shows; percentages/sizes come straight from Claude's
   * `context_window` object (no transcript parsing). */
  parseUsage(raw: unknown) {
    const root = asRecord(raw);
    const cw = asRecord(root.context_window);
    const cost = asRecord(root.cost);
    const model = asRecord(root.model);

    const usedPct = numOf(cw.used_percentage);
    const winSize = numOf(cw.context_window_size);
    if (usedPct === undefined && winSize === undefined) return null;

    const bag: Record<string, string | number> = {};
    const displayName = strOf(model.display_name);
    if (displayName) bag.model = displayName;
    const version = strOf(root.version);
    if (version) bag.version = version;
    if (usedPct !== undefined) bag.ctxUsedPercent = Math.round(usedPct);
    const freePct = numOf(cw.remaining_percentage);
    if (freePct !== undefined) bag.ctxFreePercent = Math.round(freePct);
    else if (usedPct !== undefined) bag.ctxFreePercent = Math.max(0, 100 - Math.round(usedPct));
    if (winSize !== undefined) bag.ctxWindowSize = winSize;
    const dur = numOf(cost.total_duration_ms);
    if (dur !== undefined) bag.durationMs = dur;
    const apiDur = numOf(cost.total_api_duration_ms);
    if (apiDur !== undefined) bag.apiDurationMs = apiDur;
    const linesAdded = numOf(cost.total_lines_added);
    if (linesAdded !== undefined) bag.linesAdded = linesAdded;
    const linesRemoved = numOf(cost.total_lines_removed);
    if (linesRemoved !== undefined) bag.linesRemoved = linesRemoved;

    const rateLimits = asRecord(root.rate_limits);
    const limits: Array<{ key: string; pct: number; reset: number | null }> = [];
    for (const [key, value] of Object.entries(rateLimits)) {
      const entry = asRecord(value);
      const pct = numOf(entry.used_percentage);
      if (pct === undefined) continue;
      limits.push({ key, pct: Math.round(pct), reset: numOf(entry.resets_at) ?? null });
    }
    if (limits.length) bag.rateLimits = JSON.stringify(limits);

    return bag;
  },
};

/** The `statusLine.command` the user *would* have seen for this session, so a
 * captured session can still render it (see `launch`). Read-only and
 * best-effort — we never modify the user's config; capture works regardless of
 * whether any statusLine exists (then this returns `null` and the terminal
 * statusline stays empty, exactly as it would have been).
 *
 * Mirrors Claude's project-over-user precedence: check the repo's
 * `<cwd>/.claude/settings.json` first, then `~/.claude/settings.json`. A file
 * that exists but declares no command-type statusLine falls through to the next,
 * same as Claude's own resolution. (Managed/enterprise settings aren't checked
 * — rare, and their location isn't stable to resolve here.) */
function readUserStatusLineCommand(cwd: string): string | null {
  const candidates = [
    path.join(cwd, '.claude', 'settings.json'),
    path.join(os.homedir(), '.claude', 'settings.json'),
  ];
  for (const file of candidates) {
    try {
      const sl = asRecord(asRecord(JSON.parse(fs.readFileSync(file, 'utf8'))).statusLine);
      if (sl.type === 'command' && typeof sl.command === 'string' && sl.command.trim()) {
        return sl.command.trim();
      }
    } catch {}
  }
  return null;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}
function numOf(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}
function strOf(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}
