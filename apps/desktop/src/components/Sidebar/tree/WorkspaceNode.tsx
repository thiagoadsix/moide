import type { WorkspaceInfo } from '@moide/protocol';
import { Wrench } from 'lucide-react';
import { useI18n } from '../../../i18n/I18nProvider';
import { Button } from '../../ui/button';
import { Collapsible, CollapsibleContent } from '../../ui/collapsible';
import { SidebarMenuItem, SidebarMenuSub, SidebarMenuSubItem } from '../../ui/sidebar';
import { ChevronLeftIcon } from '../../ui/icons/chevron-left';
import { GitBranchIcon, type GitBranchIconHandle } from '../../ui/icons/git-branch';
import { PlusIcon, type PlusIconHandle } from '../../ui/icons/plus';
import { RefreshCwIcon, type RefreshCwIconHandle } from '../../ui/icons/refresh-cw';
import { XIcon, type XIconHandle } from '../../ui/icons/x';
import { cn } from '../../../lib/utils';
import { toggleSetMember } from '../helpers';
import {
  chevronClass,
  hintClass,
  railClass,
  rowXAlwaysVisibleClass,
  rowXClass,
  sessionTitleClass,
  workspaceBadgeClass,
} from '../styles';
import { SessionRow } from './SessionRow';
import type { WorkspaceTreeProps } from '../types';

interface WorkspaceNodeProps extends WorkspaceTreeProps {
  ws: WorkspaceInfo;
  depth: number;
}

/** One workspace row plus its subtree (sessions, adapter picker, child
 * workspaces branched off it). Sessions belong to a workspace by matching
 * `cwd`, never by reference — a workspace can have zero, one, or many at
 * once. Icon handles are plain closure vars, not `useRef` — inherited from
 * this node's loop-era code (useRef conversion is a flagged follow-up). */
