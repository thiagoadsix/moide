import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { builtinAdapters } from '@moide/adapters';
import { composeFromTasks } from '../lib/compose-tasks.js';
import type { TeamPlan, TeamPlanWorker } from '../lib/compose-tasks.js';

/** Per-file inline cap + total prompt cap — the prompt travels as one argv
 * entry, and macOS caps a single argument around 256KB. */
const MAX_FILE_BYTES = 48_000;
const MAX_CONTEXT_BYTES = 120_000;
const MAX_STDOUT_BYTES = 8 * 1024 * 1024;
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

const WorkerSchema = z.object({
  name: z.string().min(1),
  front: z.string().min(1),
  ownedPaths: z.string().optional().catch(undefined),
  rationale: z.string().optional().catch(undefined),
  taskRefs: z.array(z.string()).optional().catch(undefined),
});

/** `.catch()` everywhere: LLM output — a wrong-typed or missing field must
 * degrade to "that piece is absent", never reject the whole suggestion. */
const SuggestionShapeSchema = z.object({
  workers: z.array(z.unknown()).catch([]),
  lead: z.string().catch(''),
  reviewer: z.string().catch(''),
});

export type TeamSuggestion = TeamPlan;

/** Summarized live step, forwarded to the client as `team.suggest.progress` —
 * `kind` is a stable slug the UI translates, `detail` interpolates into it. */
export type SuggestProgress = (kind: string, detail?: string) => void;

export interface SuggestTeamOpts {
  repoPath: string;
  context: string[];
  locale?: string;
  maxWorkers?: number;
  onProgress?: SuggestProgress;
}

/** Clamp the worker cap to a sane range; default 5 when unset. */
function clampWorkers(n: number | undefined): number {
  return n == null ? 5 : Math.max(1, Math.min(8, Math.round(n)));
}

function isLink(item: string): boolean {
  return /^https?:\/\//i.test(item);
}

