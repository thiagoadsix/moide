import type { AdapterInfo, SessionInfo } from '@moide/protocol';
import { SESSION_DRAG_MIME_TYPE } from '../../../lib/pane-tree';
import { sessionCtxPercent } from '../../../lib/usage';
import { UsageRing } from '../../glyphs';
import { useI18n } from '../../../i18n/I18nProvider';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { SidebarMenuSubItem } from '../../ui/sidebar';
import { PencilIcon } from '../../ui/icons/pencil';
import { XIcon, type XIconHandle } from '../../ui/icons/x';
import { CopyIcon, type CopyIconHandle } from '../../ui/icons/copy';
import { cn } from '../../../lib/utils';
import { railClass, rowXClass, sessionTitleClass } from '../styles';
import type { WorkspaceTreeProps } from '../types';

/** `focus-visible:ring-0` cancels `Input`'s own focus ring — this field is
 * already always mid-edit when mounted (border-dim, unconditional), so an
 * added ring on top would be redundant chrome rather than useful signal. */
const renameInputClass =
  'h-auto min-w-0 flex-1 rounded-sm border border-dim bg-card px-1.5 py-0.5 text-[13px] font-medium text-foreground outline-none focus-visible:ring-0 dark:bg-card';

/** The right-edge adapter tag — quiet mono, a touch dimmer when exited. */
const adapterTagClass = (running: boolean) =>
  cn('flex-none font-mono text-[10px] tracking-[0.03em]', running ? 'text-dim' : 'text-dim/70');

/** Short lowercase tag for a session row's right edge (e.g. "claude",
 * "shell") — the first word of the adapter's label, so a brand-new adapter
 * needs no mapping here. Falls back to the raw id when it's not in the list.
 * The row's own status lives in the left-edge rail; this only names its kind. */
function adapterTag(adapters: AdapterInfo[], adapterId: string): string {
  const label = adapters.find((a) => a.id === adapterId)?.label ?? adapterId;
  return label.split(/\s+/)[0].toLowerCase();
}

interface SessionRowProps extends WorkspaceTreeProps {
  session: SessionInfo;
}

/** One session row in a workspace's subtree. Split panes can put more than
 * one session on screen at once — every session sharing screen space right
 * now gets the dashed frame (both sides of the split, not just the unfocused
 * one), and whichever one is actually the focused pane — where user
 * input/interaction lands — additionally gets the persistent accent fill on
 * top of its dashed frame, instead of replacing it. Outside a split there's
 * only ever one on-screen session, so it just gets the plain solid-selected
 * look as before. Deliberately a dashed neutral border rather than a color
 * accent, to stay inside the app's grayscale-only rule (color is reserved
 * for destructive actions). Icon handles are plain closure vars, not
 * `useRef` — inherited from this row's loop-era code (useRef conversion is
 * a flagged follow-up). */
export function SessionRow(props: SessionRowProps) {
  const {
    session,
    selectedId,
    visibleSessionIds,
    settings,
    renamingSessionId,
    renameValue,
    setRenameValue,
    renameInputRef,
    copiedAttachId,
    draggingSessionId,
    setDraggingSessionId,
    startRename,
    submitRename,
    onRenameInputKeyDown,
    copyAttachCommand,
  } = props;
  const { t } = useI18n();
  let removeSessionIconHandle: XIconHandle | null = null;
  let copyAttachIconHandle: CopyIconHandle | null = null;
  const sessionSelected = selectedId === session.id;
  const sessionOnScreen = visibleSessionIds.has(session.id);
  const sessionInSplit = sessionOnScreen && visibleSessionIds.size > 1;
  const isRenaming = renamingSessionId === session.id;
  const canRename =
    (session.adapterId === 'claude-code' || session.adapterId === 'shell') &&
    session.status === 'running';
  return (
    <SidebarMenuSubItem>
      <div
        role="button"
        tabIndex={0}
        draggable={!isRenaming}
        className={cn(
          'group/row flex cursor-pointer items-center gap-[5px] rounded-sm border px-2 py-1 text-[12.5px]',
          railClass(session.status === 'running', session.activity),
          sessionInSplit
            ? 'border-dashed border-dim'
            : sessionSelected
              ? 'border-border'
              : 'border-transparent',
          sessionSelected ? 'bg-sidebar-accent' : 'hover:bg-sidebar-accent',
          draggingSessionId === session.id && 'opacity-40',
        )}
        onClick={() => !isRenaming && props.onSelect(session.id)}
        onKeyDown={(e) => {
          if (!isRenaming && (e.key === 'Enter' || e.key === ' ')) props.onSelect(session.id);
        }}
        onDragStart={(e) => {
          e.dataTransfer.setData(SESSION_DRAG_MIME_TYPE, session.id);
          e.dataTransfer.effectAllowed = 'move';
          setDraggingSessionId(session.id);
        }}
        onDragEnd={() => setDraggingSessionId(null)}
      >
        {isRenaming ? (
          <Input
            ref={renameInputRef}
            className={renameInputClass}
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => onRenameInputKeyDown(e, session)}
            onBlur={() => submitRename(session)}
          />
        ) : (
          <span className={sessionTitleClass}>{session.title}</span>
        )}
        {!isRenaming && settings.contextIndicator.enabled && sessionCtxPercent(session) !== undefined ? (
          <span
            className="flex-none"
            title={t('sidebar.usage.rowTooltip', { pct: String(sessionCtxPercent(session)) })}
          >
            <UsageRing pct={sessionCtxPercent(session)!} size={13} />
          </span>
        ) : null}
        {!isRenaming ? (
          <span
            className={adapterTagClass(session.status === 'running')}
            title={session.adapterId}
          >
            {adapterTag(props.adapters, session.adapterId)}
          </span>
        ) : null}
        {!isRenaming && session.attachCommand ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className={rowXClass(sessionSelected)}
            title={
              copiedAttachId === session.id
                ? t('session.action.copyAttach.copied')
                : t('session.action.copyAttach')
            }
            onClick={(e) => {
              e.stopPropagation();
              copyAttachCommand(session);
            }}
            onMouseEnter={() => copyAttachIconHandle?.startAnimation()}
            onMouseLeave={() => copyAttachIconHandle?.stopAnimation()}
          >
            <CopyIcon ref={(handle) => { copyAttachIconHandle = handle; }} size={12} />
          </Button>
        ) : null}
        {!isRenaming && canRename ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className={rowXClass(sessionSelected)}
            title={t('session.action.rename')}
            onClick={(e) => {
              e.stopPropagation();
              startRename(session);
            }}
          >
            <PencilIcon size={12} />
          </Button>
        ) : null}
        {!isRenaming ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className={rowXClass(sessionSelected)}
            title={
              session.status === 'running'
                ? t('session.action.kill')
                : t('session.action.remove')
            }
            onClick={(e) => {
              e.stopPropagation();
              if (session.status === 'running') props.onKillSession(session.id);
              else props.onRemoveSession(session.id);
            }}
            onMouseEnter={() => removeSessionIconHandle?.startAnimation()}
            onMouseLeave={() => removeSessionIconHandle?.stopAnimation()}
          >
            <XIcon ref={(handle) => { removeSessionIconHandle = handle; }} size={12} />
          </Button>
        ) : null}
      </div>
    </SidebarMenuSubItem>
  );
}
