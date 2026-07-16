import { useRef } from 'react';
import { Cog, Crown, Search, Users, type LucideIcon } from 'lucide-react';
import type { SessionInfo, TeamInfo, TeamMemberInfo, TeamRole } from '@moide/protocol';
import { useI18n } from '../../../i18n/I18nProvider';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip';
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubItem,
  SidebarSeparator,
} from '../../ui/sidebar';
import { PlusIcon, type PlusIconHandle } from '../../ui/icons/plus';
import { cn } from '../../../lib/utils';
import {
  navItemBase,
  navItemLabelClass,
  railClass,
  sessionTitleClass,
  workspaceBadgeClass,
} from '../styles';

/** Icon per team role — the prototype's crown/gear/magnifier glyphs
 * (`0-journey.html`) mapped to their lucide equivalents. Icons are per ROLE,
 * not per adapter: with a single provider today an adapter icon would say
 * nothing about what the member *does* in the team. */
const TEAM_ROLE_ICONS: Record<TeamRole, LucideIcon> = {
  lead: Crown,
  worker: Cog,
  reviewer: Search,
};

interface TeamsPanelProps {
  teams: TeamInfo[];
  backend: 'pty' | 'tmux' | null;
  sessionById: Map<string, SessionInfo>;
  selectedId: string | null;
  selectedTeamId: string | null;
  onSelect: (sessionId: string) => void;
  onSelectTeam: (teamId: string) => void;
  onNewTeam: () => void;
}

/** The Times tab (TEAM-06/09). A member IS a session with team metadata —
 * everything live about it (running/exited, exit code) is read off the
 * session list via `sessionId`, never duplicated on the team record.
 *
 * "Novo time" on a pty backend: a disabled button swallows pointer events,
 * so the tooltip anchors on a wrapper span instead — TEAM-09 wants the
 * *reason* visible, not just an inert disabled state. The button is also
 * disabled while `backend` is still unknown (`null`, pre-`hello`) — no
 * tooltip then: there is no reason to explain yet, just no daemon answer. */
export function TeamsPanel(props: TeamsPanelProps) {
  const { teams, backend, sessionById, selectedId, selectedTeamId } = props;
  const { t } = useI18n();
  const newTeamPlusRef = useRef<PlusIconHandle>(null);

  const renderTeamMemberRow = (member: TeamMemberInfo) => {
    const session = sessionById.get(member.sessionId);
    const running = session?.status === 'running';
    const exitCode = session?.exitCode ?? null;
    const failed = member.spawnStatus === 'failed-to-start' || (exitCode !== null && exitCode !== 0);
    /** Clicking a member opens it as a normal terminal session — the whole
     * existing select/attach/replay flow, nothing team-specific. A member
     * whose session is gone (removed) has nothing to open. */
    const memberSelected = session !== undefined && selectedId === session.id;
    const RoleIcon = TEAM_ROLE_ICONS[member.role];
    return (
      <SidebarMenuSubItem key={member.id}>
        <div
          role="button"
          tabIndex={0}
          className={cn(
            'group/row flex items-center gap-[5px] rounded-sm border px-2 py-1 text-[12.5px]',
            railClass(running, session?.activity),
            memberSelected ? 'border-border bg-sidebar-accent' : 'border-transparent hover:bg-sidebar-accent',
            session ? 'cursor-pointer' : 'cursor-default opacity-60',
          )}
          onClick={() => session && props.onSelect(session.id)}
          onKeyDown={(e) => {
            if (session && (e.key === 'Enter' || e.key === ' ')) props.onSelect(session.id);
          }}
        >
          <span
            className="flex flex-none items-center text-muted-foreground"
            title={t(`teams.member.role.${member.role}`)}
          >
            <RoleIcon size={12} />
          </span>
          <span className={sessionTitleClass}>{member.name}</span>
          <span
            className={cn(
              'flex-none font-mono text-[10px] tracking-[0.03em]',
              failed ? 'text-destructive' : running ? 'text-dim' : 'text-dim/70',
            )}
          >
            {member.spawnStatus === 'failed-to-start'
              ? t('teams.member.failedToStart')
              : running
                ? t('session.status.running')
                : t('session.status.exited')}
          </span>
        </div>
      </SidebarMenuSubItem>
    );
  };

  /** Ended teams stay listed (never auto-deleted, see `TeamInfo.status`),
   * just dimmed as a whole with an explicit "encerrado" tag on the row. */
  const renderTeamNode = (team: TeamInfo) => {
    const ended = team.status === 'ended';
    const isTeamSelected = selectedTeamId === team.id;
    const teamRunning =
      !ended && team.members.some((m) => sessionById.get(m.sessionId)?.status === 'running');
    return (
      <SidebarMenuItem key={team.id} className={cn(ended && 'opacity-55')}>
        <div
          role="button"
          tabIndex={0}
          title={team.branch}
          className={cn(
            'group/row flex cursor-pointer items-center gap-[5px] rounded-sm border border-transparent px-2 py-1.5',
            railClass(teamRunning),
            isTeamSelected ? 'border-border bg-sidebar-accent' : 'hover:bg-sidebar-accent',
          )}
          onClick={() => props.onSelectTeam(team.id)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') props.onSelectTeam(team.id);
          }}
        >
          <span className={sessionTitleClass}>{team.name}</span>
          <span className={workspaceBadgeClass} title={team.branch}>
            {team.branch}
          </span>
          {ended ? <span className={workspaceBadgeClass}>{t('teams.status.ended')}</span> : null}
        </div>
        <SidebarMenuSub className="mt-0.5 ml-3 border-transparent px-0">
          {team.members.map((member) => renderTeamMemberRow(member))}
        </SidebarMenuSub>
      </SidebarMenuItem>
    );
  };

  return (
    <SidebarGroup className="flex min-h-0 flex-1 flex-col">
      <SidebarGroupLabel className="gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-dim">
        <Users size={12} className="flex-none opacity-60" />
        <span>{t('teams.group.label')}</span>
      </SidebarGroupLabel>

      <SidebarMenu>
        <SidebarMenuItem>
          {backend === 'pty' ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="block w-full" tabIndex={0}>
                  <SidebarMenuButton className={navItemBase} disabled>
                    <PlusIcon size={14} className="flex-none" />
                    <span className={navItemLabelClass}>{t('teams.new.action')}</span>
                  </SidebarMenuButton>
                </span>
              </TooltipTrigger>
              <TooltipContent side="bottom">{t('teams.new.requiresTmux')}</TooltipContent>
            </Tooltip>
          ) : (
            <SidebarMenuButton
              className={navItemBase}
              disabled={backend === null}
              onClick={() => props.onNewTeam()}
              onMouseEnter={() => newTeamPlusRef.current?.startAnimation()}
              onMouseLeave={() => newTeamPlusRef.current?.stopAnimation()}
            >
              <PlusIcon ref={newTeamPlusRef} size={14} className="flex-none" />
              <span className={navItemLabelClass}>{t('teams.new.action')}</span>
            </SidebarMenuButton>
          )}
        </SidebarMenuItem>
      </SidebarMenu>

      <SidebarSeparator className="my-2" />

      <SidebarMenu className="min-h-0 flex-1 overflow-y-auto border-l border-border pl-[5px]">
        {teams.length === 0 ? (
          <li className="px-2 py-1 text-[12.5px] text-muted-foreground">
            {t('teams.list.empty')}
          </li>
        ) : (
          teams.map((team) => renderTeamNode(team))
        )}
      </SidebarMenu>
    </SidebarGroup>
  );
}
