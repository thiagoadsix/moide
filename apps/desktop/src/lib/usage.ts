import type { SessionInfo } from '@moide/protocol';

export type UsageBag = NonNullable<SessionInfo['usage']>;

/** Green under 70% context used, amber 70–90, red above — mirrors the reference
 * statusline thresholds. Returned as Tailwind classes so they resolve against
 * the theme (and `currentColor`, for SVG strokes). */
export function ctxTextColor(pct: number): string {
  if (pct >= 90) return 'text-red-400';
  if (pct >= 70) return 'text-amber-400';
  return 'text-emerald-400';
}
export function ctxBarColor(pct: number): string {
  if (pct >= 90) return 'bg-red-400';
  if (pct >= 70) return 'bg-amber-400';
  return 'bg-emerald-400';
}

/** Formats a context-window size like the reference statusline: 1_000_000 → "1M",
 * 200_000 → "200k". */
export function formatWindow(size: number): string {
  if (size >= 1_000_000) {
    const m = size / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  return `${Math.round(size / 1000)}k`;
}

export function formatDuration(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m ${s}s`;
}

export function numVal(v: string | number | undefined): number | undefined {
  return typeof v === 'number' ? v : undefined;
}
export function strVal(v: string | number | undefined): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

/** A running session's current context-used %, or `undefined` if it isn't
 * running / isn't reporting context at all. A fresh session reports a context
 * *window* before its first `used_percentage` (Claude sends `null` until the
 * first exchange), so we treat "window present but no % yet" as 0 — the sidebar
 * ring + aggregate then show immediately at 0%, matching the pane bar, instead
 * of staying blank until the first prompt. The single source both the
 * per-session ring and the aggregate read. */
export function sessionCtxPercent(session: SessionInfo): number | undefined {
  if (session.status !== 'running') return undefined;
  const pct = numVal(session.usage?.ctxUsedPercent);
  if (pct !== undefined) return pct;
  return numVal(session.usage?.ctxWindowSize) !== undefined ? 0 : undefined;
}

export type RateLimit = { key: string; pct: number; reset: number | null };

/** Account-wide plan usage limits the adapter serialized into the bag (session
 * 5h window, weekly, and any future per-model window like Fable). Generic — the
 * UI renders whatever entries arrive, so a limit added later needs no change. */
export function parseRateLimits(bag: UsageBag | undefined): RateLimit[] {
  const raw = bag?.rateLimits;
  if (typeof raw !== 'string') return [];
  try {
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter(
      (x): x is RateLimit =>
        !!x && typeof (x as RateLimit).key === 'string' && typeof (x as RateLimit).pct === 'number',
    );
  } catch {
    return [];
  }
}

/** Semantic id for a rate-limit key so the UI can label it — known windows get
 * a friendly i18n label, a "fable"-ish key is recognized once it ships, anything
 * else falls back to the humanized key. */
export function rateLimitKind(key: string): 'session' | 'weekly' | 'fable' | 'other' {
  if (key === 'five_hour') return 'session';
  if (key === 'seven_day') return 'weekly';
  if (/fable/i.test(key)) return 'fable';
  return 'other';
}

/** Every session reporting context, sorted by usage descending — so the
 * hottest (closest to its limit) is first. Drives the global footer: the head
 * is the collapsed summary, the whole list is the expanded breakdown. */
export function listContextUsage(sessions: SessionInfo[]): { session: SessionInfo; pct: number }[] {
  return sessions
    .map((session) => ({ session, pct: sessionCtxPercent(session) }))
    .filter((x): x is { session: SessionInfo; pct: number } => x.pct !== undefined)
    .sort((a, b) => b.pct - a.pct);
}
