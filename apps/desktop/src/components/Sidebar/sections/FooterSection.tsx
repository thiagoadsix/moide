import type { ReactNode } from 'react';
import { ChevronDown, Settings as SettingsIcon } from 'lucide-react';
import type { AppSettings, SessionInfo } from '@moide/protocol';
import type { ConnState } from '../../../lib/daemon';
import {
  ctxBarColor,
  ctxTextColor,
  listContextUsage,
  parseRateLimits,
  rateLimitKind,
} from '../../../lib/usage';
import { useI18n } from '../../../i18n/I18nProvider';
import { LOCALES } from '../../../i18n/translations';
import { useLocaleFade } from '../../../i18n/useLocaleFade';
import { Button } from '../../ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../ui/collapsible';
import { SidebarFooter } from '../../ui/sidebar';
import { EarthIcon } from '../../ui/icons/earth';
import { Lamp, UsageRing } from '../../glyphs';
import { cn } from '../../../lib/utils';
import { hintClass } from '../styles';

const i18nFadeClass = 'motion-reduce:[animation:none] [animation:i18n-fade-in_160ms_ease]';

const CONN_LABEL_KEY: Record<ConnState, string> = {
  connected: 'daemon.status.connected',
  connecting: 'daemon.status.connecting',
  disconnected: 'daemon.status.disconnected',
};

interface FooterSectionProps {
  sessions: SessionInfo[];
  settings: AppSettings;
  connState: ConnState;
  daemonPort: number | null;
  isTauri: boolean;
  lastError: string | null;
  lastErrorCode: string | null;
  errorContent: ReactNode;
  setSettingsOpen: (open: boolean) => void;
  onSelect: (sessionId: string) => void;
}

/** The sidebar footer — error banner, settings trigger, language switcher,
 * context-usage rollup (collapsed: summary of the hottest session; expanded:
 * every session reporting context, each clickable to open it) and the daemon
 * connection status card. */
