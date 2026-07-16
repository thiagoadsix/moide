import { useEffect, useRef, useState, type ReactNode } from 'react';
import { RotateCcw, ScrollText, Square, Users } from 'lucide-react';
import type {
  AdapterInfo,
  ContextIndicatorSettings,
  GateKind,
  SessionInfo,
  TeamInfo,
  TeamMemberInfo,
  WorkspaceInfo,
} from '@moide/protocol';
import type { BroadcastDelivery, MergeResult, TranscriptTail } from '../../App';
import { useI18n } from '../../i18n/I18nProvider';
import { numVal } from '../../lib/usage';
import { cn } from '../../lib/utils';
import { UsageRing } from '../glyphs';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Skeleton } from '../ui/skeleton';
import { Textarea } from '../ui/textarea';
import { ActivityDrawer } from './ActivityDrawer';
import { CopyAttachButton } from './CopyAttachButton';
import { DoneBand } from './DoneBand';
import { GateBar } from './GateBar';
import { ROLE_ICONS } from './role-icons';
import { dotToneClass } from './status';

const metaBadgeClass =
  'flex-none rounded-[4px] bg-card px-1 py-px font-mono text-[10px] text-muted-foreground';

const sectionLabelClass =
  'm-0 px-0.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground';

/** Roster thumbnail pull cadence — thumbnails are client-driven
 * request/reply only; the daemon never pushes previews. */
const PREVIEW_REFRESH_MS = 3000;

/** The orchestrator's preview well is the tallest thing on screen — the lead
 * is the member most worth watching; workers get a shorter well in the grid. */
const previewWellClass = (variant: 'hero' | 'tile') =>
  cn(
    'pointer-events-none w-full overflow-hidden rounded-[6px] border border-border bg-background',
    variant === 'hero' ? 'h-40' : 'h-28',
  );

