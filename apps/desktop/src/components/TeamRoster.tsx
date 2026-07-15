import { useEffect, useRef, useState } from 'react';
import { Cog, Crown, Search, Users, type LucideIcon } from 'lucide-react';
import type {
  AdapterInfo,
  ContextIndicatorSettings,
  SessionInfo,
  TeamInfo,
  TeamMemberInfo,
  TeamRole,
  WorkspaceInfo,
} from '@moide/protocol';
import { useI18n } from '../i18n/I18nProvider';
import { cn } from '../lib/utils';
import { Lamp } from './Lamp';
import { SessionUsageBar } from './SessionUsageBar';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { CopyIcon, type CopyIconHandle } from './ui/icons/copy';

/** Icon per team role — mirrors `TEAM_ROLE_ICONS` in Sidebar.tsx (the
 * prototype's crown/gear/magnifier glyphs); duplicated here because both maps
 * are per-file rendering vocabulary, not a shared contract. */
const ROLE_ICONS: Record<TeamRole, LucideIcon> = {
  lead: Crown,
  worker: Cog,
  reviewer: Search,
};

/** Mono metadata chip — same vocabulary as Sidebar.tsx's `workspaceBadgeClass`. */
const metaBadgeClass =
  'flex-none rounded-[4px] bg-card px-1 py-px font-mono text-[10px] text-muted-foreground';

interface TeamRosterProps {
  team: TeamInfo;
  /** The full session list — a member IS a session (join via
   * `member.sessionId`), so everything live on a card (status, exit code,
   * title, usage, attach command) is read from here, never from the team
   * record (spec TEAM-07: existing signals only). */
  sessions: SessionInfo[];
  /** Resolves the team's one shared worktree (`team.workspaceId`) for the
   * header path — may no longer exist for an ended team. */
  workspaces: WorkspaceInfo[];
  /** Adapter labels for the per-card adapter line. */
  adapters: AdapterInfo[];
  /** Context-usage badge config — when enabled, a running member card that
   * reports usage gets the exact same `SessionUsageBar` the pane shows. */
  contextIndicator: ContextIndicatorSettings;
  /** Opens a member as a normal terminal session — App's `selectSession`,
   * which also clears the team selection, returning the main area to the
   * terminals (spec TEAM-07 AC3). */
  onSelectSession(sessionId: string): void;
}

/**
 * The roster grid the main area shows while a team is selected (in place of
 * the pane view — spec TEAM-07): a header naming the team's anchor
 * (branch + shared worktree + active/ended) over one card per member. Etapa 1
 * is deliberately signal-poor: cards derive everything from the member's own
 * `SessionInfo` (running / exited + code, live title, opt-in context usage,
 * copy-attach) — no working/idle heuristics, no thumbnails (etapa 2).
 */
