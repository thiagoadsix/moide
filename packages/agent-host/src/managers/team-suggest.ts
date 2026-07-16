import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { builtinAdapters } from '@moide/adapters';

const execFileP = promisify(execFile);

/** Per-file inline cap + total prompt cap — the prompt travels as one argv
 * entry, and macOS caps a single argument around 256KB. */
const MAX_FILE_BYTES = 48_000;
const MAX_CONTEXT_BYTES = 120_000;
const SUGGEST_TIMEOUT_MS = 120_000;

export class TeamSuggestError extends Error {
  constructor(
    public code: 'suggest_unavailable' | 'suggest_failed',
    message: string,
  ) {
    super(message);
    this.name = 'TeamSuggestError';
  }
}

const SuggestionSchema = z.object({
  workers: z
    .array(z.object({ name: z.string().min(1), front: z.string() }))
    .min(1)
    .max(6),
  lead: z.string(),
});

export type TeamSuggestion = z.infer<typeof SuggestionSchema>;

export interface SuggestTeamOpts {
  repoPath: string;
  context: string[];
  locale?: string;
}

function isLink(item: string): boolean {
  return /^https?:\/\//i.test(item);
}

async function renderContext(repoPath: string, items: string[]): Promise<string> {
  const parts: string[] = [];
  let budget = MAX_CONTEXT_BYTES;
  for (const item of items) {
    if (isLink(item)) {
      parts.push(`<link>${item}</link>`);
      continue;
    }
    const path = isAbsolute(item) ? item : join(repoPath, item);
    try {
      const raw = await readFile(path);
      const cap = Math.min(MAX_FILE_BYTES, Math.max(0, budget));
      const clipped = raw.subarray(0, cap).toString('utf8');
      budget -= clipped.length;
      const truncated = raw.byteLength > cap ? '\n[...truncated...]' : '';
      parts.push(`<file path="${item}">\n${clipped}${truncated}\n</file>`);
    } catch {
      parts.push(`<file path="${item}">(could not be read)</file>`);
    }
  }
  return parts.join('\n');
}

function buildPrompt(contextBlock: string, locale?: string): string {
  const language = locale?.startsWith('pt') ? 'Brazilian Portuguese' : 'the same language as the context';
  return [
    'You are composing a team of terminal coding agents that will share one git worktree.',
    'Topology is fixed fan-out: one lead (orchestrator) coordinates and is the only committer, N workers execute in parallel and never commit, one reviewer reviews the diff.',
    'From the context below, decide how many workers this job needs (1-6) and what each one should own.',
    'Respond with ONLY a JSON object, no prose, no code fences:',
    '{"workers":[{"name":"<kebab-case-task-slug>","front":"<that worker\'s first task, one concrete paragraph naming the files/areas it owns>"}],"lead":"<the lead\'s opening briefing: the goal, how to split and coordinate the work, and any links to pass along>"}',
    'Rules: worker fronts must not overlap; fewer well-scoped workers beat many vague ones; links in the context cannot be opened here — mention them in the lead briefing for the team to consult.',
    `Write "front" and "lead" values in ${language}.`,
    'Do not browse or edit anything; answer from the context below.',
    '',
    '<context>',
    contextBlock,
    '</context>',
  ].join('\n');
}

function parseSuggestion(stdout: string): TeamSuggestion {
  try {
    const envelope = JSON.parse(stdout) as { result?: unknown };
    const text = typeof envelope.result === 'string' ? envelope.result : stdout;
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start === -1 || end <= start) throw new Error('reply carried no JSON object');
    return SuggestionSchema.parse(JSON.parse(text.slice(start, end + 1)));
  } catch (err) {
    throw new TeamSuggestError(
      'suggest_failed',
      `Could not parse the drafted suggestion: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** Drafts a team composition from user-supplied context by running the first
 * available agent CLI headless (today: `claude -p --output-format json`,
 * resolved through the adapter registry so this stays off any hardcoded
 * binary path). Pure draft — nothing is created here. */
export async function suggestTeam(opts: SuggestTeamOpts): Promise<TeamSuggestion> {
  let binaryPath: string | null = null;
  for (const adapter of builtinAdapters) {
    if (adapter.id === 'shell') continue;
    const detection = await adapter.detect().catch(() => null);
    if (detection?.available && detection.binaryPath) {
      binaryPath = detection.binaryPath;
      break;
    }
  }
  if (!binaryPath) {
    throw new TeamSuggestError(
      'suggest_unavailable',
      'No agent CLI available to draft a suggestion.',
    );
  }

  const contextBlock = await renderContext(opts.repoPath, opts.context);
  const prompt = buildPrompt(contextBlock, opts.locale);
  let stdout: string;
  try {
    ({ stdout } = await execFileP(binaryPath, ['-p', prompt, '--output-format', 'json'], {
      cwd: opts.repoPath,
      timeout: SUGGEST_TIMEOUT_MS,
      maxBuffer: 8 * 1024 * 1024,
    }));
  } catch (err) {
    throw new TeamSuggestError(
      'suggest_failed',
      err instanceof Error ? err.message : String(err),
    );
  }
  return parseSuggestion(stdout);
}
