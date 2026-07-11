import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import {
  APP_DIR_NAME,
  type AdapterInfo,
  type ProjectInfo,
  type SessionInfo,
  type WorkspaceInfo,
} from '@moide/protocol';
import { isTauriEnv, type ConnState } from '../lib/daemon';
import { SESSION_DRAG_MIME_TYPE } from '../lib/pane-tree';
import { useI18n } from '../i18n/I18nProvider';
import { LOCALES } from '../i18n/translations';
import { useLocaleFade } from '../i18n/useLocaleFade';
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from './ui/combobox';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './ui/alert-dialog';
import { Checkbox } from './ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './ui/collapsible';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
import { Button } from './ui/button';
import { Label } from './ui/label';
import {
  Sidebar as SidebarRoot,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubItem,
  SidebarRail,
  SidebarSeparator,
} from './ui/sidebar';
import { FolderIcon, PencilIcon } from './icons';
import { ChevronLeftIcon } from './ui/chevron-left';
import { GitBranchIcon, type GitBranchIconHandle } from './ui/git-branch';
import { EarthIcon } from './ui/earth';
import { PlusIcon, type PlusIconHandle } from './ui/plus';
import { FolderPlusIcon, type FolderPlusIconHandle } from './ui/folder-plus';
import { FolderOpenIcon, type FolderOpenIconHandle } from './ui/folder-open';
import { RefreshCwIcon, type RefreshCwIconHandle } from './ui/refresh-cw';
import { XIcon, type XIconHandle } from './ui/x';
import { Lamp } from './Lamp';
import { generateRandomName } from '../lib/random-name';
import { cn } from '../lib/utils';

const LAST_REPO_STORAGE_KEY = `${APP_DIR_NAME}.lastRepoPath`;
/** "Don't ask again" from the naming dialog — once set, every new session
 * silently gets a random name instead of prompting. */
const AUTO_NAME_STORAGE_KEY = `${APP_DIR_NAME}.autoNameSessions`;

const fieldClass = 'flex items-center gap-1.5';
const fieldInputClass =
  'w-full min-w-0 flex-1 rounded-sm border border-border bg-muted px-[9px] py-[7px] text-[12.5px] text-foreground placeholder:text-dim disabled:cursor-not-allowed disabled:opacity-[0.55]';
const fieldBrowseBtnClass =
  'flex size-[30px] flex-none cursor-pointer items-center justify-center rounded-sm border border-border bg-muted text-muted-foreground transition-colors duration-[120ms] ease hover:bg-card hover:text-foreground dark:hover:bg-card dark:bg-muted';
const navItemBase =
  'flex w-full cursor-pointer items-center gap-2 rounded-sm border border-transparent bg-transparent px-2 py-[7px] text-left text-[13px] font-medium text-foreground disabled:cursor-not-allowed disabled:opacity-40 enabled:hover:bg-sidebar-accent';
const navItemSelected = 'border-dim bg-sidebar-accent';
const navItemPrimary =
  'border-primary bg-primary text-primary-foreground enabled:hover:border-[#f4f4f5] enabled:hover:bg-[#f4f4f5] disabled:opacity-40';
const navItemLabelClass = 'min-w-0 flex-1 truncate';
const rowXBase =
  'cursor-pointer rounded-[4px] border-0 bg-transparent px-[5px] py-0.5 text-[15px] leading-none text-muted-foreground hover:bg-border hover:text-foreground dark:hover:bg-border';
/** Default: hidden until the row it lives in (`group/row`) is hovered, or
 * the row is already selected — `isSelected` is a plain prop, not a CSS
 * selector, since selection state is already tracked in React state. */
const rowXClass = (isSelected: boolean) =>
  cn(rowXBase, isSelected ? 'opacity-100' : 'opacity-0 group-hover/row:opacity-100');
/** Project-header actions are always visible — never hover-gated. */
const rowXAlwaysVisibleClass = cn(rowXBase, 'opacity-100');
const hintClass = 'mx-1 mt-1 text-[11.5px] leading-[1.45] text-muted-foreground';
/** The actual clickable content (branch/session name) — deliberately
 * heavier than the chrome around it (nav labels, badges, hints) so the
 * thing you'd actually click is what draws the eye first. */
const sessionTitleClass = 'min-w-0 flex-1 truncate text-[13px] font-medium text-foreground';
const renameInputClass =
  'min-w-0 flex-1 rounded-sm border border-dim bg-card px-1.5 py-0.5 text-[13px] font-medium text-foreground outline-none';
const workspaceBadgeClass =
  'flex-none rounded-[4px] bg-card px-1 py-px font-mono text-[10px] text-muted-foreground';
const i18nFadeClass = 'motion-reduce:[animation:none] [animation:i18n-fade-in_160ms_ease]';
const chevronClass = (collapsed: boolean) =>
  cn(
    'size-3.5 flex-none transition-[transform,color] duration-150 ease',
    collapsed ? '-rotate-180 text-dim' : '-rotate-90 text-foreground',
  );

/** Default new-branch suggestion — `feat/<random-name>`, same
 * adjective-noun generator as session naming, so a new workspace never
 * requires typing a branch name by hand (editable, with a shuffle button,
 * same as the session-naming dialog). */
function defaultBranchName(): string {
  return `feat/${generateRandomName()}`;
}

/** Daemon error codes with a translated, richly formatted rendering below —
 * every other code falls back to `lastError`'s raw English text as-is. */
