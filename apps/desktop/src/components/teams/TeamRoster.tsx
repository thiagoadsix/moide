import { useEffect, useRef, useState } from 'react';
import { ScrollText, Users } from 'lucide-react';
import type {
  AdapterInfo,
  ContextIndicatorSettings,
  SessionInfo,
  TeamInfo,
  TeamMemberInfo,
  WorkspaceInfo,
} from '@moide/protocol';
import type { TranscriptTail } from '../../App';
import { useI18n } from '../../i18n/I18nProvider';
import { numVal } from '../../lib/usage';
import { cn } from '../../lib/utils';
import { UsageRing } from '../glyphs';
import { railToneClass } from '../Sidebar';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Skeleton } from '../ui/skeleton';
import { ActivityDrawer } from './ActivityDrawer';
import { CopyAttachButton } from './CopyAttachButton';
import { ROLE_ICONS } from './role-icons';

const metaBadgeClass =
  'flex-none rounded-[4px] bg-card px-1 py-px font-mono text-[10px] text-muted-foreground';

/** Roster thumbnail pull cadence — thumbnails are client-driven
 * request/reply only; the daemon never pushes previews. */
const PREVIEW_REFRESH_MS = 3000;

const rowRailClass = (running: boolean, failed: boolean, activity?: SessionInfo['activity']) =>
  cn(
    "relative before:absolute before:top-2 before:bottom-2 before:left-[3px] before:w-0.5 before:rounded-full before:content-['']",
    failed ? 'before:bg-destructive/70' : railToneClass(running, activity),
  );

/** Compact age for the card meta ("12s", "3 min", "2 h", "1 d") — formatted
 * statically at render; every `session.updated` transition re-renders the
 * roster, which is fresh enough for this etapa (no polling by design). */
function formatCompactAge(lastOutputAt: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - lastOutputAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  return `${Math.floor(hours / 24)} d`;
}

interface TeamRosterProps {
  team: TeamInfo;
  sessions: SessionInfo[];
  workspaces: WorkspaceInfo[];
  adapters: AdapterInfo[];
  contextIndicator: ContextIndicatorSettings;
  /** Which backend the daemon booted with — transcripts are a tmux feature
   * that outlives exited members, so the activity-drawer affordance is gated
   * on this (plus the session record existing), not on per-session signals
   * like `activity`, which say nothing once the process is gone. */
  backend: 'pty' | 'tmux' | null;
  onSelectSession(sessionId: string): void;
  /** Removes this (ended) team's record and its exited member sessions — the
   * worktree is untouched and goes back to the Sessions tab. */
  onRemoveTeam(teamId: string): void;
  /** `session.preview` round trip — resolves `''` when the backend can't
   * capture (pty, dead session) and `null` when the daemon is unreachable;
   * both mean "no thumbnail". Must be referentially stable. */
  onFetchPreview(sessionId: string): Promise<string | null>;
  /** `session.transcript` round trip — resolves `text: ''` when no
   * transcript exists (pty) and `null` when the daemon is unreachable. Must
   * be referentially stable. */
  onFetchTranscript(sessionId: string): Promise<TranscriptTail | null>;
}

