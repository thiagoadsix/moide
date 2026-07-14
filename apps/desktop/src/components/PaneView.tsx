import { useRef, useState } from 'react';
import type { ContextIndicatorSettings, SessionInfo } from '@moide/protocol';
import { SessionUsageBar } from './SessionUsageBar';
import { SESSION_DRAG_MIME_TYPE, collectVisibleSessionIds, type PaneNode } from '../lib/pane-tree';
import type { DaemonClient } from '../lib/daemon';
import { intentionallyKilledSessions } from '../lib/killed-sessions';
import { TerminalView } from './Terminal';
import { Lamp } from './Lamp';
import { Plus, RotateCcw, SquareTerminal } from 'lucide-react';
import { SplitHorizontalIcon } from './ui/icons/split-horizontal';
import { SplitVerticalIcon } from './ui/icons/split-vertical';
import { XIcon, type XIconHandle } from './ui/icons/x';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from './ui/resizable';
import { Button } from './ui/button';
import { useI18n } from '../i18n/I18nProvider';
import { useContextualTour } from '../tours/useContextualTour';
import { cn, stripStatusGlyph } from '../lib/utils';

/** Where a dragged sidebar session lands relative to a pane — `center`
 * replaces that pane's session in place, an edge splits the pane in the
 * matching direction with the dropped session in the new half. */
export type DropZone = 'center' | 'left' | 'right' | 'top' | 'bottom';

/** Fraction of the pane's width/height, from each edge, that counts as an
 * edge zone rather than the center. */
const EDGE_ZONE_FRACTION = 0.25;

function computeDropZone(e: React.DragEvent, rect: DOMRect): DropZone {
  const x = (e.clientX - rect.left) / rect.width;
  const y = (e.clientY - rect.top) / rect.height;
  if (x < EDGE_ZONE_FRACTION) return 'left';
  if (x > 1 - EDGE_ZONE_FRACTION) return 'right';
  if (y < EDGE_ZONE_FRACTION) return 'top';
  if (y > 1 - EDGE_ZONE_FRACTION) return 'bottom';
  return 'center';
}

interface PaneViewProps {
  node: PaneNode;
  sessions: SessionInfo[];
  client: DaemonClient;
  focusedPaneId: string;
  multiplePanes: boolean;
  /** Context-usage badge config (enabled + which fields). The badge only
   * renders when `enabled` and the focused session actually reported `usage`. */
  contextIndicator: ContextIndicatorSettings;
  onFocus(paneId: string): void;
  onSplit(paneId: string, orientation: 'horizontal' | 'vertical'): void;
  onClose(paneId: string): void;
  onSizesChange(splitId: string, sizes: [number, number]): void;
  onDropSession(paneId: string, sessionId: string, zone: DropZone): void;
  /** OS files (images, etc.) dropped onto a pane with a live session — see
   * `LeafPaneView`'s `onDrop` for why this can't just be another branch of
   * `onDropSession`. */
  onDropFiles(sessionId: string, files: File[]): void;
  /** Starts a fresh session (reusing an ended one's cwd + adapter, and its
   * name so the recreated session keeps the same identity instead of
   * defaulting to the agent's own title like "Claude Code") from the pane's
   * "Session ended" state — lands in this pane via the focused-pane
   * assignment on `session.created` (see `App.tsx`). */
  onCreateSession(cwd: string, adapterId: string, name?: string): void;
  /** Removes an ended session from the list — clears the pane's dead state. */
  onRemoveSession(sessionId: string): void;
}

/** Recursive renderer for the split-pane tree — a `split` node becomes a
 * shadcn `ResizablePanelGroup`/`ResizablePanel` pair (each child rendered
 * recursively), a `leaf` node becomes the same header+terminal (or empty
 * state) markup the single-pane view used before panes existed. Panes carry
 * no rounded/bordered card styling of their own — that's still the job of
 * the single outer `<main>` card in `App.tsx`; adjacent panes are separated
 * only by the resizable handle's own thin divider, matching a standard
 * split-view look instead of nesting cards within cards. */
