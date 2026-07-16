import type { ContextIndicatorSettings, SessionInfo } from '@moide/protocol';
import type { PaneNode } from '../../lib/pane-tree';
import type { DaemonClient } from '../../lib/daemon';

export type DropZone = 'center' | 'left' | 'right' | 'top' | 'bottom';

export interface PaneViewProps {
  node: PaneNode;
  sessions: SessionInfo[];
  client: DaemonClient;
  focusedPaneId: string;
  multiplePanes: boolean;
  contextIndicator: ContextIndicatorSettings;
  onFocus(paneId: string): void;
  onSplit(paneId: string, orientation: 'horizontal' | 'vertical'): void;
  onClose(paneId: string): void;
  onSizesChange(splitId: string, sizes: [number, number]): void;
  onDropSession(paneId: string, sessionId: string, zone: DropZone): void;
  onDropFiles(sessionId: string, files: File[]): void;
  onCreateSession(cwd: string, adapterId: string, name?: string): void;
  onRemoveSession(sessionId: string): void;
}