export function FooterSection(props: FooterSectionProps) {
  const {
    sessions,
    settings,
    connState,
    daemonPort,
    isTauri,
    lastError,
    lastErrorCode,
    errorContent,
    setSettingsOpen,
  } = props;
  const { locale, setLocale, t } = useI18n();
  /** Global context rollup for the footer — every session reporting context,
   * hottest first. `[0]` is the collapsed summary (the session closest to
   * its limit); the whole list is the expanded breakdown. Empty when the
   * feature is off or nothing is reporting yet. */
  const contextUsage = settings.contextIndicator.enabled ? listContextUsage(sessions) : [];
  const contextPeak = contextUsage[0] ?? null;
  /** Account-wide plan limits (session 5h, weekly, Fable once it ships) —
   * same across sessions, so read from whichever session first reported
   * them. */
  const rateLimits = settings.contextIndicator.enabled
    ? parseRateLimits(sessions.find((s) => typeof s.usage?.rateLimits === 'string')?.usage)
    : [];
  /** Compact reset hint: "46m", "2h 3m", or "Thu 13:00" for >24h out. */
  const formatReset = (reset: number | null): string => {
    if (!reset) return '';
    const ms = reset * 1000 - Date.now();
    if (ms <= 0) return '';
    const min = Math.round(ms / 60000);
    if (min < 60) return `${min}m`;
    if (min < 60 * 24) return `${Math.floor(min / 60)}h ${min % 60}m`;
    const d = new Date(reset * 1000);
    return `${d.toLocaleDateString(locale, { weekday: 'short' })} ${d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}`;
  };

  const notTauriHintRef = useLocaleFade<HTMLParagraphElement>();
  const languageLabelRef = useLocaleFade<HTMLSpanElement>();
  const statusLabelRef = useLocaleFade<HTMLSpanElement>();
  const statusPortRef = useLocaleFade<HTMLSpanElement>();

  return (
    <SidebarFooter>
      {lastError && lastErrorCode !== 'not_a_repo' ? (
        <p className="m-0 block break-words rounded-sm border border-destructive/40 bg-destructive/10 px-[9px] py-[7px] text-xs leading-[1.45] font-medium text-destructive [animation:banner-in_180ms_ease] motion-reduce:[animation:none]">
          {errorContent}
        </p>
      ) : null}
      {!isTauri ? (
        <p ref={notTauriHintRef} className={cn(hintClass, i18nFadeClass)}>
          {t('daemon.notTauri')}
        </p>
      ) : null}

      <Button
        type="button"
        data-tour="sidebar.settings"
        variant="ghost"
        className="w-full justify-start gap-2"
        onClick={() => setSettingsOpen(true)}
      >
        <SettingsIcon size={14} className="flex-none opacity-75" />
        {t('settings.trigger')}
      </Button>

      <div className="flex items-center gap-2 px-1 py-1 text-xs text-muted-foreground">
        <span className="flex flex-none">
          <EarthIcon size={14} className="opacity-75" />
        </span>
        <span ref={languageLabelRef} className={cn('min-w-0 flex-1 truncate', i18nFadeClass)}>
          {t('language.label')}
        </span>
        <div className="flex flex-none gap-1">
          {LOCALES.map((l) => (
            <Button
              key={l}
              type="button"
              variant="outline"
              size="xs"
              className={cn(
                'rounded-[5px] border-border bg-transparent px-[7px] py-1 font-mono text-[10px] font-semibold tracking-[0.05em] text-muted-foreground transition-[background-color,border-color,color,transform] duration-[120ms] ease hover:border-dim hover:bg-transparent hover:text-foreground active:scale-[0.92] dark:border-border dark:bg-transparent dark:hover:border-dim dark:hover:bg-transparent',
                l === locale && 'border-dim bg-muted text-foreground dark:border-dim dark:bg-muted',
              )}
              onClick={() => setLocale(l)}
            >
              {l === 'en' ? 'EN' : 'PT'}
            </Button>
          ))}
        </div>
      </div>

      {contextPeak ? (
        <Collapsible className="rounded-md border border-border bg-muted">
          <CollapsibleTrigger asChild>
            <button
              type="button"
              title={t('sidebar.usage.aggregateTooltip', { count: String(contextUsage.length) })}
              className="group/ctx flex w-full items-center gap-2 px-2 py-[6px] text-left"
            >
              <span className="flex-none text-[10px] font-semibold uppercase tracking-[0.06em] text-dim">ctx</span>
              <span className="flex h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-card">
                <span
                  className={cn('h-full rounded-full transition-[width]', ctxBarColor(contextPeak.pct))}
                  style={{ width: `${Math.min(100, Math.max(0, contextPeak.pct))}%` }}
                />
              </span>
              <span className={cn('flex-none font-mono text-[11px] font-semibold tabular-nums', ctxTextColor(contextPeak.pct))}>
                {contextPeak.pct}%
              </span>
              {contextUsage.length > 1 ? (
                <span className="flex-none rounded-full border border-border px-1.5 py-px font-mono text-[10px] text-muted-foreground">
                  {contextUsage.length}
                </span>
              ) : null}
              <ChevronDown
                size={13}
                className="flex-none text-dim transition-transform duration-150 group-data-[state=open]/ctx:rotate-180"
              />
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="flex flex-col gap-2 border-t border-border p-1.5">
              {rateLimits.length ? (
                <div>
                  <div className="px-1 pb-1 text-[9.5px] font-semibold uppercase tracking-[0.07em] text-dim">
                    {t('sidebar.usage.planLabel')}
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {rateLimits.map((rl) => {
                      const kind = rateLimitKind(rl.key);
                      const label =
                        kind === 'other' ? rl.key.replace(/_/g, ' ') : t(`sidebar.usage.limit.${kind}`);
                      const reset = formatReset(rl.reset);
                      return (
                        <div key={rl.key} className="flex items-center gap-2">
                          <div className="w-[104px] flex-none">
                            <div className="truncate text-[11px] leading-tight text-foreground" title={label}>
                              {label}
                            </div>
                            {reset ? <div className="truncate text-[9px] leading-tight text-dim">{reset}</div> : null}
                          </div>
                          <span className="flex h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-card">
                            <span
                              className={cn('h-full rounded-full', ctxBarColor(rl.pct))}
                              style={{ width: `${Math.min(100, Math.max(0, rl.pct))}%` }}
                            />
                          </span>
                          <span
                            className={cn(
                              'w-8 flex-none text-right font-mono text-[10.5px] font-semibold tabular-nums',
                              ctxTextColor(rl.pct),
                            )}
                          >
                            {rl.pct}%
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              <div>
                <div className="px-1 pb-1 text-[9.5px] font-semibold uppercase tracking-[0.07em] text-dim">
                  {t('sidebar.usage.sessionsLabel')}
                </div>
                <ul className="flex flex-col gap-px">
                  {contextUsage.map(({ session, pct }) => (
                    <li key={session.id}>
                      <button
                        type="button"
                        onClick={() => props.onSelect(session.id)}
                        className="flex w-full items-center gap-2 rounded-sm px-1.5 py-1 text-left transition-colors duration-[120ms] ease hover:bg-sidebar-accent"
                      >
                        <UsageRing pct={pct} size={12} />
                        <span className="min-w-0 flex-1 truncate text-[11.5px] text-foreground">{session.title}</span>
                        <span
                          className={cn(
                            'flex-none font-mono text-[10.5px] font-semibold tabular-nums',
                            ctxTextColor(pct),
                          )}
                        >
                          {pct}%
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </CollapsibleContent>
        </Collapsible>
      ) : null}

      <div className="flex items-center justify-center rounded-md border border-border bg-muted px-2 py-[7px]">
        <span className="flex size-[26px] flex-none items-center justify-center rounded-sm border border-border bg-card">
          <Lamp status={connState === 'connected' ? 'running' : 'exited'} className="mr-0" />
        </span>
        <div className="ml-2.5 flex min-w-0 max-w-[400px] flex-1 flex-col gap-px">
          <span ref={statusLabelRef} className={cn('truncate text-[12.5px] text-foreground', i18nFadeClass)}>
            {t(CONN_LABEL_KEY[connState])}
          </span>
          {connState === 'connected' && daemonPort ? (
            <span
              ref={statusPortRef}
              className={cn('truncate font-mono text-[10.5px] text-muted-foreground', i18nFadeClass)}
            >
              {t('daemon.status.port', { port: daemonPort })}
            </span>
          ) : null}
        </div>
      </div>
    </SidebarFooter>
  );
}