export function TeamRoster({
  team,
  sessions,
  workspaces,
  adapters,
  contextIndicator,
  backend,
  onSelectSession,
  onRemoveTeam,
  onFetchPreview,
  onFetchTranscript,
}: TeamRosterProps) {
  const { t } = useI18n();
  const ended = team.status === 'ended';
  const workspace = workspaces.find((w) => w.id === team.workspaceId);

  const [copiedAttachMemberId, setCopiedAttachMemberId] = useState<string | null>(null);
  const copiedAttachTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copiedAttachTimer.current) clearTimeout(copiedAttachTimer.current);
    },
    [],
  );

  const copyAttachCommand = (memberId: string, attachCommand: string) => {
    void navigator.clipboard.writeText(attachCommand);
    setCopiedAttachMemberId(memberId);
    if (copiedAttachTimer.current) clearTimeout(copiedAttachTimer.current);
    copiedAttachTimer.current = setTimeout(() => setCopiedAttachMemberId(null), 1500);
  };

  /** Which member's activity drawer is showing — closing flips `open` but
   * keeps the member id, so the sheet stays mounted through its exit
   * animation instead of vanishing mid-slide. */
  const [activityDrawer, setActivityDrawer] = useState<{
    memberId: string;
    open: boolean;
  } | null>(null);

  const memberStatusText = (member: TeamMemberInfo, session: SessionInfo | undefined) => {
    const exitCode = session?.exitCode ?? null;
    return member.spawnStatus === 'failed-to-start'
      ? t('teams.member.failedToStart')
      : session === undefined
        ? t('teams.roster.sessionRemoved')
        : session.status === 'running'
          ? t('session.status.running')
          : exitCode !== null && exitCode !== 0
            ? t('teams.roster.exitedWithCode', { code: exitCode })
            : t('session.status.exited');
  };

  /** sessionId → last captured pane text, `''` after an empty reply (backend
   * can't capture → thumbnail hidden), absent until the first reply lands
   * (skeleton). Trimmed of trailing whitespace at write time. */
  const [previews, setPreviews] = useState<Record<string, string>>({});

  /** Only running sessions that advertise `activity` (a tmux-transcript
   * capability signal, absent on pty) are polled — pty and exited member
   * cards stay exactly as before, with no requests issued for them. */
  const previewableKey = team.members
    .map((member) => sessions.find((s) => s.id === member.sessionId))
    .filter(
      (s): s is SessionInfo =>
        s !== undefined && s.status === 'running' && s.activity !== undefined,
    )
    .map((s) => s.id)
    .join('\n');

  useEffect(() => {
    if (previewableKey === '') return;
    let cancelled = false;
    const inFlight = new Set<string>();
    const tick = () => {
      for (const sessionId of previewableKey.split('\n')) {
        if (inFlight.has(sessionId)) continue;
        inFlight.add(sessionId);
        void onFetchPreview(sessionId).then((text) => {
          inFlight.delete(sessionId);
          if (cancelled || text === null) return;
          const trimmed = text.replace(/\s+$/, '');
          setPreviews((prev) =>
            prev[sessionId] === trimmed ? prev : { ...prev, [sessionId]: trimmed },
          );
        });
      }
    };
    tick();
    const timer = setInterval(tick, PREVIEW_REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [onFetchPreview, previewableKey]);

  const renderMemberRow = (member: TeamMemberInfo) => {
    const session = sessions.find((s) => s.id === member.sessionId);
    const running = session?.status === 'running';
    const exitCode = session?.exitCode ?? null;
    const failed =
      member.spawnStatus === 'failed-to-start' || (exitCode !== null && exitCode !== 0);
    const RoleIcon = ROLE_ICONS[member.role];
    const usedPct =
      contextIndicator.enabled && running && session?.usage
        ? numVal(session.usage.ctxUsedPercent)
        : undefined;

    const statusText = memberStatusText(member, session);

    const previewSupported =
      session !== undefined && running && session.activity !== undefined;
    const previewText = previewSupported && session ? previews[session.id] : undefined;

    return (
      <li
        key={member.id}
        className={cn(
          'group/row flex min-w-0 flex-col gap-2 px-4 py-2.5',
          rowRailClass(running, failed, session?.activity),
          'transition-colors duration-150 ease-out',
          session && 'hover:bg-card',
        )}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          {session ? (
            <button
              type="button"
              className="min-w-0 cursor-pointer truncate text-left text-[12.5px] font-semibold text-foreground after:absolute after:inset-0 after:content-['']"
              onClick={() => onSelectSession(session.id)}
            >
              {member.name}
            </button>
          ) : (
            <span className="min-w-0 truncate text-[12.5px] font-semibold text-foreground">
              {member.name}
            </span>
          )}
          <span
            className="flex flex-none items-center gap-1 font-mono text-[10px] text-muted-foreground"
          >
            <RoleIcon size={11} aria-hidden />
            {t(`teams.member.role.${member.role}`)}
          </span>
          <span
            className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-muted-foreground"
            title={session?.title}
          >
            {session?.title ?? ''}
          </span>
          {usedPct !== undefined ? <UsageRing pct={usedPct} /> : null}
          {session ? (
            <span className="flex-none font-mono text-[10px] text-muted-foreground">
              {adapters.find((a) => a.id === session.adapterId)?.label ?? session.adapterId}
            </span>
          ) : null}
          {session?.attachCommand ? (
            <CopyAttachButton
              copied={copiedAttachMemberId === member.id}
              command={session.attachCommand}
              onCopy={() => copyAttachCommand(member.id, session.attachCommand!)}
            />
          ) : null}
          {session !== undefined && backend === 'tmux' ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="relative flex-none cursor-pointer text-muted-foreground opacity-0 transition-opacity duration-150 group-hover/row:opacity-100 focus-visible:opacity-100 hover:text-foreground"
              aria-label={t('teams.roster.activity.open')}
              title={t('teams.roster.activity.open')}
              onClick={() => setActivityDrawer({ memberId: member.id, open: true })}
            >
              <ScrollText size={12} aria-hidden />
            </Button>
          ) : null}
          {session?.lastOutputAt !== undefined ? (
            <span
              className="flex-none font-mono text-[10px] text-muted-foreground"
              title={t('teams.roster.lastActivity.title')}
            >
              {t('teams.roster.lastActivity', {
                time: formatCompactAge(session.lastOutputAt, Date.now()),
              })}
            </span>
          ) : null}
          <span
            className={cn(
              'w-28 flex-none truncate text-right font-mono text-[10.5px]',
              failed ? 'text-destructive' : 'text-muted-foreground',
            )}
            title={statusText}
          >
            {statusText}
          </span>
        </div>
        {previewSupported ? (
          previewText === undefined ? (
            <Skeleton className="h-24 w-full rounded-[4px]" />
          ) : previewText === '' ? null : (
            <div
              role="img"
              aria-label={t('teams.roster.preview')}
              className="pointer-events-none flex h-24 flex-col justify-end overflow-hidden rounded-[4px] border border-border bg-background px-2 py-1.5"
            >
              <pre className="m-0 font-mono text-[9.5px] leading-[1.5] whitespace-pre text-muted-foreground">
                {previewText}
              </pre>
            </div>
          )
        ) : null}
      </li>
    );
  };

  const drawerMember = activityDrawer
    ? team.members.find((m) => m.id === activityDrawer.memberId)
    : undefined;
  const drawerSession = drawerMember
    ? sessions.find((s) => s.id === drawerMember.sessionId)
    : undefined;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <header className="flex flex-none items-center gap-2 border-b border-border px-3 py-2">
        <Users size={14} className="flex-none text-muted-foreground" />
        <strong className="min-w-0 truncate font-mono text-[12.5px] font-semibold">
          {team.name}
        </strong>
        <span className={metaBadgeClass} title={team.branch}>
          {team.branch}
        </span>
        <Badge
          variant="outline"
          className="h-4 flex-none rounded-full px-1.5 font-mono text-[9.5px] text-muted-foreground"
        >
          {ended ? t('teams.status.ended') : t('teams.roster.status.active')}
        </Badge>
        {workspace ? (
          <span
            className="ml-auto min-w-0 truncate font-mono text-[10.5px] text-muted-foreground"
            title={workspace.worktreePath}
          >
            {workspace.worktreePath}
          </span>
        ) : null}
      </header>
      {ended ? (
        <div className="mx-4 mt-3 mb-0 flex flex-none items-center gap-3 rounded-md border border-border bg-card px-3 py-2">
          <p className="m-0 min-w-0 flex-1 text-xs leading-[1.45] text-muted-foreground">
            {t('teams.roster.endedBanner')}
          </p>
          <button
            type="button"
            className="flex-none cursor-pointer rounded-md bg-destructive/10 px-2.5 py-1 text-[11px] font-medium text-destructive transition-colors duration-150 hover:bg-destructive/20"
            onClick={() => onRemoveTeam(team.id)}
          >
            {t('teams.roster.remove')}
          </button>
        </div>
      ) : null}
      {team.members.length === 0 ? (
        <div className="flex flex-1 items-center justify-center p-6 text-center">
          <p className="m-0 text-[12px] text-muted-foreground">{t('teams.roster.empty')}</p>
        </div>
      ) : (
        <ul
          role="list"
          className="m-0 flex min-h-0 flex-1 list-none flex-col content-start divide-y divide-border overflow-y-auto p-0 pt-1"
        >
          {team.members.map((member) => renderMemberRow(member))}
        </ul>
      )}
      {drawerMember ? (
        <ActivityDrawer
          key={drawerMember.id}
          open={activityDrawer?.open === true}
          memberName={drawerMember.name}
          role={drawerMember.role}
          session={drawerSession}
          statusText={memberStatusText(drawerMember, drawerSession)}
          lastActivityText={
            drawerSession?.lastOutputAt !== undefined
              ? formatCompactAge(drawerSession.lastOutputAt, Date.now())
              : null
          }
          onOpenChange={(nextOpen) =>
            setActivityDrawer((prev) => (prev ? { ...prev, open: nextOpen } : prev))
          }
          onFetchTranscript={onFetchTranscript}
        />
      ) : null}
    </div>
  );
}
