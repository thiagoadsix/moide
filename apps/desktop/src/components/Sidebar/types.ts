import type { Dispatch, KeyboardEvent, RefObject, SetStateAction } from 'react';
import type { AdapterInfo, AppSettings, SessionInfo, WorkspaceInfo } from '@moide/protocol';

export interface CreateWorkspaceOpts {
  repoPath: string;
  branch: string;
  baseBranch: string;
  parentWorkspaceId?: string;
  adapterId: string;
  name?: string;
  /** Trust this repo's committed `.moide/setup*` scripts (create dialog's
   * "trust & run" checkbox) so they run alongside the typed-path scripts. */
  trustRepoSetup?: boolean;
}

export interface CreateWorkspaceResult {
  ok: boolean;
  code?: string;
  message?: string;
}

/** A create action waiting on the naming dialog — nothing is actually
 * created until it's confirmed. */
export type PendingCreate =
  | { kind: 'workspace'; opts: Omit<CreateWorkspaceOpts, 'name'> }
  | { kind: 'session'; cwd: string; adapterId: string };

/** State + handlers threaded unchanged through the workspace tree.
 * Collections are rebuilt every Sidebar render — memoizing tree
 * components against this bundle would be a no-op. */
export interface WorkspaceTreeProps {
  sessions: SessionInfo[];
  adapters: AdapterInfo[];
  settings: AppSettings;
  selectedId: string | null;
  visibleSessionIds: Set<string>;
  childrenByParent: Map<string, WorkspaceInfo[]>;
  collapsedWorkspaces: Set<string>;
  setCollapsedWorkspaces: Dispatch<SetStateAction<Set<string>>>;
  expandedConflicts: string | null;
  setExpandedConflicts: Dispatch<SetStateAction<string | null>>;
  newSessionPickerFor: string | null;
  setNewSessionPickerFor: Dispatch<SetStateAction<string | null>>;
  setConfirmRemoveWorkspace: (ws: WorkspaceInfo | null) => void;
  renamingSessionId: string | null;
  renameValue: string;
  setRenameValue: (value: string) => void;
  renameInputRef: RefObject<HTMLInputElement | null>;
  copiedAttachId: string | null;
  draggingSessionId: string | null;
  setDraggingSessionId: (id: string | null) => void;
  branchOffWorkspace: (ws: WorkspaceInfo) => void;
  triggerCreateSession: (cwd: string, adapterId: string) => void;
  startRename: (session: SessionInfo) => void;
  submitRename: (session: SessionInfo) => void;
  onRenameInputKeyDown: (e: KeyboardEvent<HTMLInputElement>, session: SessionInfo) => void;
  copyAttachCommand: (session: SessionInfo) => void;
  onSelect: (sessionId: string) => void;
  onSyncWorkspace: (workspaceId: string) => void;
  onRunSetup: (workspaceId: string) => void;
  onKillSession: (sessionId: string) => void;
  onRemoveSession: (sessionId: string) => void;
}