export function PaneView(props: PaneViewProps) {
  const { node, multiplePanes } = props;

  // Offer the panes tour once a pane with the split/close controls is actually
  // on screen — a leaf showing a session (so `pane.split` renders) or more
  // than one pane (so `pane.close` renders). Without a visible target the
  // engine would self-complete the tour immediately.
  useContextualTour('panes', multiplePanes || collectVisibleSessionIds(node).size > 0);

  if (node.type === 'leaf') {
    return <LeafPaneView {...props} node={node} />;
  }

  return (
    <ResizablePanelGroup
      orientation={node.orientation}
      className="min-h-0 min-w-0 flex-1"
      onLayoutChanged={(layout) => {
        const sizes: [number, number] = [
          layout[node.children[0].id] ?? node.sizes[0],
          layout[node.children[1].id] ?? node.sizes[1],
        ];
        props.onSizesChange(node.id, sizes);
      }}
    >
      <ResizablePanel id={node.children[0].id} defaultSize={`${node.sizes[0]}%`} className="flex min-h-0 min-w-0">
        <PaneView {...props} node={node.children[0]} />
      </ResizablePanel>
      <ResizableHandle withHandle />
      <ResizablePanel id={node.children[1].id} defaultSize={`${node.sizes[1]}%`} className="flex min-h-0 min-w-0">
        <PaneView {...props} node={node.children[1]} />
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

function LeafPaneView({
  node,
  sessions,
  client,
  focusedPaneId,
  multiplePanes,
  contextIndicator,
  onFocus,
  onSplit,
  onClose,
  onDropSession,
  onDropFiles,
  onCreateSession,
  onRemoveSession,
}: PaneViewProps & { node: Extract<PaneNode, { type: 'leaf' }> }) {
  const { t } = useI18n();
  const session = node.sessionId ? (sessions.find((s) => s.id === node.sessionId) ?? null) : null;
  const isFocused = focusedPaneId === node.id;
  const [dropZone, setDropZone] = useState<DropZone | null>(null);
  const closeIconRef = useRef<XIconHandle>(null);
  /** Distinguishes an OS file drag from the sidebar's own session-reorder
   * drag — both can land on `dropZone === 'center'`, but only one of them
   * gets the "drop to insert path" hint below. */
  const [isFileDrag, setIsFileDrag] = useState(false);

  const paneControls = (
    <>
      <Button
        type="button"
        data-tour="pane.split"
        variant="ghost"
        size="icon-xs"
        className="rounded-sm text-muted-foreground hover:bg-card hover:text-foreground dark:hover:bg-card"
        title={t('pane.split.right')}
        onClick={(e) => {
          e.stopPropagation();
          onSplit(node.id, 'horizontal');
        }}
      >
        <SplitHorizontalIcon size={14} />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="rounded-sm text-muted-foreground hover:bg-card hover:text-foreground dark:hover:bg-card"
        title={t('pane.split.down')}
        onClick={(e) => {
          e.stopPropagation();
          onSplit(node.id, 'vertical');
        }}
      >
        <SplitVerticalIcon size={14} />
      </Button>
      {multiplePanes ? (
        <Button
          type="button"
          data-tour="pane.close"
          variant="ghost"
          size="icon-xs"
          className="rounded-sm text-muted-foreground hover:bg-card hover:text-foreground dark:hover:bg-card"
          title={t('pane.close')}
          onClick={(e) => {
            e.stopPropagation();
            onClose(node.id);
          }}
          onMouseEnter={() => closeIconRef.current?.startAnimation()}
          onMouseLeave={() => closeIconRef.current?.stopAnimation()}
        >
          <XIcon ref={closeIconRef} size={14} />
        </Button>
      ) : null}
    </>
  );

  return (
    <div
      data-tour="pane.area"
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      onMouseDownCapture={() => onFocus(node.id)}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(SESSION_DRAG_MIME_TYPE)) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          setIsFileDrag(false);
          setDropZone(computeDropZone(e, e.currentTarget.getBoundingClientRect()));
        } else if (e.dataTransfer.types.includes('Files')) {
          // Not just cosmetic — without this, the browser never fires `drop`
          // on this element at all for an OS file drag (a `dragover` whose
          // default isn't prevented tells the browser "not a valid drop
          // target"), and instead navigates the whole window to the dropped
          // file, wiping out the app. `onDrop` below is unreachable for file
          // drags without this.
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          setIsFileDrag(true);
          setDropZone('center');
        }
      }}
      onDragLeave={(e) => {
        // Fires when moving between this pane's own child elements too —
        // only actually leaving clears the zone.
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDropZone(null);
        setIsFileDrag(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDropZone(null);
        setIsFileDrag(false);
        const sessionId = e.dataTransfer.getData(SESSION_DRAG_MIME_TYPE);
        if (sessionId) {
          onDropSession(node.id, sessionId, computeDropZone(e, e.currentTarget.getBoundingClientRect()));
          return;
        }
        if (node.sessionId && e.dataTransfer.files.length > 0) {
          onDropFiles(node.sessionId, Array.from(e.dataTransfer.files));
        }
      }}
    >
      {dropZone ? (
        <div
          className={cn(
            'pointer-events-none absolute z-10 flex items-center justify-center border-2 border-dashed border-dim bg-foreground/10 transition-[inset] duration-75 ease',
            dropZone === 'center' && 'inset-0',
            dropZone === 'left' && 'inset-y-0 left-0 w-1/2',
            dropZone === 'right' && 'inset-y-0 right-0 w-1/2',
            dropZone === 'top' && 'inset-x-0 top-0 h-1/2',
            dropZone === 'bottom' && 'inset-x-0 bottom-0 h-1/2',
          )}
        >
          {isFileDrag ? (
            <span className="rounded-sm bg-background/90 px-2 py-1 text-xs font-medium text-foreground">
              {t('pane.dropFile.hint')}
            </span>
          ) : null}
        </div>
      ) : null}
      <header
        className={cn(
          'flex flex-none items-center gap-2 border-b border-border px-3 py-2 transition-colors duration-[120ms] ease',
          multiplePanes && isFocused ? 'bg-card' : 'bg-transparent',
        )}
      >
        {session ? (
          <>
            <Lamp status={session.status === 'running' ? 'running' : 'exited'} />
            <strong className="min-w-0 flex-1 truncate font-mono text-[12.5px] font-semibold">
              {session.title}
            </strong>
            <span className="flex-none font-mono text-[10.5px] text-muted-foreground">
              {t(session.status === 'running' ? 'session.status.running' : 'session.status.exited')}
            </span>
            {session.status === 'running' ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="flex-none rounded-sm border-border bg-muted text-[11px] text-foreground hover:border-dim hover:bg-card dark:border-border dark:bg-muted dark:hover:border-dim dark:hover:bg-card"
                onClick={() => {
                  intentionallyKilledSessions.add(session.id);
                  client.send({ type: 'session.kill', sessionId: session.id });
                }}
              >
                {t('session.action.kill')}
              </Button>
            ) : null}
          </>
        ) : (
          <span className="min-w-0 flex-1 truncate text-[11.5px] text-dim">{t('panel.empty.title')}</span>
        )}
        {paneControls}
      </header>
      {session ? (
        session.status === 'exited' ? (
          <SessionEndedPane
            onNewSession={() => {
              // Recreate in place: spawn a replacement carrying the same cwd,
              // adapter and name, then drop the dead one — so the pane and the
              // session list show one live session with the original identity,
              // not the ended session lingering next to a generically-named
              // ("Claude Code") new one.
              onFocus(node.id);
              onCreateSession(session.cwd, session.adapterId, stripStatusGlyph(session.title));
              onRemoveSession(session.id);
            }}
            onRemove={() => onRemoveSession(session.id)}
          />
        ) : (
          <TerminalView client={client} session={session} />
        )
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-1 bg-muted p-6 text-center text-muted-foreground">
          <p className="m-0 max-w-[260px] text-[12px] leading-normal">{t('pane.empty.hint')}</p>
        </div>
      )}
      {/* Lean, always-visible usage bar pinned under the terminal; click opens a
       * detailed popover. Only for a live session that has reported usage, when
       * the feature is enabled. */}
      {contextIndicator.enabled && session && session.status === 'running' && session.usage ? (
        <SessionUsageBar usage={session.usage} fields={contextIndicator.fields} />
      ) : null}
    </div>
  );
}

