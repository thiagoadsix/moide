import { useRef, useState } from 'react';
import { SessionUsageBar } from '../SessionUsageBar';
import { SESSION_DRAG_MIME_TYPE, type PaneNode } from '../../lib/pane-tree';
import { intentionallyKilledSessions } from '../../lib/killed-sessions';
import { TerminalView } from '../Terminal';
import { Lamp } from '../glyphs';
import { SplitHorizontalIcon } from '../ui/icons/split-horizontal';
import { SplitVerticalIcon } from '../ui/icons/split-vertical';
import { XIcon, type XIconHandle } from '../ui/icons/x';
import { Button } from '../ui/button';
import { useI18n } from '../../i18n/I18nProvider';
import { cn, stripStatusGlyph } from '../../lib/utils';
import { SessionEndedPane } from './SessionEndedPane';
import type { DropZone, PaneViewProps } from './types';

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

export function LeafPaneView({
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
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          setIsFileDrag(true);
          setDropZone('center');
        }
      }}
      onDragLeave={(e) => {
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
      {contextIndicator.enabled && session && session.status === 'running' && session.usage ? (
        <SessionUsageBar usage={session.usage} fields={contextIndicator.fields} />
      ) : null}
    </div>
  );
}