async function renderContext(
  repoPath: string,
  items: string[],
  onProgress?: SuggestProgress,
): Promise<string> {
  const parts: string[] = [];
  let budget = MAX_CONTEXT_BYTES;
  for (const item of items) {
    if (isLink(item)) {
      onProgress?.('context', item.replace(/^https?:\/\//i, ''));
      parts.push(`<link>${item}</link>`);
      continue;
    }
    const path = isAbsolute(item) ? item : join(repoPath, item);
    try {
      const raw = await readFile(path);
      onProgress?.('context', `${item} (${Math.max(1, Math.round(raw.byteLength / 1024))} KB)`);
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

function buildPrompt(contextBlock: string, locale: string | undefined, maxWorkers: number): string {
  const language = locale?.startsWith('pt') ? 'Brazilian Portuguese' : 'the same language as the context';
  return [
    'You are composing a team of terminal coding agents that will share one git worktree.',
    'Topology is fixed fan-out: one lead (orchestrator) coordinates and is the only committer, N workers execute in parallel and never commit, one reviewer reviews the diff.',
    `From the context below, decide how many workers this job needs (1-${maxWorkers}) and what each one should own.`,
    'Respond with ONLY a JSON object, no prose, no code fences:',
    '{"workers":[{"name":"<kebab-case-task-slug>","front":"<that worker\'s first task, one concrete paragraph naming the files/areas it owns>","ownedPaths":"<space-separated files/globs this worker owns; MUST be disjoint from other workers>"}],"lead":"<the lead\'s opening briefing: the goal, how to split and coordinate the work, and any links to pass along>","reviewer":"<the reviewer\'s validation brief: a concrete checklist derived from the context — for each requirement/reference, what must be observable in the team\'s diff for it to count as actually applied>"}',
    'Rules: worker fronts must not overlap; fewer well-scoped workers beat many vague ones; links in the context cannot be opened here — mention them in the lead briefing for the team to consult.',
    'Workers\' ownedPaths must not overlap.',
    'Every "workers" item must carry "name", "front" and "ownedPaths" as non-empty strings — no placeholder entries. Output strictly valid JSON (double quotes, no trailing commas, no comments).',
    'The reviewer never edits code — its brief must name the context items (files, links, requirements) and the observable evidence to check for each.',
    `Write "front", "lead" and "reviewer" values in ${language}.`,
    'Do not browse or edit anything; answer from the context below.',
    '',
    '<context>',
    contextBlock,
    '</context>',
  ].join('\n');
}

/** One summarized progress step per tool the drafting agent uses — path/query
 * details are shortened so the UI line stays a glanceable log entry. */
function reportToolUse(name: string, input: unknown, onProgress?: SuggestProgress): void {
  const arg = (key: string): string | undefined => {
    const value = (input as Record<string, unknown> | null)?.[key];
    return typeof value === 'string' && value.trim() !== '' ? value : undefined;
  };
  switch (name) {
    case 'Read':
      onProgress?.('reading', arg('file_path') ? basename(arg('file_path')!) : undefined);
      break;
    case 'LS':
      onProgress?.('reading', arg('path') ? basename(arg('path')!) : undefined);
      break;
    case 'Grep':
    case 'Glob':
      onProgress?.('searching', arg('pattern'));
      break;
    case 'Bash':
      onProgress?.('running');
      break;
    case 'WebFetch':
    case 'WebSearch':
      onProgress?.('browsing', arg('url') ?? arg('query'));
      break;
    default:
      onProgress?.('tool', name);
  }
}

/** Extracts the first balanced top-level JSON object, string-aware (braces
 * inside string values don't count), trying fenced ```json blocks first —
 * the model sometimes wraps the object in prose or fences despite the
 * prompt, and a naive first-`{`-to-last-`}` slice then captures garbage. */
function extractJsonObject(text: string): string | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidates = fenced ? [fenced[1], text] : [text];
  for (const candidate of candidates) {
    const start = candidate.indexOf('{');
    if (start === -1) continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < candidate.length; i++) {
      const ch = candidate[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (inString) {
        if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) return candidate.slice(start, i + 1);
      }
    }
  }
  return null;
}

/** Tolerant parse of the drafting agent's reply: a malformed worker entry is
 * dropped (never fails the whole suggestion), missing lead/reviewer degrade
 * to empty strings; fails only when no valid worker survives or no JSON
 * object can be extracted at all. Exported for tests. */
export function parseSuggestion(resultText: string, maxWorkers = 6): TeamSuggestion {
  try {
    const json = extractJsonObject(resultText);
    if (!json) throw new Error('reply carried no JSON object');
    const shape = SuggestionShapeSchema.parse(JSON.parse(json));
    const workers: TeamPlanWorker[] = shape.workers
      .map((w) => WorkerSchema.safeParse(w))
      .filter((r) => r.success)
      .map((r) => r.data)
      .slice(0, maxWorkers);
    if (workers.length === 0) throw new Error('no valid worker entries');
    return { workers, lead: shape.lead, reviewer: shape.reviewer, source: 'planner' };
  } catch (err) {
    throw new TeamSuggestError(
      'suggest_failed',
      `Could not parse the drafted suggestion: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** Runs the agent CLI in streaming mode (`--output-format stream-json`) and
 * summarizes each event into `onProgress` so the wizard can show a live log
 * while the draft is being written. Resolves with the final result text. */
function runStreaming(
  binaryPath: string,
  prompt: string,
  repoPath: string,
  onProgress?: SuggestProgress,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      binaryPath,
      ['-p', prompt, '--output-format', 'stream-json', '--verbose'],
      { cwd: repoPath, stdio: ['ignore', 'pipe', 'pipe'] },
    );

    let settled = false;
    let resultText: string | null = null;
    let stderrTail = '';
    let stdoutBytes = 0;
    let buffer = '';
    let announcedWriting = false;

    const finish = (err?: TeamSuggestError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else if (resultText !== null) resolve(resultText);
      else
        reject(
          new TeamSuggestError(
            'suggest_failed',
            `The drafting agent exited without a result.${stderrTail ? ` (${stderrTail.slice(-300)})` : ''}`,
          ),
        );
    };

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new TeamSuggestError('suggest_failed', 'Suggestion timed out after 120s.'));
    }, SUGGEST_TIMEOUT_MS);

    const handleEvent = (line: string) => {
      let event: Record<string, unknown>;
      try {
        event = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      if (event.type === 'system' && event.subtype === 'init') {
        onProgress?.('started');
        return;
      }
      if (event.type === 'assistant') {
        const content = (event.message as { content?: unknown } | undefined)?.content;
        if (!Array.isArray(content)) return;
        for (const block of content) {
          if (block?.type === 'tool_use') {
            reportToolUse(String(block.name ?? ''), block.input, onProgress);
          } else if (block?.type === 'text' && !announcedWriting && String(block.text ?? '').trim()) {
            announcedWriting = true;
            onProgress?.('writing');
          }
        }
        return;
      }
      if (event.type === 'result' && typeof event.result === 'string') {
        resultText = event.result;
      }
    };

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        child.kill('SIGKILL');
        finish(new TeamSuggestError('suggest_failed', 'Suggestion output exceeded 8MB.'));
        return;
      }
      buffer += chunk.toString('utf8');
      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) handleEvent(line);
        newline = buffer.indexOf('\n');
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2000);
    });
    child.on('error', (err) => finish(new TeamSuggestError('suggest_failed', err.message)));
    child.on('close', () => {
      if (buffer.trim()) handleEvent(buffer.trim());
      finish();
    });
  });
}

/** Drafts a team composition from user-supplied context by running the first
 * available agent CLI headless (today: `claude -p --output-format
 * stream-json`, resolved through the adapter registry so this stays off any
 * hardcoded binary path). Pure draft — nothing is created here. */
export async function suggestTeam(opts: SuggestTeamOpts): Promise<TeamSuggestion> {
  const maxWorkers = clampWorkers(opts.maxWorkers);

  if (opts.context.length === 1 && !isLink(opts.context[0])) {
    const item = opts.context[0];
    try {
      const path = isAbsolute(item) ? item : join(opts.repoPath, item);
      const text = await readFile(path, 'utf8');
      const looksLikeTasks =
        /tasks\.md$/i.test(item) || (text.match(/^#{1,4}\s*T\d+\b/gm)?.length ?? 0) >= 2;
      if (looksLikeTasks) {
        const plan = composeFromTasks(text, maxWorkers);
        if (plan) {
          opts.onProgress?.('deterministic', basename(item));
          return plan;
        }
      }
    } catch {}
  }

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

  const contextBlock = await renderContext(opts.repoPath, opts.context, opts.onProgress);
  const prompt = buildPrompt(contextBlock, opts.locale, maxWorkers);
  const resultText = await runStreaming(binaryPath, prompt, opts.repoPath, opts.onProgress);
  return parseSuggestion(resultText, maxWorkers);
}