/** Friendly stand-in for the frozen terminal once a session's process has
 * stopped — a clear icon + message + the two next steps (start a fresh
 * session here, or drop the dead one), instead of a black pane with a lone
 * "[session ended]" line. Deliberately neutral about *why* it ended: the raw
 * exit code can't tell a kill from a crash (a SIGHUP'd Claude Code and a real
 * failure both surface as 129), so claiming "exited unexpectedly" would
 * mislabel every intentional kill. */
function SessionEndedPane({
  onNewSession,
  onRemove,
}: {
  onNewSession: () => void;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 bg-muted p-6 text-center [animation:banner-in_200ms_ease] motion-reduce:[animation:none]">
      <span className="flex size-14 flex-none items-center justify-center rounded-full border border-border bg-card text-muted-foreground">
        <SquareTerminal size={22} strokeWidth={1.5} />
      </span>
      <div className="flex max-w-[300px] flex-col gap-1.5">
        <p className="m-0 text-[13px] font-semibold text-foreground">{t('pane.ended.title')}</p>
        <p className="m-0 text-[12px] leading-normal text-muted-foreground">{t('pane.ended.hint')}</p>
      </div>
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" onClick={onNewSession}>
          <RotateCcw size={14} />
          {t('pane.ended.newSession')}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onRemove}>
          <Plus size={14} className="rotate-45" />
          {t('session.action.remove')}
        </Button>
      </div>
    </div>
  );
}

