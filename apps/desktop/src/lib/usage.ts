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

/** A running session's current context-used %, or `undefined` if it hasn't
 * reported one yet (or isn't running). The single source both the per-session
 * ring and the aggregate read. */
export function sessionCtxPercent(session: SessionInfo): number | undefined {
  if (session.status !== 'running') return undefined;
  return numVal(session.usage?.ctxUsedPercent);
}

/** Global rollup across sessions: the one closest to its limit (so the user is
 * warned about whichever will auto-compact first) plus how many are reporting
 * context at all. `null` when none are. */
export function peakContextUsage(
  sessions: SessionInfo[],
): { session: SessionInfo; pct: number; count: number } | null {
  let peak: { session: SessionInfo; pct: number } | null = null;
  let count = 0;
  for (const session of sessions) {
    const pct = sessionCtxPercent(session);
    if (pct === undefined) continue;
    count++;
    if (!peak || pct > peak.pct) peak = { session, pct };
  }
  return peak ? { ...peak, count } : null;
}
