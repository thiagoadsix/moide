import { useEffect, useRef, useState } from 'react';
import type { SessionInfo, TeamRole } from '@moide/protocol';
import type { TranscriptTail } from '../../App';
import { useI18n } from '../../i18n/I18nProvider';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { CopyIcon, type CopyIconHandle } from '../ui/icons/copy';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet';
import { Skeleton } from '../ui/skeleton';
import { ROLE_ICONS } from './role-icons';

/** Same lightness/motion vocabulary as the sidebar's `railToneClass` (status
 * by lightness and motion, never hue — DESIGN.md), restated for a real
 * element instead of a `before:` pseudo. */
const dotToneClass = (running: boolean, activity?: SessionInfo['activity']) => {
  if (!running) return 'bg-dim';
  if (activity === 'idle') return 'bg-muted-foreground';
  if (activity === 'attention')
    return 'bg-foreground animate-[rail-pulse_1.2s_steps(2,end)_infinite] motion-reduce:animate-none';
  return 'bg-foreground animate-[rail-pulse_2.4s_ease-in-out_infinite] motion-reduce:animate-none';
};

interface ActivityDrawerProps {
  open: boolean;
  memberName: string;
  role: TeamRole;
  /** May belong to an exited member — tmux transcripts outlive the process,
   * so the drawer keeps working until the session record is removed. */
  session: SessionInfo | undefined;
  statusText: string;
  lastActivityText: string | null;
  onOpenChange(open: boolean): void;
  onFetchTranscript(sessionId: string): Promise<TranscriptTail | null>;
}

export function ActivityDrawer({
  open,
  memberName,
  role,
  session,
  statusText,
  lastActivityText,
  onOpenChange,
  onFetchTranscript,
}: ActivityDrawerProps) {
  const { t } = useI18n();
  const RoleIcon = ROLE_ICONS[role];
  const running = session?.status === 'running';
  const sessionId = session?.id;
  const activity = session?.activity;
  const lastOutputAt = session?.lastOutputAt;

  /** `undefined` until the first reply lands (skeleton); a `null` refetch
   * result (daemon unreachable) keeps whatever is already on screen. */
  const [tail, setTail] = useState<TranscriptTail | undefined>(undefined);

  /** Fetch on open, refetch on `session.updated` transition frames (activity
   * or last-output change) — no polling while the drawer sits open. */
  useEffect(() => {
    if (!open || sessionId === undefined) return;
    let stale = false;
    void onFetchTranscript(sessionId).then((result) => {
      if (stale) return;
      setTail((prev) => result ?? prev ?? { text: '', truncated: false });
    });
    return () => {
      stale = true;
    };
  }, [open, sessionId, activity, lastOutputAt, onFetchTranscript]);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (el !== null) el.scrollTop = el.scrollHeight;
  }, [open, tail]);

  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyIconRef = useRef<CopyIconHandle>(null);
  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );

  const copyTranscript = () => {
    if (tail === undefined || tail.text === '') return;
    void navigator.clipboard.writeText(tail.text);
    setCopied(true);
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopied(false), 1500);
  };

  const stateText =
    running && activity !== undefined ? t(`teams.drawer.state.${activity}`) : statusText;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-[min(560px,92vw)] gap-0 data-[side=right]:sm:max-w-xl"
      >
        <SheetHeader className="flex-none border-b border-border pr-12">
          <SheetTitle className="flex min-w-0 items-center gap-2 text-[13px] font-semibold">
            <span
              className={cn('size-2 flex-none rounded-full', dotToneClass(running, activity))}
              aria-hidden
            />
            <span className="min-w-0 truncate">{memberName}</span>
            <span className="flex flex-none items-center gap-1 font-mono text-[10px] font-normal text-muted-foreground">
              <RoleIcon size={11} aria-hidden />
              {t(`teams.member.role.${role}`)}
            </span>
          </SheetTitle>
          <SheetDescription className="flex min-w-0 items-center gap-1.5 font-mono text-[10.5px]">
            <span className="flex-none">{stateText}</span>
            {lastActivityText !== null ? (
              <span className="min-w-0 truncate" title={t('teams.roster.lastActivity.title')}>
                · {t('teams.roster.lastActivity', { time: lastActivityText })}
              </span>
            ) : null}
          </SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-1.5 p-4">
          <div className="flex flex-none items-center gap-2">
            <span className="font-mono text-[10px] tracking-wide text-muted-foreground uppercase">
              {t('teams.drawer.transcript')}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="ml-auto flex-none cursor-pointer text-muted-foreground hover:text-foreground"
              disabled={tail === undefined || tail.text === ''}
              aria-label={copied ? t('teams.drawer.copy.copied') : t('teams.drawer.copy')}
              title={t('teams.drawer.copy')}
              onClick={copyTranscript}
              onMouseEnter={() => copyIconRef.current?.startAnimation()}
              onMouseLeave={() => copyIconRef.current?.stopAnimation()}
            >
              <CopyIcon ref={copyIconRef} size={12} />
              <span aria-live="polite" className="sr-only">
                {copied ? t('teams.drawer.copy.copied') : ''}
              </span>
            </Button>
          </div>
          {tail === undefined ? (
            <Skeleton className="min-h-0 flex-1 rounded-[4px]" />
          ) : tail.text === '' ? (
            <p className="m-0 text-xs text-muted-foreground">{t('teams.drawer.empty')}</p>
          ) : (
            <div
              ref={scrollRef}
              className="min-h-0 flex-1 overflow-y-auto rounded-[4px] border border-border bg-background px-2.5 py-2"
            >
              {tail.truncated ? (
                <p className="m-0 pb-1 font-mono text-[10px] text-dim">
                  {t('teams.drawer.truncated')}
                </p>
              ) : null}
              <pre className="m-0 font-mono text-[11px] leading-[1.55] break-words whitespace-pre-wrap text-foreground">
                {tail.text}
              </pre>
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