export function TeamRoster({
  team,
  sessions,
  workspaces,
  adapters,
  contextIndicator,
  onSelectSession,
}: TeamRosterProps) {
  const { t } = useI18n();
  const ended = team.status === 'ended';
  const workspace = workspaces.find((w) => w.id === team.workspaceId);

  /** Member id whose attach command was just copied — flips that card's copy
   * tooltip to a confirmation for a beat, then clears itself. Same pattern as
   * the sidebar session row's copy-attach affordance. */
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

  const renderMemberCard = (member: TeamMemberInfo) => {
    const session = sessions.find((s) => s.id === member.sessionId);
    const running = session?.status === 'running';
    const exitCode = session?.exitCode ?? null;
    const failed =
      member.spawnStatus === 'failed-to-start' || (exitCode !== null && exitCode !== 0);
    const RoleIcon = ROLE_ICONS[member.role];
    const adapterLabel = session
      ? (adapters.find((a) => a.id === session.adapterId)?.label ?? session.adapterId)
      : null;

    // Existing signals only (spec TEAM-07): failed-to-start beats everything
    // (that member never had a live session), then the session's own
    // running/exited(+code), then "session removed" for a member whose
    // session is gone from the list (ended team, removed session).
    const statusText =
      member.spawnStatus === 'failed-to-start'
        ? t('teams.member.failedToStart')
        : session === undefined
          ? t('teams.roster.sessionRemoved')
          : running
            ? t('session.status.running')
            : exitCode !== null && exitCode !== 0
              ? t('teams.roster.exitedWithCode', { code: exitCode })
              : t('session.status.exited');

    return (
      // div-with-button-role, not <button> — the card nests interactive
      // children (copy-attach, the usage bar's popover trigger), same as the
      // sidebar's session rows.
      <div
        key={member.id}
        role="button"
        tabIndex={session ? 0 : -1}
        className={cn(
          'group/card flex min-w-0 flex-col gap-2 rounded-xl border bg-muted p-3 text-left transition-colors duration-[120ms] ease',
          failed ? 'border-destructive/40' : 'border-border',
          session
            ? cn('cursor-pointer', failed ? 'hover:border-destructive/70' : 'hover:border-dim')
            : 'cursor-default opacity-60',
        )}
        onClick={() => session && onSelectSession(session.id)}
        onKeyDown={(e) => {
          if (session && (e.key === 'Enter' || e.key === ' ')) onSelectSession(session.id);
        }}
      >
        <div className="flex items-center gap-2.5">
          <span
            className="flex size-8 flex-none items-center justify-center rounded-md border border-border bg-card text-muted-foreground"
            title={t(`teams.member.role.${member.role}`)}
          >
            <RoleIcon size={14} />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-1.5">
              <strong className="truncate text-[13px] font-semibold text-foreground">
                {member.name}
              </strong>
              <Badge
                variant="outline"
                className="h-4 flex-none rounded-full px-1.5 font-mono text-[9.5px] uppercase tracking-[0.05em] text-muted-foreground"
              >
                {t(`teams.member.role.${member.role}`)}
              </Badge>
            </span>
            {adapterLabel ? (
              <span className="truncate font-mono text-[10.5px] text-dim">{adapterLabel}</span>
            ) : null}
          </div>
          <span className="flex flex-none items-center">
            <Lamp status={running ? 'running' : 'exited'} className="mr-1.5" />
            <span
              className={cn(
                'font-mono text-[10.5px]',
                failed ? 'text-destructive' : running ? 'text-muted-foreground' : 'text-dim',
              )}
            >
              {statusText}
            </span>
          </span>
        </div>
        {/* Live title via the title watcher — what the member is doing right
         * now, straight off its session (may differ from the member name). */}
        {session ? (
          <p className="m-0 truncate font-mono text-[11px] text-muted-foreground" title={session.title}>
            {session.title}
          </p>
        ) : null}
        {session?.attachCommand ? (
          <div className="flex items-center gap-1.5">
            <code
              className="min-w-0 flex-1 truncate font-mono text-[10px] text-dim"
              title={session.attachCommand}
            >
              {session.attachCommand}
            </code>
            <CopyAttachButton
              copied={copiedAttachMemberId === member.id}
              onCopy={() => copyAttachCommand(member.id, session.attachCommand!)}
            />
          </div>
        ) : null}
        {/* The exact usage badge the pane shows, same gating (enabled + live
         * session that reported usage) — see PaneView. Negative margins pull
         * it flush to the card edges so its own top border reads as a card
         * footer; the wrapper swallows clicks so the popover trigger doesn't
         * also select the session. */}
        {contextIndicator.enabled && session && session.status === 'running' && session.usage ? (
          <div
            className="-mx-3 -mb-3 mt-0.5 overflow-hidden rounded-b-xl"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <SessionUsageBar usage={session.usage} fields={contextIndicator.fields} />
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {/* Same chrome as a pane header — the roster replaces the pane view
       * inside the one outer <main> card, so it inherits that card's border
       * and only draws its own divider. */}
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
          className={cn(
            'h-4 flex-none rounded-full px-1.5 font-mono text-[9.5px]',
            ended ? 'text-dim' : 'text-muted-foreground',
          )}
        >
          {ended ? t('teams.status.ended') : t('teams.roster.status.active')}
        </Badge>
        {workspace ? (
          <span
            className="ml-auto min-w-0 truncate font-mono text-[10.5px] text-dim"
            title={workspace.worktreePath}
          >
            {workspace.worktreePath}
          </span>
        ) : null}
      </header>
      {ended ? (
        <p className="mx-4 mt-3 mb-0 flex-none rounded-md border border-border bg-card px-3 py-2 text-xs leading-[1.45] text-muted-foreground">
          {t('teams.roster.endedBanner')}
        </p>
      ) : null}
      {team.members.length === 0 ? (
        <div className="flex flex-1 items-center justify-center p-6 text-center">
          <p className="m-0 text-[12px] text-muted-foreground">{t('teams.roster.empty')}</p>
        </div>
      ) : (
        <div
          className={cn(
            'grid min-h-0 flex-1 content-start gap-3 overflow-y-auto p-4',
            'grid-cols-1 md:grid-cols-2 xl:grid-cols-3',
            ended && 'opacity-80',
          )}
        >
          {team.members.map((member) => renderMemberCard(member))}
        </div>
      )}
    </div>
  );
}

/** Hover-animated copy button — same affordance as the sidebar session row's
 * copy-attach (CopyIcon + tooltip flipping to a "copied" beat). */
function CopyAttachButton({ copied, onCopy }: { copied: boolean; onCopy: () => void }) {
  const { t } = useI18n();
  const iconRef = useRef<CopyIconHandle>(null);
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className="flex-none cursor-pointer rounded-[4px] border-0 bg-transparent px-[5px] py-0.5 text-muted-foreground opacity-0 hover:bg-border hover:text-foreground group-hover/card:opacity-100 dark:hover:bg-border"
      title={copied ? t('session.action.copyAttach.copied') : t('session.action.copyAttach')}
      onClick={(e) => {
        e.stopPropagation();
        onCopy();
      }}
      onMouseEnter={() => iconRef.current?.startAnimation()}
      onMouseLeave={() => iconRef.current?.stopAnimation()}
    >
      <CopyIcon ref={iconRef} size={12} />
    </Button>
  );
}
