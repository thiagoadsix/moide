import type { ReactNode } from 'react';
import type { SessionInfo } from '@moide/protocol';
import { Cpu, Timer } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { useI18n } from '../i18n/I18nProvider';
import { cn } from '../lib/utils';

type UsageBag = NonNullable<SessionInfo['usage']>;

/** Formats a context-window size like the reference statusline: 1_000_000 → "1M",
 * 200_000 → "200k". */
function formatWindow(size: number): string {
  if (size >= 1_000_000) {
    const m = size / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  return `${Math.round(size / 1000)}k`;
}

function formatDuration(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m ${s}s`;
}

/** Green under 70% context used, amber 70–90, red above — mirrors the reference
 * statusline thresholds. */
function ctxTextColor(pct: number): string {
  if (pct >= 90) return 'text-red-400';
  if (pct >= 70) return 'text-amber-400';
  return 'text-emerald-400';
}
function ctxBarColor(pct: number): string {
  if (pct >= 90) return 'bg-red-400';
  if (pct >= 70) return 'bg-amber-400';
  return 'bg-emerald-400';
}

function numVal(v: string | number | undefined): number | undefined {
  return typeof v === 'number' ? v : undefined;
}
function strVal(v: string | number | undefined): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

/** A meter bar (used in both the lean bar and the popover). */
function Meter({ pct, className }: { pct: number; className?: string }) {
  return (
    <span className={cn('inline-flex overflow-hidden rounded-full bg-muted', className)}>
      <span
        className={cn('h-full rounded-full transition-[width,background-color] duration-300', ctxBarColor(pct))}
        style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
      />
    </span>
  );
}

/**
 * Hybrid session-usage indicator: an always-visible lean status bar pinned to
 * the bottom of a pane (renders only the `fields` the user pinned in Settings),
 * which on click opens a fuller, labeled popover with everything the session
 * reported. Adapter-generic — reads only the `usage` bag; empty pieces are
 * simply skipped, so a session that hasn't reported yet (or an adapter that
 * fills a subset) never shows blanks.
 */
export function SessionUsageBar({ usage, fields }: { usage: UsageBag; fields: string[] }) {
  const { t } = useI18n();
  const used = numVal(usage.ctxUsedPercent);
  const free = numVal(usage.ctxFreePercent);
  const windowSize = numVal(usage.ctxWindowSize);
  const model = strVal(usage.model);
  const version = strVal(usage.version);
  const duration = numVal(usage.durationMs);
  const apiDuration = numVal(usage.apiDurationMs);
  const linesAdded = numVal(usage.linesAdded);
  const linesRemoved = numVal(usage.linesRemoved);

  const has = (field: string) => fields.includes(field);

  // --- lean bar segments (respect the user's field selection) ---
  const segments: ReactNode[] = [];

  if (has('model') && model) {
    segments.push(
      <span key="model" className="flex items-center gap-1.5">
        <Cpu size={11} className="flex-none text-dim" />
        <span className="max-w-[140px] truncate font-semibold text-foreground">{model}</span>
      </span>,
    );
  }

  const wantsCtx = has('ctxBar') || has('ctxPercent') || has('ctxFree') || has('ctxWindow');
  if (wantsCtx && (used !== undefined || windowSize !== undefined)) {
    segments.push(
      <span key="ctx" className="flex items-center gap-1.5">
        <span className="text-dim">ctx</span>
        {has('ctxBar') && used !== undefined ? <Meter pct={used} className="h-[5px] w-12 align-middle" /> : null}
        {has('ctxPercent') && used !== undefined ? (
          <span className={cn('font-semibold tabular-nums', ctxTextColor(used))}>{used}%</span>
        ) : null}
        {has('ctxFree') && free !== undefined ? (
          <span className="text-muted-foreground">{free}% {t('pane.usage.free')}</span>
        ) : null}
        {has('ctxWindow') && windowSize !== undefined ? (
          <span className="text-dim">/ {formatWindow(windowSize)}</span>
        ) : null}
      </span>,
    );
  }

  if ((has('time') && duration !== undefined) || (has('apiTime') && apiDuration !== undefined)) {
    segments.push(
      <span key="time" className="flex items-center gap-1.5">
        <Timer size={11} className="flex-none text-dim" />
        {has('time') && duration !== undefined ? <span>{formatDuration(duration)}</span> : null}
        {has('apiTime') && apiDuration !== undefined ? (
          <span className="text-dim">
            {t('pane.usage.api')} {formatDuration(apiDuration)}
          </span>
        ) : null}
      </span>,
    );
  }

  if (has('lines') && (linesAdded !== undefined || linesRemoved !== undefined)) {
    segments.push(
      <span key="lines" className="ml-auto flex items-center gap-1.5">
        <span className="text-emerald-400">+{linesAdded ?? 0}</span>
        <span className="text-red-400">−{linesRemoved ?? 0}</span>
      </span>,
    );
  }

  if (segments.length === 0) return null;

  // --- detailed popover (always shows the full picture) ---
  const tiles: ReactNode[] = [];
  if (duration !== undefined)
    tiles.push(<Tile key="time" label={t('settings.contextIndicator.field.time')} value={formatDuration(duration)} />);
  if (apiDuration !== undefined)
    tiles.push(<Tile key="api" label={t('settings.contextIndicator.field.apiTime')} value={formatDuration(apiDuration)} />);

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t('pane.usage.ariaLabel')}
          className="flex h-7 w-full flex-none cursor-pointer items-center gap-3 border-t border-border bg-card/60 px-3 font-mono text-[10.5px] leading-none text-muted-foreground transition-colors duration-[120ms] ease hover:bg-card"
        >
          {segments}
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={0} className="w-72 p-3.5">
        <div className="flex items-center gap-2">
          {model ? <span className="text-[13.5px] font-semibold tracking-[-0.01em]">{model}</span> : null}
          {version ? (
            <span className="rounded-full border border-border px-1.5 py-px font-mono text-[10px] text-muted-foreground">
              v{version.replace(/^v/, '')}
            </span>
          ) : null}
        </div>

        {used !== undefined || windowSize !== undefined ? (
          <div className="mt-3 border-t border-border pt-3">
            <div className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.07em] text-dim">
              {t('pane.usage.contextWindow')}
            </div>
            {used !== undefined ? <Meter pct={used} className="h-2 w-full" /> : null}
            <div className="mt-1.5 flex justify-between font-mono text-[11px] text-muted-foreground">
              <span>
                {used !== undefined ? (
                  <>
                    <b className={cn('font-bold', ctxTextColor(used))}>{used}%</b> {t('pane.usage.used')}
                    {free !== undefined ? ` · ${free}% ${t('pane.usage.free')}` : ''}
                  </>
                ) : (
                  t('pane.usage.contextWindow')
                )}
              </span>
              {windowSize !== undefined ? <span>{formatWindow(windowSize)}</span> : null}
            </div>
          </div>
        ) : null}

        {tiles.length > 0 || linesAdded !== undefined || linesRemoved !== undefined ? (
          <div className="mt-3 grid grid-cols-2 gap-2">
            {tiles}
            {linesAdded !== undefined || linesRemoved !== undefined ? (
              <div className="col-span-2 flex items-center justify-between rounded-md border border-border bg-panel px-2.5 py-2">
                <span className="text-[10px] uppercase tracking-[0.05em] text-dim">
                  {t('settings.contextIndicator.field.lines')}
                </span>
                <span className="font-mono text-[13px] font-semibold tabular-nums">
                  <span className="text-emerald-400">+{linesAdded ?? 0}</span>{' '}
                  <span className="text-red-400">−{linesRemoved ?? 0}</span>
                </span>
              </div>
            ) : null}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border bg-panel px-2.5 py-2">
      <div className="text-[10px] uppercase tracking-[0.05em] text-dim">{label}</div>
      <div className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums">{value}</div>
    </div>
  );
}