/** Compact age for the panel status cluster ("12s", "3 min", "2 h", "1 d") —
 * formatted statically at render; every `session.updated` transition
 * re-renders the roster, which is fresh enough (no polling by design). */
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
  /** `session.sendText` round trip — resolves delivered-ok (`false` on absence
   * or a typed error); powers the drawer chat. */
  onSendText(sessionId: string, text: string): Promise<boolean>;
  /** `session.interrupt` — fire-and-forget interrupt of a running member. */
  onInterrupt(sessionId: string): void;
  /** `session.respawn` round trip for an exited member of an active team —
   * resolves ok (`false` when the pane is gone). */
  onRespawn(sessionId: string): Promise<boolean>;
  /** `team.broadcast` round trip — resolves per-member delivery outcomes
   * (`null` on disconnect / a typed error). */
  onBroadcast(teamId: string, text: string): Promise<BroadcastDelivery[] | null>;
  /** `team.merge` round trip for this team — resolves `{ok,reason}`; drives
   * the DoneBand's merge action. Team-bound by App (no `teamId` arg). */
  onMerge(): Promise<MergeResult>;
  /** `team.gate.force` fire-and-forget for this team — overrides a stuck gate
   * of the given kind. Team-bound by App. */
  onForceOpen(kind: GateKind): void;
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
  onSendText,
  onInterrupt,
  onRespawn,
  onBroadcast,
  onMerge,
  onForceOpen,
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

  const [respawningId, setRespawningId] = useState<string | null>(null);
  const [respawnFailedId, setRespawnFailedId] = useState<string | null>(null);
  const respawnFailedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (respawnFailedTimer.current) clearTimeout(respawnFailedTimer.current);
    },
    [],
  );

  const respawnMemberCard = async (memberId: string, sessionId: string) => {
    setRespawningId(memberId);
    setRespawnFailedId(null);
    const ok = await onRespawn(sessionId);
    setRespawningId(null);
    if (ok) return;
    setRespawnFailedId(memberId);
    if (respawnFailedTimer.current) clearTimeout(respawnFailedTimer.current);
    respawnFailedTimer.current = setTimeout(() => setRespawnFailedId(null), 4000);
  };

  const [broadcastDraft, setBroadcastDraft] = useState('');
  const [broadcasting, setBroadcasting] = useState(false);
  const [broadcastSummary, setBroadcastSummary] = useState<string | null>(null);

  const submitBroadcast = async () => {
    if (broadcasting || broadcastDraft.trim() === '') return;
    setBroadcasting(true);
    setBroadcastSummary(null);
    const delivered = await onBroadcast(team.id, broadcastDraft);
    setBroadcasting(false);
    if (delivered === null) {
      setBroadcastSummary(t('teams.control.broadcast.failed'));
      return;
    }
    setBroadcastDraft('');
    const okCount = delivered.filter((entry) => entry.ok).length;
    const failedNames = delivered.filter((entry) => !entry.ok).map((entry) => entry.memberName);
    const parts = [t('teams.control.broadcast.result', { ok: okCount, total: delivered.length })];
    if (failedNames.length > 0) {
      parts.push(t('teams.control.broadcast.failedNames', { names: failedNames.join(', ') }));
    }
    setBroadcastSummary(parts.join(' · '));
  };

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
   * panels stay compact, with no requests issued for them. */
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

  const renderPanel = (member: TeamMemberInfo, variant: 'hero' | 'tile') => {
    const session = sessions.find((s) => s.id === member.sessionId);
    const running = session?.status === 'running';
    const exitCode = session?.exitCode ?? null;
    const failed =
      member.spawnStatus === 'failed-to-start' || (exitCode !== null && exitCode !== 0);
    const attention = running && session?.activity === 'attention';
    const RoleIcon = ROLE_ICONS[member.role];
    const usedPct =
      contextIndicator.enabled && running && session?.usage
        ? numVal(session.usage.ctxUsedPercent)
        : undefined;

    const statusText = memberStatusText(member, session);
    const stateWord =
      running && session?.activity !== undefined
        ? t(`teams.drawer.state.${session.activity}`)
        : statusText;
    const age =
      session?.lastOutputAt !== undefined
        ? formatCompactAge(session.lastOutputAt, Date.now())
        : null;

    const previewSupported =
      session !== undefined && running && session.activity !== undefined;
    const previewText = previewSupported ? previews[session.id] : undefined;

    /** In the hero it rides the header's right edge; in tiles it becomes a
     * footer line so a long state never crushes the member name. */
    const statusCluster = (
      <span
        className={cn(
          'max-w-56 flex-none truncate pl-1 font-mono text-[10.5px]',
          failed ? 'text-destructive' : attention ? 'text-foreground' : 'text-muted-foreground',
        )}
        title={
          age !== null
            ? `${statusText} · ${t('teams.roster.lastActivity', { time: age })}`
            : statusText
        }
      >
        {stateWord}
        {age !== null ? ` · ${age}` : ''}
      </span>
    );

    return (
      <article
        key={member.id}
        className={cn(
          'group/row relative flex min-w-0 flex-col gap-2 rounded-lg border bg-card px-3 py-2.5',
          'transition-colors duration-150 ease-out',
          failed ? 'border-destructive/30' : 'border-border',
          session ? 'hover:border-muted-foreground/35' : 'opacity-70',
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              'size-2 flex-none rounded-full',
              failed ? 'bg-destructive/80' : dotToneClass(running === true, session?.activity),
            )}
            aria-hidden
          />
          <RoleIcon size={12} className="flex-none text-muted-foreground" aria-hidden />
          {session ? (
            <button
              type="button"
              className="min-w-0 cursor-pointer truncate text-left text-[12.5px] font-semibold text-foreground after:absolute after:inset-0 after:content-['']"
              title={session.title || undefined}
              onClick={() => onSelectSession(session.id)}
            >
              {member.name}
            </button>
          ) : (
            <span className="min-w-0 truncate text-[12.5px] font-semibold text-muted-foreground">
              {member.name}
            </span>
          )}
          <span className="ml-auto flex flex-none items-center gap-1">
            {usedPct !== undefined ? <UsageRing pct={usedPct} /> : null}
            {session?.attachCommand ? (
              <CopyAttachButton
                copied={copiedAttachMemberId === member.id}
                command={session.attachCommand}
                onCopy={() => copyAttachCommand(member.id, session.attachCommand!)}
              />
            ) : null}
            {session !== undefined && running && backend === 'tmux' ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="relative flex-none cursor-pointer text-muted-foreground opacity-0 transition-opacity duration-150 group-hover/row:opacity-100 focus-visible:opacity-100 hover:text-foreground"
                aria-label={t('teams.control.interrupt')}
                title={t('teams.control.interrupt')}
                onClick={() => onInterrupt(session.id)}
              >
                <Square size={12} aria-hidden />
              </Button>
            ) : null}
            {session !== undefined && session.status === 'exited' && !ended && backend === 'tmux' ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="relative flex-none cursor-pointer text-muted-foreground transition-colors duration-150 hover:text-foreground disabled:opacity-60"
                aria-label={t('teams.control.respawn')}
                title={t('teams.control.respawn')}
                disabled={respawningId === member.id}
                onClick={() => respawnMemberCard(member.id, session.id)}
              >
                <RotateCcw
                  size={12}
                  aria-hidden
                  className={respawningId === member.id ? 'animate-spin' : undefined}
                />
              </Button>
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
            {variant === 'hero' || !session ? statusCluster : null}
          </span>
        </div>
        {previewSupported ? (
          previewText === undefined ? (
            <Skeleton className={cn('w-full rounded-[6px]', variant === 'hero' ? 'h-40' : 'h-28')} />
          ) : previewText === '' ? null : (
            <div role="img" aria-label={t('teams.roster.preview')} className={previewWellClass(variant)}>
              <div className="flex h-full flex-col justify-end overflow-hidden px-2.5 py-2 [mask-image:linear-gradient(to_bottom,transparent,black_16px)]">
                <pre
                  className={cn(
                    'm-0 font-mono leading-[1.55] whitespace-pre text-muted-foreground',
                    variant === 'hero' ? 'text-[10.5px]' : 'text-[9.5px]',
                  )}
                >
                  {previewText}
                </pre>
              </div>
            </div>
          )
        ) : null}
        {variant === 'tile' && session ? (
          <div className="flex min-w-0 items-center">{statusCluster}</div>
        ) : null}
        {respawnFailedId === member.id ? (
          <p className="m-0 flex-none text-[10.5px] text-destructive">
            {t('teams.control.respawnFailed')}
          </p>
        ) : null}
      </article>
    );
  };

  const leads = team.members.filter((m) => m.role === 'lead');
  const workers = team.members.filter((m) => m.role === 'worker');
  const reviewers = team.members.filter((m) => m.role === 'reviewer');

  /** Header aggregate — the two-second answer before reading any panel.
   * Buckets follow the activity vocabulary; attention is rendered brighter
   * (grayscale emphasis, never hue) because it is the one that wants a look. */
  const memberSessions = team.members
    .map((m) => sessions.find((s) => s.id === m.sessionId))
    .filter((s): s is SessionInfo => s !== undefined && s.status === 'running');
  const attentionCount = memberSessions.filter((s) => s.activity === 'attention').length;
  const workingCount = memberSessions.filter((s) => s.activity === 'working').length;
  const idleCount = memberSessions.filter((s) => s.activity === 'idle').length;
  const summaryParts: ReactNode[] = [];
  if (attentionCount > 0)
    summaryParts.push(
      <span key="attention" className="text-foreground">
        {t('teams.roster.summary.attention', { count: attentionCount })}
      </span>,
    );
  if (workingCount > 0)
    summaryParts.push(
      <span key="working">{t('teams.roster.summary.working', { count: workingCount })}</span>,
    );
  if (idleCount > 0)
    summaryParts.push(
      <span key="idle">{t('teams.roster.summary.idle', { count: idleCount })}</span>,
    );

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
        {summaryParts.length > 0 ? (
          <span className="flex flex-none items-center gap-1 font-mono text-[10px] text-muted-foreground">
            {summaryParts.map((part, i) => (
              <span key={i} className="flex items-center gap-1">
                {i > 0 ? <span aria-hidden>·</span> : null}
                {part}
              </span>
            ))}
          </span>
        ) : null}
        {workspace ? (
          <span
            className="ml-auto min-w-0 truncate font-mono text-[10.5px] text-muted-foreground"
            title={workspace.worktreePath}
          >
            {workspace.worktreePath}
          </span>
        ) : null}
      </header>
      {!ended && memberSessions.length > 0 ? (
        <form
          className="mx-4 mt-3 flex flex-none items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submitBroadcast();
          }}
        >
          <Textarea
            value={broadcastDraft}
            onChange={(event) => setBroadcastDraft(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                event.preventDefault();
                void submitBroadcast();
              }
            }}
            placeholder={t('teams.control.broadcast.placeholder', { count: memberSessions.length })}
            rows={1}
            disabled={broadcasting}
            className="max-h-24 min-h-8 flex-1 resize-none px-2.5 py-1.5 font-mono text-[11px]"
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            className="flex-none cursor-pointer"
            disabled={broadcasting || broadcastDraft.trim() === ''}
          >
            {t('teams.control.broadcast.send')}
          </Button>
        </form>
      ) : null}
      {broadcastSummary !== null ? (
        <p className="mx-4 mt-1.5 mb-0 flex-none font-mono text-[10.5px] text-muted-foreground">
          {broadcastSummary}
        </p>
      ) : null}
      <GateBar gates={team.gates} members={team.members} sessions={sessions} />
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
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3">
          {leads.length > 0 ? (
            <section className="flex flex-none flex-col gap-1.5">
              <h3 className={sectionLabelClass}>{t('teams.roster.section.lead')}</h3>
              {leads.map((member) => renderPanel(member, 'hero'))}
            </section>
          ) : null}
          {workers.length > 0 ? (
            <section className="flex flex-none flex-col gap-1.5">
              <h3 className={sectionLabelClass}>{t('teams.roster.section.workers')}</h3>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(300px,1fr))] gap-2.5">
                {workers.map((member) => renderPanel(member, 'tile'))}
              </div>
            </section>
          ) : null}
          {reviewers.length > 0 ? (
            <section className="flex flex-none flex-col gap-1.5">
              <h3 className={sectionLabelClass}>{t('teams.roster.section.reviewer')}</h3>
              {reviewers.length > 1 ? (
                <div className="grid grid-cols-[repeat(auto-fit,minmax(300px,1fr))] gap-2.5">
                  {reviewers.map((member) => renderPanel(member, 'tile'))}
                </div>
              ) : (
                reviewers.map((member) => renderPanel(member, 'tile'))
              )}
            </section>
          ) : null}
        </div>
      )}
      {/* Merge / force-open action band — top-level flex-none sibling (its own
       * `mx-4` aligns with GateBar / the broadcast bar). Self-guards to null
       * until the review gate lands or a gate is stuck, so it stays hidden
       * through the roster's normal lifecycle and only pins to the bottom
       * below the reviewers once the team is landable. */}
      <DoneBand team={team} gates={team.gates} onMerge={onMerge} onForceOpen={onForceOpen} />
      {drawerMember ? (
        <ActivityDrawer
          key={drawerMember.id}
          open={activityDrawer?.open === true}
          memberName={drawerMember.name}
          role={drawerMember.role}
          session={drawerSession}
          adapterLabel={
            drawerSession
              ? (adapters.find((a) => a.id === drawerSession.adapterId)?.label ??
                drawerSession.adapterId)
              : null
          }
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
          onSendText={onSendText}
          onInterrupt={onInterrupt}
          onRespawn={onRespawn}
          respawnable={!ended && backend === 'tmux'}
        />
      ) : null}
    </div>
  );
}