const ERROR_TRANSLATION_KEYS: Record<string, string> = {
  branch_checked_out_here: 'workspace.error.branchCheckedOutHere',
  branch_checked_out_elsewhere: 'workspace.error.branchCheckedOutElsewhere',
  drop_file_too_large: 'pane.dropFile.tooLarge',
};

/** Splits a `{{placeholder}}` template into text/bold-value nodes instead of
 * flattening it into one plain string — `vars`' values (a branch name, a
 * path, ...) are the part worth calling out at a glance, so they're the part
 * that gets emphasized; the surrounding sentence stays regular weight. Takes
 * the *raw* template (call `t(key)` with no `vars`, per `I18nProvider`, to
 * get it un-interpolated) so this — not `t` — controls the interpolation. */
function renderRichMessage(template: string, vars: Record<string, string> | undefined): ReactNode {
  if (!vars) return template;
  const parts: React.ReactNode[] = [];
  const re = /\{\{(\w+)\}\}/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(template)) !== null) {
    if (match.index > lastIndex) parts.push(template.slice(lastIndex, match.index));
    const value = vars[match[1]] ?? match[0];
    parts.push(
      <strong key={match.index} className="font-semibold">
        {value}
      </strong>,
    );
    lastIndex = re.lastIndex;
  }
  parts.push(template.slice(lastIndex));
  return parts;
}

/** Strips control characters and trims — the rename field's value ends up
 * literally typed into a live PTY (see `App.tsx`'s `onRenameSession`), so a
 * stray `\n`/`\r` in it would inject extra keystrokes beyond the rename
 * itself. Applied here too (not just at the injection point) purely so the
 * empty-after-sanitizing case can cancel instead of submitting. */
function sanitizeRenameInput(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
}

export interface CreateWorkspaceOpts {
  repoPath: string;
  branch: string;
  baseBranch: string;
  parentWorkspaceId?: string;
  adapterId: string;
  name?: string;
}

export interface CreateWorkspaceResult {
  ok: boolean;
  code?: string;
  message?: string;
}

interface Props {
  adapters: AdapterInfo[];
  workspaces: WorkspaceInfo[];
  /** Pinned repos — the source of truth for which project groups exist and
   * their order, independent of whether they currently have a workspace. */
  projects: ProjectInfo[];
  sessions: SessionInfo[];
  selectedId: string | null;
  /** Every session currently showing in some pane (split panes can put more
   * than one on screen at once) — when this has more than one entry, every
   * session in it gets the dashed "on screen" frame, and whichever one is
   * also `selectedId` (the focused pane, receiving input) additionally gets
   * the persistent accent fill on top. */
  visibleSessionIds: Set<string>;
  connState: ConnState;
  daemonPort: number | null;
  isTauri: boolean;
  lastError: string | null;
  /** Error code alongside `lastError` — specifically checked for
   * `not_a_repo` to offer the inline "initialize it?" prompt, and for
   * `ERROR_TRANSLATION_KEYS` entries to render a translated, richly
   * formatted message instead of `lastError`'s raw English fallback. */
  lastErrorCode: string | null;
  /** Interpolation values for `lastErrorCode`'s translated copy — see
   * `ERROR_TRANSLATION_KEYS`. */
  lastErrorParams?: Record<string, string>;
  /** Local branches of the currently-typed repo path, for the base-branch
   * datalist — refreshed as the user edits/browses to a repo. */
  branches: string[];
  onSelect(sessionId: string): void;
  onCreateWorkspace(opts: CreateWorkspaceOpts): Promise<CreateWorkspaceResult>;
  /** Adds a session to an existing workspace — a workspace can have any
   * number of these running at once. */
  onCreateSession(cwd: string, adapterId: string, name?: string): void;
  onRemoveSession(sessionId: string): void;
  /** Claude Code and plain shell sessions only — see `App.tsx`'s
   * `renameSession` for how each adapter's rename is actually injected. */
  onRenameSession(sessionId: string, name: string): void;
  onSyncWorkspace(workspaceId: string): void;
  onRemoveWorkspace(workspaceId: string): void;
  onFetchBranches(repoPath: string): void;
  onInitRepo(repoPath: string): void;
  onAddProject(repoPath: string): void;
  onRemoveProject(projectId: string): void;
}

const CONN_LABEL_KEY: Record<ConnState, string> = {
  connected: 'daemon.status.connected',
  connecting: 'daemon.status.connecting',
  disconnected: 'daemon.status.disconnected',
};

