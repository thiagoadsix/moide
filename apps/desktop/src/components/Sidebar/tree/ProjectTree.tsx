import type { Dispatch, KeyboardEvent, SetStateAction } from 'react';
import type { ProjectInfo, WorkspaceInfo } from '@moide/protocol';
import { Wrench } from 'lucide-react';
import { useI18n } from '../../../i18n/I18nProvider';
import { Button } from '../../ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../ui/collapsible';
import { SidebarMenu, SidebarMenuItem } from '../../ui/sidebar';
import { ChevronLeftIcon } from '../../ui/icons/chevron-left';
import { FolderIcon } from '../../ui/icons/folder';
import { PlusIcon, type PlusIconHandle } from '../../ui/icons/plus';
import { XIcon, type XIconHandle } from '../../ui/icons/x';
import { cn } from '../../../lib/utils';
import { toggleSetMember } from '../helpers';
import { chevronClass, rowXAlwaysVisibleClass } from '../styles';
import { WorkspaceNode } from './WorkspaceNode';
import type { WorkspaceTreeProps } from '../types';

interface ProjectTreeProps {
  projects: ProjectInfo[];
  rootWorkspacesByRepo: Map<string, WorkspaceInfo[]>;
  collapsedProjects: Set<string>;
  setCollapsedProjects: Dispatch<SetStateAction<Set<string>>>;
  openFormForProject: (repoPath: string) => void;
  openProjectSetup: (project: ProjectInfo) => void;
  onRemoveProject: (projectId: string) => void;
  tree: WorkspaceTreeProps;
}

/** The projects list — one collapsible header per pinned project, with its
 * root workspaces (and their subtrees) nested underneath. */
export function ProjectTree(props: ProjectTreeProps) {
  const {
    projects,
    rootWorkspacesByRepo,
    collapsedProjects,
    setCollapsedProjects,
    openFormForProject,
    openProjectSetup,
  } = props;
  const { t } = useI18n();
  return (
    <SidebarMenu data-tour="sidebar.session-list" className="min-h-0 flex-1 overflow-y-auto border-l border-border pl-[5px]">
      {projects.length === 0 ? (
        <li className="px-2 py-1 text-[12.5px] text-muted-foreground">{t('workspace.list.empty')}</li>
      ) : (
        projects.map((project) => {
          const projectWorkspaces = rootWorkspacesByRepo.get(project.repoPath) ?? [];
          const projectCollapsed = collapsedProjects.has(project.id);
          /** Plain closure vars, not `useRef` — this runs per project inside
           * a loop, so a hook here would break the rules of hooks. */
          let newFromProjectIconHandle: PlusIconHandle | null = null;
          let removeProjectIconHandle: XIconHandle | null = null;
          /** A plain div doesn't get native button Enter/Space activation
           * the way CollapsibleTrigger's default `<button>` rendering would
           * — restored manually here since `asChild` swaps it for this div. */
          const onTriggerKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            setCollapsedProjects((prev) => toggleSetMember(prev, project.id));
          };
          return (
            <SidebarMenuItem
              key={project.id}
              className="[&+&]:mt-1 [&+&]:border-t [&+&]:border-border [&+&]:pt-1"
            >
              <Collapsible
                open={!projectCollapsed}
                onOpenChange={(open) =>
                  setCollapsedProjects((prev) => {
                    const next = new Set(prev);
                    if (open) next.delete(project.id);
                    else next.add(project.id);
                    return next;
                  })
                }
              >
                <CollapsibleTrigger asChild>
                  <div
                    role="button"
                    tabIndex={0}
                    className="group/proj flex cursor-pointer items-center gap-1.5 rounded-sm px-1 py-1.5 text-xs text-muted-foreground hover:bg-sidebar-accent"
                    onKeyDown={onTriggerKeyDown}
                  >
                    <ChevronLeftIcon
                      size={14}
                      className={cn(
                        chevronClass(projectCollapsed),
                        projectCollapsed && 'group-hover/proj:text-foreground',
                      )}
                    />
                    <FolderIcon size={13} className="flex-none opacity-75" />
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground" title={project.repoPath}>
                      {project.name}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className={rowXAlwaysVisibleClass}
                      title={t('workspace.new.action')}
                      onClick={(e) => {
                        e.stopPropagation();
                        openFormForProject(project.repoPath);
                      }}
                      onMouseEnter={() => newFromProjectIconHandle?.startAnimation()}
                      onMouseLeave={() => newFromProjectIconHandle?.stopAnimation()}
                    >
                      <PlusIcon ref={(handle) => { newFromProjectIconHandle = handle; }} size={12} />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className={rowXAlwaysVisibleClass}
                      title={t('workspace.project.setup')}
                      onClick={(e) => {
                        e.stopPropagation();
                        openProjectSetup(project);
                      }}
                    >
                      <Wrench size={12} />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className={rowXAlwaysVisibleClass}
                      title={t('workspace.project.remove')}
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onRemoveProject(project.id);
                      }}
                      onMouseEnter={() => removeProjectIconHandle?.startAnimation()}
                      onMouseLeave={() => removeProjectIconHandle?.stopAnimation()}
                    >
                      <XIcon ref={(handle) => { removeProjectIconHandle = handle; }} size={12} />
                    </Button>
                  </div>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  {projectWorkspaces.length === 0 ? (
                    <p className="m-0 px-2 pt-0.5 pb-1 text-xs text-dim">{t('workspace.list.empty')}</p>
                  ) : (
                    <SidebarMenu>
                      {projectWorkspaces.map((ws) => (
                        <WorkspaceNode key={ws.id} ws={ws} depth={0} {...props.tree} />
                      ))}
                    </SidebarMenu>
                  )}
                </CollapsibleContent>
              </Collapsible>
            </SidebarMenuItem>
          );
        })
      )}
    </SidebarMenu>
  );
}