export function WorkspaceNode(props: WorkspaceNodeProps) {
  const { ws, depth, ...tree } = props;
  const {
    sessions,
    adapters,
    selectedId,
    childrenByParent,
    collapsedWorkspaces,
    setCollapsedWorkspaces,
    expandedConflicts,
    setExpandedConflicts,
    newSessionPickerFor,
    setNewSessionPickerFor,
    setConfirmRemoveWorkspace,
    branchOffWorkspace,
    triggerCreateSession,
  } = tree;
  const { t } = useI18n();
  const workspaceSessions = sessions.filter((s) => s.cwd === ws.worktreePath);
  const running = workspaceSessions.some((s) => s.status === 'running');
  const children = childrenByParent.get(ws.id) ?? [];
  const nodeCollapsed = collapsedWorkspaces.has(ws.id);
  const toggleNode = () => setCollapsedWorkspaces((prev) => toggleSetMember(prev, ws.id));
  /** Preserves today's one-click-to-attach for the common case (exactly one
   * session). With zero or several, there's no single obvious target, so
   * the click just reveals the list instead. */
  const rowClick = () => {
    if (workspaceSessions.length === 1) props.onSelect(workspaceSessions[0].id);
    else toggleNode();
  };
  const availableAdapters = adapters.filter((a) => a.available);
  const pickerOpen = newSessionPickerFor === ws.id;
  const isRowSelected = Boolean(
    selectedId && workspaceSessions.some((s) => s.id === selectedId),
  );
  let conflictsIconHandle: GitBranchIconHandle | null = null;
  let branchOffIconHandle: PlusIconHandle | null = null;
  let syncIconHandle: RefreshCwIconHandle | null = null;
  let removeIconHandle: XIconHandle | null = null;
  let cancelPickerIconHandle: XIconHandle | null = null;
  return (
    <SidebarMenuItem>
      <div
        role="button"
        tabIndex={0}
        title={ws.branch}
        className={cn(
          'group/row flex cursor-pointer items-center gap-[5px] rounded-sm border border-transparent px-2 py-1.5',
          railClass(running),
          isRowSelected ? 'border-border bg-sidebar-accent' : 'hover:bg-sidebar-accent',
        )}
        onClick={rowClick}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') rowClick();
        }}
      >
        <button
          type="button"
          className="mr-1 flex flex-none cursor-pointer items-center justify-center border-0 bg-transparent p-0"
          title={t('workspace.node.toggle')}
          onClick={(e) => {
            e.stopPropagation();
            toggleNode();
          }}
        >
          <ChevronLeftIcon size={14} className={chevronClass(nodeCollapsed)} />
        </button>
        {depth > 0 ? (
          <span className="flex-none text-xs leading-none text-dim" aria-hidden>
            ↳
          </span>
        ) : null}
        <span className={sessionTitleClass}>{ws.branch}</span>

        {ws.rebasing ? (
          <button
            type="button"
            className="flex flex-none cursor-pointer items-center gap-[3px] border-0 bg-transparent p-0 font-mono text-[10px] text-foreground [animation:lamp-pulse_2.4s_ease-in-out_infinite] motion-reduce:[animation:none]"
            title={t('workspace.sync.conflict', { count: ws.conflicts.length })}
            onClick={(e) => {
              e.stopPropagation();
              setExpandedConflicts((cur) => (cur === ws.id ? null : ws.id));
            }}
            onMouseEnter={() => conflictsIconHandle?.startAnimation()}
            onMouseLeave={() => conflictsIconHandle?.stopAnimation()}
          >
            <GitBranchIcon ref={(handle) => { conflictsIconHandle = handle; }} size={12} />
            <span>{ws.conflicts.length}</span>
          </button>
        ) : (
          <>
            {ws.behind ? (
              <button
                type="button"
                className={cn(workspaceBadgeClass, 'cursor-pointer border-0 hover:bg-border hover:text-foreground')}
                title={t('workspace.status.behind', { count: ws.behind })}
                onClick={(e) => {
                  e.stopPropagation();
                  props.onSyncWorkspace(ws.id);
                }}
              >
                ↓{ws.behind}
              </button>
            ) : null}
            {ws.ahead ? (
              <span className={workspaceBadgeClass} title={t('workspace.status.ahead', { count: ws.ahead })}>
                ↑{ws.ahead}
              </span>
            ) : null}
          </>
        )}
        {ws.dirty ? (
          <span className="size-1.5 flex-none rounded-full bg-dim" title={t('workspace.status.dirty')} />
        ) : null}

        <Button
          type="button"
          variant="ghost"
          size="xs"
          className={rowXClass(isRowSelected)}
          title={t('workspace.action.branchOff')}
          onClick={(e) => {
            e.stopPropagation();
            branchOffWorkspace(ws);
          }}
          onMouseEnter={() => branchOffIconHandle?.startAnimation()}
          onMouseLeave={() => branchOffIconHandle?.stopAnimation()}
        >
          <PlusIcon ref={(handle) => { branchOffIconHandle = handle; }} size={12} />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className={rowXClass(isRowSelected)}
          title={t('workspace.action.sync', { branch: ws.baseBranch })}
          onClick={(e) => {
            e.stopPropagation();
            props.onSyncWorkspace(ws.id);
          }}
          onMouseEnter={() => syncIconHandle?.startAnimation()}
          onMouseLeave={() => syncIconHandle?.stopAnimation()}
        >
          <RefreshCwIcon ref={(handle) => { syncIconHandle = handle; }} size={12} />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className={rowXClass(isRowSelected)}
          title={t('workspace.action.runSetup')}
          onClick={(e) => {
            e.stopPropagation();
            props.onRunSetup(ws.id);
          }}
        >
          <Wrench size={12} />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className={rowXClass(isRowSelected)}
          title={t('workspace.action.remove')}
          onClick={(e) => {
            e.stopPropagation();
            setConfirmRemoveWorkspace(ws);
          }}
          onMouseEnter={() => removeIconHandle?.startAnimation()}
          onMouseLeave={() => removeIconHandle?.stopAnimation()}
        >
          <XIcon ref={(handle) => { removeIconHandle = handle; }} size={12} />
        </Button>
      </div>
      {expandedConflicts === ws.id ? (
        <div className="mt-0.5 mb-1 flex flex-col gap-1 rounded-sm border border-border bg-card p-2">
          <p className="m-0 text-xs text-foreground">
            {t('workspace.sync.conflict', { count: ws.conflicts.length })}
          </p>
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
            {ws.conflicts.map((f) => (
              <li key={f} className="truncate font-mono text-[11px] text-muted-foreground">
                {f}
              </li>
            ))}
          </ul>
          <p className={hintClass}>{t('workspace.sync.conflict.hint')}</p>
        </div>
      ) : null}
      <Collapsible open={!nodeCollapsed}>
        <CollapsibleContent>
          <SidebarMenuSub className="mt-0.5 ml-3 border-transparent px-0">
            {workspaceSessions.map((session) => (
              <SessionRow key={session.id} session={session} {...tree} />
            ))}
            <SidebarMenuSubItem className="px-2">
              {pickerOpen ? (
                <div className="flex flex-wrap items-center gap-1">
                  {availableAdapters.map((a) => (
                    <Button
                      key={a.id}
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        triggerCreateSession(ws.worktreePath, a.id);
                        setNewSessionPickerFor(null);
                      }}
                    >
                      {a.label}
                    </Button>
                  ))}
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className={rowXAlwaysVisibleClass}
                    title={t('workspace.form.cancel')}
                    onClick={() => setNewSessionPickerFor(null)}
                    onMouseEnter={() => cancelPickerIconHandle?.startAnimation()}
                    onMouseLeave={() => cancelPickerIconHandle?.stopAnimation()}
                  >
                    <XIcon ref={(handle) => { cancelPickerIconHandle = handle; }} size={12} />
                  </Button>
                </div>
              ) : (
                <button
                  type="button"
                  data-tour="sidebar.adapter-picker"
                  className="cursor-pointer border-0 bg-transparent py-[3px] text-xs text-dim hover:text-foreground"
                  onClick={() => {
                    if (availableAdapters.length === 1) {
                      triggerCreateSession(ws.worktreePath, availableAdapters[0].id);
                    } else if (availableAdapters.length > 1) {
                      setNewSessionPickerFor(ws.id);
                    }
                  }}
                >
                  + {t('workspace.session.add')}
                </button>
              )}
            </SidebarMenuSubItem>
          </SidebarMenuSub>
          {children.length > 0 ? (
            <SidebarMenuSub className="mt-0.5 ml-3 border-dashed">
              {children.map((child) => (
                <WorkspaceNode key={child.id} ws={child} depth={depth + 1} {...tree} />
              ))}
            </SidebarMenuSub>
          ) : null}
        </CollapsibleContent>
      </Collapsible>
    </SidebarMenuItem>
  );
}