export function Sidebar(props: Props) {
  const {
    adapters,
    workspaces,
    projects,
    sessions,
    selectedId,
    visibleSessionIds,
    connState,
    daemonPort,
    isTauri,
    lastError,
    lastErrorCode,
    lastErrorParams,
    branches,
  } = props;
  const { locale, setLocale, t } = useI18n();

  // Recomputed on every render (including a locale switch, since `t` is a
  // new function reference from `useI18n()` whenever `locale` changes) —
  // never cached in state, so the banner can't freeze in a stale language.
  const errorTranslationKey = lastErrorCode ? ERROR_TRANSLATION_KEYS[lastErrorCode] : undefined;
  const errorContent = errorTranslationKey
    ? renderRichMessage(t(errorTranslationKey), lastErrorParams)
    : lastError;

  const [formOpen, setFormOpen] = useState(false);
  const [repoPath, setRepoPath] = useState(() => localStorage.getItem(LAST_REPO_STORAGE_KEY) ?? '');
  const [branch, setBranch] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  const [adapterId, setAdapterId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [expandedConflicts, setExpandedConflicts] = useState<string | null>(null);
  /** Set by "New workspace from this branch" — while non-null, the form is
   * locked into creating a child of this workspace: base branch can't be
   * retargeted away from it. */
  const [branchOffParent, setBranchOffParent] = useState<WorkspaceInfo | null>(null);
  const [projectFormOpen, setProjectFormOpen] = useState(false);
  const [newProjectPath, setNewProjectPath] = useState('');
  /** Which project headers and which parent workspaces (by id) currently
   * have their subtree hidden — ephemeral, not persisted across reloads. */
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(new Set());
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<Set<string>>(new Set());
  /** Workspace id currently showing the inline adapter picker for "+ New
   * session" (only needed when there's more than one available adapter to
   * choose between — a single one creates immediately, no picker). */
  const [newSessionPickerFor, setNewSessionPickerFor] = useState<string | null>(null);
  /** Workspace pending removal confirmation — removing kills every session
   * running in it and deletes the worktree from disk, so the × button opens
   * this dialog instead of calling onRemoveWorkspace directly. */
  const [confirmRemoveWorkspace, setConfirmRemoveWorkspace] = useState<WorkspaceInfo | null>(null);
  /** Session id currently showing the inline rename `<input>` in place of
   * its title — Claude Code sessions only, see `Props.onRenameSession`. */
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const renameInputRef = useRef<HTMLInputElement>(null);
  /** Purely cosmetic (dims the row being dragged) — the drop itself is
   * handled by the target pane reading `dataTransfer`, not this state. */
  const [draggingSessionId, setDraggingSessionId] = useState<string | null>(null);
  /** A create action waiting on the naming dialog — nothing is actually
   * created until it's confirmed. `null` when the dialog is closed. */
  const [pendingCreate, setPendingCreate] = useState<
    | null
    | { kind: 'workspace'; opts: Omit<CreateWorkspaceOpts, 'name'> }
    | { kind: 'session'; cwd: string; adapterId: string }
  >(null);
  const [namingValue, setNamingValue] = useState('');
  const [autoNameChecked, setAutoNameChecked] = useState(false);
  const namingInputRef = useRef<HTMLInputElement>(null);
  const newWorkspacePlusRef = useRef<PlusIconHandle>(null);
  const addProjectFolderRef = useRef<FolderPlusIconHandle>(null);
  const branchShuffleRef = useRef<RefreshCwIconHandle>(null);
  const namingShuffleRef = useRef<RefreshCwIconHandle>(null);
  const browseRepoFolderRef = useRef<FolderOpenIconHandle>(null);
  const browseProjectFolderRef = useRef<FolderOpenIconHandle>(null);

  useEffect(() => {
    if (pendingCreate) namingInputRef.current?.select();
  }, [pendingCreate]);

  const isAutoNamingEnabled = () => localStorage.getItem(AUTO_NAME_STORAGE_KEY) === '1';

  const openNamingDialog = (pending: NonNullable<typeof pendingCreate>) => {
    setPendingCreate(pending);
    setNamingValue(generateRandomName());
    setAutoNameChecked(false);
  };

  /** Either creates a session directly (a "don't ask again" reflex — no
   * added latency versus today) or opens the naming dialog first. Shared by
   * both "+ New session" paths (single-adapter immediate create and the
   * multi-adapter picker). */
  const triggerCreateSession = (cwd: string, adapterId: string) => {
    if (isAutoNamingEnabled()) {
      props.onCreateSession(cwd, adapterId, generateRandomName());
    } else {
      openNamingDialog({ kind: 'session', cwd, adapterId });
    }
  };

  const confirmNaming = () => {
    if (!pendingCreate) return;
    const name = namingValue.trim().slice(0, 60) || generateRandomName();
    if (autoNameChecked) localStorage.setItem(AUTO_NAME_STORAGE_KEY, '1');
    if (pendingCreate.kind === 'workspace') {
      finishCreateWorkspace(pendingCreate.opts, name);
    } else {
      props.onCreateSession(pendingCreate.cwd, pendingCreate.adapterId, name);
    }
    setPendingCreate(null);
  };

  useEffect(() => {
    if (renamingSessionId) renameInputRef.current?.focus();
  }, [renamingSessionId]);

  const toggleSetMember = (set: Set<string>, id: string): Set<string> => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  };

  const branchInUse =
    branch.trim() !== '' &&
    workspaces.some((w) => w.repoPath === repoPath.trim() && w.branch === branch.trim());
  /** Typing a name with no existing match is the *expected* path here (this
   * is a new-branch field, not a picker restricted to what already exists)
   * — `branchInUse`/`baseBranch` are the fields where an unmatched name is
   * actually wrong. Appending it as a synthetic item makes the combobox's
   * own "no results" state never fire for it; it shows up as a normal,
   * selectable row instead (see `ComboboxList`'s render below), just
   * visually marked as new rather than looking like a dead end. */
  const trimmedBranch = branch.trim();
  const branchIsNew = trimmedBranch !== '' && !branches.includes(trimmedBranch);
  const branchComboboxItems = branchIsNew ? [...branches, trimmedBranch] : branches;

  const notTauriHintRef = useLocaleFade<HTMLParagraphElement>();
  const languageLabelRef = useLocaleFade<HTMLSpanElement>();
  const statusLabelRef = useLocaleFade<HTMLSpanElement>();
  const statusPortRef = useLocaleFade<HTMLSpanElement>();

  // Debounced base-branch lookup as the user types/browses to a repo path.
  useEffect(() => {
    if (!formOpen || !repoPath.trim()) return;
    const timer = setTimeout(() => props.onFetchBranches(repoPath.trim()), 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formOpen, repoPath]);

  const browseRepoPath = async () => {
    const picked = await open({ directory: true, multiple: false });
    if (typeof picked === 'string') setRepoPath(picked);
  };

  /** Opens the create-workspace form pre-filled to branch off an existing
   * workspace: same repo, base branch = that workspace's own branch — a
   * "child worktree" one click away instead of retyping the repo path and
   * manually picking a base branch. */
  const branchOffWorkspace = (ws: WorkspaceInfo) => {
    setRepoPath(ws.repoPath);
    setBaseBranch(ws.branch);
    setBranch(defaultBranchName());
    setBranchOffParent(ws);
    setFormOpen(true);
  };

  /** Opens the create-workspace form pre-filled with a project's repo path
   * — the "+" on a project header, no base-branch lock. */
  const openFormForProject = (path: string) => {
    setRepoPath(path);
    setBranch(defaultBranchName());
    setBaseBranch('');
    setBranchOffParent(null);
    setFormOpen(true);
  };

  const finishCreateWorkspace = async (opts: Omit<CreateWorkspaceOpts, 'name'>, name: string) => {
    setSubmitting(true);
    const result = await props.onCreateWorkspace({ ...opts, name });
    setSubmitting(false);
    // Only clear/close on success — on failure (e.g. not_a_repo, or the
    // daemon rejecting the path for some other reason) the form stays open
    // with the entered values so the error is visible and fixable, instead
    // of silently closing and looking like nothing happened.
    if (result.ok) {
      localStorage.setItem(LAST_REPO_STORAGE_KEY, opts.repoPath);
      setBranch('');
      setBaseBranch('');
      setBranchOffParent(null);
      setFormOpen(false);
    }
  };

  const submitCreate = (e: FormEvent) => {
    e.preventDefault();
    const trimmedRepoPath = repoPath.trim();
    if (!trimmedRepoPath || !branch.trim() || !adapterId || branchInUse) {
      return;
    }
    const opts: Omit<CreateWorkspaceOpts, 'name'> = {
      repoPath: trimmedRepoPath,
      branch: branch.trim(),
      baseBranch: baseBranch.trim(),
      parentWorkspaceId: branchOffParent?.id,
      adapterId,
    };
    if (isAutoNamingEnabled()) {
      finishCreateWorkspace(opts, generateRandomName());
    } else {
      openNamingDialog({ kind: 'workspace', opts });
    }
  };

  const submitAddProject = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newProjectPath.trim();
    if (!trimmed) return;
    props.onAddProject(trimmed);
    setNewProjectPath('');
    setProjectFormOpen(false);
  };

  const browseNewProjectPath = async () => {
    const picked = await open({ directory: true, multiple: false });
    if (typeof picked === 'string') setNewProjectPath(picked);
  };

  const startRename = (session: SessionInfo) => {
    setRenamingSessionId(session.id);
    setRenameValue(session.title);
  };

  const cancelRename = () => {
    setRenamingSessionId(null);
    setRenameValue('');
  };

  const submitRename = (session: SessionInfo) => {
    const sanitized = sanitizeRenameInput(renameValue);
    cancelRename();
    if (!sanitized || sanitized === session.title) return;
    props.onRenameSession(session.id, sanitized);
  };

  const onRenameInputKeyDown = (e: KeyboardEvent<HTMLInputElement>, session: SessionInfo) => {
    if (e.key === 'Enter') submitRename(session);
    else if (e.key === 'Escape') cancelRename();
  };

  // Group workspaces into a parent/child tree (via parentWorkspaceId) so the
  // sidebar can render children nested under the workspace they were
  // branched off, instead of a flat list where that relationship is
  // invisible. A parent that's since been removed just falls back to
  // rendering its former children as roots.
  const childrenByParent = new Map<string, WorkspaceInfo[]>();
  for (const w of workspaces) {
    if (w.parentWorkspaceId && workspaces.some((p) => p.id === w.parentWorkspaceId)) {
      const list = childrenByParent.get(w.parentWorkspaceId) ?? [];
      list.push(w);
      childrenByParent.set(w.parentWorkspaceId, list);
    }
  }
  const rootWorkspaces = workspaces.filter(
    (w) => !w.parentWorkspaceId || !workspaces.some((p) => p.id === w.parentWorkspaceId),
  );
  // Then group those roots by repo, so each pinned project renders only the
  // trees that actually belong to it.
  const rootWorkspacesByRepo = new Map<string, WorkspaceInfo[]>();
  for (const ws of rootWorkspaces) {
    const list = rootWorkspacesByRepo.get(ws.repoPath) ?? [];
    list.push(ws);
    rootWorkspacesByRepo.set(ws.repoPath, list);
  }

  const renderWorkspaceNode = (ws: WorkspaceInfo, depth: number) => {
    // Sessions belong to a workspace by matching `cwd`, never by reference
    // — a workspace can have zero, one, or many at once.
    const workspaceSessions = sessions.filter((s) => s.cwd === ws.worktreePath);
    const running = workspaceSessions.some((s) => s.status === 'running');
    const children = childrenByParent.get(ws.id) ?? [];
    const nodeCollapsed = collapsedWorkspaces.has(ws.id);
    const toggleNode = () => setCollapsedWorkspaces((prev) => toggleSetMember(prev, ws.id));
    const rowClick = () => {
      // Preserves today's one-click-to-attach for the common case (exactly
      // one session). With zero or several, there's no single obvious
      // target, so the click just reveals the list instead.
      if (workspaceSessions.length === 1) props.onSelect(workspaceSessions[0].id);
      else toggleNode();
    };
    const availableAdapters = adapters.filter((a) => a.available);
    const pickerOpen = newSessionPickerFor === ws.id;
    const isRowSelected = Boolean(
      selectedId && workspaceSessions.some((s) => s.id === selectedId),
    );
    // Plain closure var, not `useRef` — this function runs per row inside a
    // loop, so a hook here would break the rules of hooks.
    let conflictsIconHandle: GitBranchIconHandle | null = null;
    let branchOffIconHandle: PlusIconHandle | null = null;
    let syncIconHandle: RefreshCwIconHandle | null = null;
    let removeIconHandle: XIconHandle | null = null;
    let cancelPickerIconHandle: XIconHandle | null = null;
    return (
      <SidebarMenuItem key={ws.id}>
        <div
          role="button"
          tabIndex={0}
          title={ws.branch}
          className={cn(
            'group/row flex cursor-pointer items-center gap-[5px] rounded-sm border border-transparent px-2 py-1.5',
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
          <Lamp status={running ? 'running' : 'exited'} />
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
              {workspaceSessions.map((session) => {
                // Plain closure var, not `useRef` — runs per session inside
                // a loop, so a hook here would break the rules of hooks.
                let removeSessionIconHandle: XIconHandle | null = null;
                const sessionSelected = selectedId === session.id;
                // Split panes can put more than one session on screen at
                // once — every session sharing screen space right now gets
                // the dashed frame (both sides of the split, not just the
                // unfocused one), and whichever one is actually the focused
                // pane — where user input/interaction lands — additionally
                // gets the persistent accent fill on top of its dashed
                // frame, instead of replacing it. Outside a split there's
                // only ever one on-screen session, so it just gets the
                // plain solid-selected look as before. Deliberately a
                // dashed neutral border rather than a color accent, to stay
                // inside the app's grayscale-only rule (color is reserved
                // for destructive actions).
                const sessionOnScreen = visibleSessionIds.has(session.id);
                const sessionInSplit = sessionOnScreen && visibleSessionIds.size > 1;
                const isRenaming = renamingSessionId === session.id;
                const canRename =
                  (session.adapterId === 'claude-code' || session.adapterId === 'shell') &&
                  session.status === 'running';
                return (
                  <SidebarMenuSubItem key={session.id}>
                    <div
                      role="button"
                      tabIndex={0}
                      draggable={!isRenaming}
                      className={cn(
                        'group/row flex cursor-pointer items-center gap-[5px] rounded-sm border px-2 py-1 text-[12.5px]',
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
                      <Lamp status={session.status === 'running' ? 'running' : 'exited'} />
                      {isRenaming ? (
                        <input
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
                          <PencilIcon className="size-3" />
                        </Button>
                      ) : null}
                      {!isRenaming && session.status !== 'running' ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          className={rowXClass(sessionSelected)}
                          title={t('session.action.remove')}
                          onClick={(e) => {
                            e.stopPropagation();
                            props.onRemoveSession(session.id);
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
              })}
              <SidebarMenuSubItem className="px-2">
                {pickerOpen ? (
                  <div className="flex flex-wrap items-center gap-1">
                    {availableAdapters.map((a) => (
                      <button
                        key={a.id}
                        type="button"
                        className={cn(navItemBase, 'w-auto px-2 py-[3px] text-xs')}
                        onClick={() => {
                          triggerCreateSession(ws.worktreePath, a.id);
                          setNewSessionPickerFor(null);
                        }}
                      >
                        <span className={navItemLabelClass}>{a.label}</span>
                      </button>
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
                {children.map((child) => renderWorkspaceNode(child, depth + 1))}
              </SidebarMenuSub>
            ) : null}
          </CollapsibleContent>
        </Collapsible>
      </SidebarMenuItem>
    );
  };

  return (
    <>
      {/* shadcn's default `h-svh` sizes the sidebar to the *viewport* height,
       * which overshoots our actual available space by the custom
       * `TitleBar`'s height even after containing its `fixed` positioning
       * (see the `will-change-transform` comment in App.tsx) — `svh` is a
       * viewport unit, unaffected by containing-block changes. `h-full`
       * makes it 100% of that now-correct container instead. */}
      <SidebarRoot
        variant="floating"
        collapsible="offcanvas"
        className="h-full text-sidebar-foreground"
      >
        <SidebarContent>
          <SidebarGroup className="flex min-h-0 flex-1 flex-col">
            <SidebarGroupLabel className="gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-dim">
              <GitBranchIcon size={12} className="flex-none opacity-60" />
              <span>{t('workspace.group.label')}</span>
            </SidebarGroupLabel>

            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  className={navItemBase}
                  onClick={() => {
                    setBranchOffParent(null);
                    setFormOpen((v) => {
                      if (!v) setBranch(defaultBranchName());
                      return !v;
                    });
                  }}
                  onMouseEnter={() => newWorkspacePlusRef.current?.startAnimation()}
                  onMouseLeave={() => newWorkspacePlusRef.current?.stopAnimation()}
                >
                  <PlusIcon ref={newWorkspacePlusRef} size={14} className="flex-none" />
                  <span className={navItemLabelClass}>{t('workspace.new.action')}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  className={navItemBase}
                  onClick={() => setProjectFormOpen((v) => !v)}
                  onMouseEnter={() => addProjectFolderRef.current?.startAnimation()}
                  onMouseLeave={() => addProjectFolderRef.current?.stopAnimation()}
                >
                  <FolderPlusIcon ref={addProjectFolderRef} size={14} className="flex-none" />
                  <span className={navItemLabelClass}>{t('workspace.project.add')}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>

            {formOpen ? (
              <form
                className="mt-1.5 mb-2.5 flex flex-col gap-1.5 rounded-md border border-border bg-muted p-2"
                onSubmit={submitCreate}
              >
                {branchOffParent ? (
                  <p className={cn(hintClass, 'mx-0 mt-0 mb-0.5 rounded-sm border border-border bg-card px-2 py-1.5')}>
                    {t('workspace.form.branchingFrom', { branch: branchOffParent.branch })}
                  </p>
                ) : null}
                <div className={fieldClass}>
                  <input
                    className={cn(fieldInputClass, 'font-mono')}
                    value={repoPath}
                    onChange={(e) => setRepoPath(e.target.value)}
                    placeholder={t('workspace.form.repoPath.placeholder')}
                    aria-label={t('workspace.form.repoPath.label')}
                    spellCheck={false}
                  />
                  {isTauri ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-sm"
                      className={fieldBrowseBtnClass}
                      title={t('workspace.form.browse')}
                      onClick={browseRepoPath}
                      onMouseEnter={() => browseRepoFolderRef.current?.startAnimation()}
                      onMouseLeave={() => browseRepoFolderRef.current?.stopAnimation()}
                    >
                      <FolderOpenIcon ref={browseRepoFolderRef} size={14} />
                    </Button>
                  ) : null}
                </div>
                <div className={fieldClass}>
                  <Combobox
                    items={branchComboboxItems}
                    inputValue={branch}
                    onInputValueChange={setBranch}
                    value={branch}
                    onValueChange={(v) => setBranch(v ?? '')}
                  >
                    <ComboboxInput
                      placeholder={t('workspace.form.branch.placeholder')}
                      aria-label={t('workspace.form.branch.label')}
                    />
                    <ComboboxContent>
                      <ComboboxEmpty>{t('workspace.form.branch.noMatches')}</ComboboxEmpty>
                      <ComboboxList>
                        {(item: string) => {
                          if (item !== trimmedBranch || !branchIsNew) {
                            return (
                              <ComboboxItem key={item} value={item}>
                                {item}
                              </ComboboxItem>
                            );
                          }
                          // Plain closure var, not `useRef` — this render
                          // prop runs per list item, so a hook here would
                          // break the rules of hooks.
                          let createBranchIconHandle: PlusIconHandle | null = null;
                          return (
                            <ComboboxItem
                              key={item}
                              value={item}
                              className="text-foreground"
                              onMouseEnter={() => createBranchIconHandle?.startAnimation()}
                              onMouseLeave={() => createBranchIconHandle?.stopAnimation()}
                            >
                              <PlusIcon
                                ref={(handle) => {
                                  createBranchIconHandle = handle;
                                }}
                                size={14}
                                className="flex-none opacity-70"
                              />
                              <span className="truncate">
                                {t('workspace.form.branch.createNew', { branch: item })}
                              </span>
                            </ComboboxItem>
                          );
                        }}
                      </ComboboxList>
                    </ComboboxContent>
                  </Combobox>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    className={fieldBrowseBtnClass}
                    title={t('session.naming.shuffle')}
                    onClick={() => setBranch(defaultBranchName())}
                    onMouseEnter={() => branchShuffleRef.current?.startAnimation()}
                    onMouseLeave={() => branchShuffleRef.current?.stopAnimation()}
                  >
                    <RefreshCwIcon ref={branchShuffleRef} size={13} />
                  </Button>
                </div>
                {branchInUse ? <p className={hintClass}>{t('workspace.form.branchInUse')}</p> : null}
                <div className={fieldClass}>
                  <Combobox
                    items={branches}
                    inputValue={baseBranch}
                    onInputValueChange={setBaseBranch}
                    value={baseBranch}
                    onValueChange={(v) => setBaseBranch(v ?? '')}
                    disabled={branchOffParent !== null}
                  >
                    <ComboboxInput
                      placeholder={t('workspace.form.baseBranch.placeholder')}
                      aria-label={t('workspace.form.baseBranch.label')}
                    />
                    <ComboboxContent>
                      <ComboboxEmpty>{t('workspace.form.branch.noMatches')}</ComboboxEmpty>
                      <ComboboxList>
                        {(item: string) => <ComboboxItem key={item} value={item}>{item}</ComboboxItem>}
                      </ComboboxList>
                    </ComboboxContent>
                  </Combobox>
                </div>
                {branchOffParent ? (
                  <p className={hintClass}>{t('workspace.form.baseBranchLocked')}</p>
                ) : null}

                <div className="flex flex-col gap-1">
                  {adapters.map((adapter) => (
                    <button
                      key={adapter.id}
                      type="button"
                      className={cn(navItemBase, adapter.id === adapterId && navItemSelected)}
                      disabled={!adapter.available}
                      title={adapter.label}
                      onClick={() => setAdapterId(adapter.id)}
                    >
                      <span className={navItemLabelClass}>{adapter.label}</span>
                    </button>
                  ))}
                </div>

                {lastErrorCode === 'not_a_repo' ? (
                  <div className="flex flex-col gap-1.5 rounded-sm border border-border bg-card p-2">
                    <p className="m-0 text-xs text-muted-foreground">{t('workspace.form.notARepo')}</p>
                    <button
                      type="button"
                      className={cn(navItemBase, navItemPrimary, 'w-auto justify-center')}
                      onClick={() => props.onInitRepo(repoPath.trim())}
                    >
                      <span className={navItemLabelClass}>{t('workspace.form.initRepo')}</span>
                    </button>
                  </div>
                ) : null}

                <div className="mt-0.5 flex gap-1.5">
                  <button
                    type="button"
                    className={cn(navItemBase, 'w-auto flex-1 justify-center')}
                    onClick={() => {
                      setFormOpen(false);
                      setBranchOffParent(null);
                    }}
                  >
                    <span className={navItemLabelClass}>{t('workspace.form.cancel')}</span>
                  </button>
                  <button
                    type="submit"
                    className={cn(navItemBase, navItemPrimary, 'w-auto flex-1 justify-center')}
                    disabled={!repoPath.trim() || !branch.trim() || !adapterId || branchInUse || submitting}
                  >
                    <span className={navItemLabelClass}>
                      {submitting ? t('workspace.form.submitting') : t('workspace.form.submit')}
                    </span>
                  </button>
                </div>
              </form>
            ) : null}

            {projectFormOpen ? (
              <form
                className="mt-1.5 mb-2.5 flex flex-col gap-1.5 rounded-md border border-border bg-muted p-2"
                onSubmit={submitAddProject}
              >
                <div className={fieldClass}>
                  <input
                    className={cn(fieldInputClass, 'font-mono')}
                    value={newProjectPath}
                    onChange={(e) => setNewProjectPath(e.target.value)}
                    placeholder={t('workspace.form.repoPath.placeholder')}
                    aria-label={t('workspace.form.repoPath.label')}
                    spellCheck={false}
                  />
                  {isTauri ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-sm"
                      className={fieldBrowseBtnClass}
                      title={t('workspace.form.browse')}
                      onClick={browseNewProjectPath}
                      onMouseEnter={() => browseProjectFolderRef.current?.startAnimation()}
                      onMouseLeave={() => browseProjectFolderRef.current?.stopAnimation()}
                    >
                      <FolderOpenIcon ref={browseProjectFolderRef} size={14} />
                    </Button>
                  ) : null}
                </div>
                <div className="mt-0.5 flex gap-1.5">
                  <button
                    type="button"
                    className={cn(navItemBase, 'w-auto flex-1 justify-center')}
                    onClick={() => setProjectFormOpen(false)}
                  >
                    <span className={navItemLabelClass}>{t('workspace.form.cancel')}</span>
                  </button>
                  <button
                    type="submit"
                    className={cn(navItemBase, navItemPrimary, 'w-auto flex-1 justify-center')}
                    disabled={!newProjectPath.trim()}
                  >
                    <span className={navItemLabelClass}>{t('workspace.project.submit')}</span>
                  </button>
                </div>
              </form>
            ) : null}

            <SidebarSeparator className="my-2" />
            <SidebarGroupLabel className="gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-dim">
              <FolderIcon className="size-3 flex-none opacity-60" />
              <span>{t('workspace.projects.label')}</span>
            </SidebarGroupLabel>

            <SidebarMenu className="min-h-0 flex-1 overflow-y-auto border-l border-border pl-[5px]">
              {projects.length === 0 ? (
                <li className="px-2 py-1 text-[12.5px] text-muted-foreground">{t('workspace.list.empty')}</li>
              ) : (
                projects.map((project) => {
                  const projectWorkspaces = rootWorkspacesByRepo.get(project.repoPath) ?? [];
                  const projectCollapsed = collapsedProjects.has(project.id);
                  // Plain closure var, not `useRef` — runs per project inside
                  // a loop, so a hook here would break the rules of hooks.
                  let newFromProjectIconHandle: PlusIconHandle | null = null;
                  let removeProjectIconHandle: XIconHandle | null = null;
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
                            onKeyDown={(e) => {
                              // A plain div doesn't get native button
                              // Enter/Space activation the way
                              // CollapsibleTrigger's default `<button>`
                              // rendering would — restored manually here
                              // since `asChild` swaps it for this div.
                              if (e.key !== 'Enter' && e.key !== ' ') return;
                              e.preventDefault();
                              setCollapsedProjects((prev) => toggleSetMember(prev, project.id));
                            }}
                          >
                            <ChevronLeftIcon
                              size={14}
                              className={cn(
                                chevronClass(projectCollapsed),
                                projectCollapsed && 'group-hover/proj:text-foreground',
                              )}
                            />
                            <FolderIcon className="size-[13px] flex-none opacity-75" />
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
                            <SidebarMenu>{projectWorkspaces.map((ws) => renderWorkspaceNode(ws, 0))}</SidebarMenu>
                          )}
                        </CollapsibleContent>
                      </Collapsible>
                    </SidebarMenuItem>
                  );
                })
              )}
            </SidebarMenu>
          </SidebarGroup>
        </SidebarContent>

        <SidebarFooter>
          {lastError && lastErrorCode !== 'not_a_repo' ? (
            <p className="m-0 block break-words rounded-sm border border-destructive/40 bg-destructive/10 px-[9px] py-[7px] text-xs leading-[1.45] font-medium text-destructive [animation:banner-in_180ms_ease] motion-reduce:[animation:none]">
              {errorContent}
            </p>
          ) : null}
          {!isTauri ? (
            <p ref={notTauriHintRef} className={cn(hintClass, i18nFadeClass)}>
              {t('daemon.notTauri')}
            </p>
          ) : null}

          <div className="flex items-center gap-2 px-1 py-1 text-xs text-muted-foreground">
            <span className="flex flex-none">
              <EarthIcon size={14} className="opacity-75" />
            </span>
            <span ref={languageLabelRef} className={cn('min-w-0 flex-1 truncate', i18nFadeClass)}>
              {t('language.label')}
            </span>
            <div className="flex flex-none gap-1">
              {LOCALES.map((l) => (
                <Button
                  key={l}
                  type="button"
                  variant="outline"
                  size="xs"
                  className={cn(
                    'rounded-[5px] border-border bg-transparent px-[7px] py-1 font-mono text-[10px] font-semibold tracking-[0.05em] text-muted-foreground transition-[background-color,border-color,color,transform] duration-[120ms] ease hover:border-dim hover:bg-transparent hover:text-foreground active:scale-[0.92] dark:border-border dark:bg-transparent dark:hover:border-dim dark:hover:bg-transparent',
                    l === locale && 'border-dim bg-muted text-foreground dark:border-dim dark:bg-muted',
                  )}
                  onClick={() => setLocale(l)}
                >
                  {l === 'en' ? 'EN' : 'PT'}
                </Button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-center rounded-md border border-border bg-muted px-2 py-[7px]">
            <span className="flex size-[26px] flex-none items-center justify-center rounded-sm border border-border bg-card">
              <Lamp status={connState === 'connected' ? 'running' : 'exited'} className="mr-0" />
            </span>
            <div className="ml-2.5 flex min-w-0 max-w-[400px] flex-1 flex-col gap-px">
              <span ref={statusLabelRef} className={cn('truncate text-[12.5px] text-foreground', i18nFadeClass)}>
                {t(CONN_LABEL_KEY[connState])}
              </span>
              {connState === 'connected' && daemonPort ? (
                <span
                  ref={statusPortRef}
                  className={cn('truncate font-mono text-[10.5px] text-muted-foreground', i18nFadeClass)}
                >
                  {t('daemon.status.port', { port: daemonPort })}
                </span>
              ) : null}
            </div>
          </div>
        </SidebarFooter>
        <SidebarRail />
      </SidebarRoot>

      <AlertDialog
        open={confirmRemoveWorkspace !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmRemoveWorkspace(null);
        }}
      >
        <AlertDialogContent className="sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('workspace.removeDialog.title')}</AlertDialogTitle>
            <AlertDialogDescription className="text-pretty">
              {confirmRemoveWorkspace ? (
                <>
                  {t('workspace.removeDialog.description.before')}{' '}
                  <strong className="font-medium text-foreground">
                    {confirmRemoveWorkspace.branch}
                  </strong>{' '}
                  {t('workspace.removeDialog.description.after')}{' '}
                  <strong className="font-semibold text-destructive">
                    {t('workspace.removeDialog.description.warning')}
                  </strong>
                </>
              ) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setConfirmRemoveWorkspace(null)}>
              {t('workspace.form.cancel')}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (confirmRemoveWorkspace) props.onRemoveWorkspace(confirmRemoveWorkspace.id);
                setConfirmRemoveWorkspace(null);
              }}
            >
              {t('workspace.removeDialog.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog
        open={pendingCreate !== null}
        onOpenChange={(open) => {
          if (!open) setPendingCreate(null);
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('session.naming.title')}</DialogTitle>
          </DialogHeader>
          <div className={fieldClass}>
            <input
              ref={namingInputRef}
              className={cn(fieldInputClass, 'font-mono')}
              value={namingValue}
              onChange={(e) => setNamingValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  confirmNaming();
                }
              }}
              aria-label={t('session.naming.inputLabel')}
              spellCheck={false}
            />
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              className={fieldBrowseBtnClass}
              title={t('session.naming.shuffle')}
              onClick={() => setNamingValue(generateRandomName())}
              onMouseEnter={() => namingShuffleRef.current?.startAnimation()}
              onMouseLeave={() => namingShuffleRef.current?.stopAnimation()}
            >
              <RefreshCwIcon ref={namingShuffleRef} size={13} />
            </Button>
          </div>
          <Label className="flex cursor-pointer items-center gap-2 text-[12px] font-normal text-muted-foreground">
            <Checkbox
              checked={autoNameChecked}
              onCheckedChange={(checked) => setAutoNameChecked(checked === true)}
            />
            {t('session.naming.autoAlways')}
          </Label>
          <DialogFooter>
            <button
              type="button"
              className={cn(navItemBase, 'w-auto flex-1 justify-center')}
              onClick={() => setPendingCreate(null)}
            >
              <span className={navItemLabelClass}>{t('workspace.form.cancel')}</span>
            </button>
            <button
              type="button"
              className={cn(navItemBase, navItemPrimary, 'w-auto flex-1 justify-center')}
              onClick={confirmNaming}
            >
              <span className={navItemLabelClass}>{t('session.naming.confirm')}</span>
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
