import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import {
  APP_DIR_NAME,
  type AdapterInfo,
  type AppSettings,
  type ProjectInfo,
  type SessionInfo,
  type SetupScript,
  type TeamInfo,
  type WorkspaceInfo,
} from '@moide/protocol';
import type { ConnState } from '../../lib/daemon';
import { useI18n } from '../../i18n/I18nProvider';
import { Badge } from '../ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs';
import {
  Sidebar as SidebarRoot,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarSeparator,
} from '../ui/sidebar';
import { FolderIcon } from '../ui/icons/folder';
import { GitBranchIcon } from '../ui/icons/git-branch';
import { SettingsPanel } from '../SettingsPanel';
import { generateRandomName } from '../../lib/random-name';
import { ERROR_TRANSLATION_KEYS, cleanDaemonError, renderRichMessage } from './errors';
import { defaultBranchName } from './helpers';
import { SessionsNav } from './sections/SessionsNav';
import { ProjectTree } from './tree/ProjectTree';
import { TeamsPanel } from './sections/TeamsPanel';
import { FooterSection } from './sections/FooterSection';
import { AddProjectDialog } from './dialogs/AddProjectDialog';
import { NewWorkspaceDialog } from './dialogs/NewWorkspaceDialog';
import { RemoveWorkspaceDialog } from './dialogs/RemoveWorkspaceDialog';
import { NamingDialog } from './dialogs/NamingDialog';
import { ProjectSetupDialog } from './dialogs/ProjectSetupDialog';
import type {
  CreateWorkspaceOpts,
  CreateWorkspaceResult,
  PendingCreate,
  WorkspaceTreeProps,
} from './types';

const LAST_REPO_STORAGE_KEY = `${APP_DIR_NAME}.lastRepoPath`;
/** "Don't ask again" from the naming dialog — once set, every new session
 * silently gets a random name instead of prompting. */
const AUTO_NAME_STORAGE_KEY = `${APP_DIR_NAME}.autoNameSessions`;

/** Strips control characters and trims — the rename field's value ends up
 * literally typed into a live PTY (see `App.tsx`'s `onRenameSession`), so a
 * stray `\n`/`\r` in it would inject extra keystrokes beyond the rename
 * itself. Applied here too (not just at the injection point) purely so the
 * empty-after-sanitizing case can cancel instead of submitting. */
function sanitizeRenameInput(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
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
  /** Setup scripts that would run for the repo currently typed in the create
   * dialog (from `setup.resolve`) — shown as a transparency list, with a
   * trust checkbox when committed scripts are being withheld. */
  setupPreview: { scripts: SetupScript[]; hasUntrustedCommitted: boolean };
  settings: AppSettings;
  /** All teams known to the daemon — active AND ended. Ended ones render
   * dimmed with an "encerrado" hint, never hidden: teams from a previous
   * tmux run must still list on a pty daemon (TEAM-09). */
  teams: TeamInfo[];
  /** Session backend the daemon booted with (from `hello`) — teams are
   * tmux-only (TEAM-09), so "Novo time" is disabled with a visible reason
   * when this is `pty`. `null` until the first `hello` arrives. */
  backend: 'pty' | 'tmux' | null;
  /** The team whose roster the main area currently shows (owned by App,
   * parallel to the session selection) — highlights that team's row. */
  selectedTeamId: string | null;
  onSelect(sessionId: string): void;
  /** Shows a team's roster in the main area — see App.tsx's `selectTeam`. */
  onSelectTeam(teamId: string): void;
  /** Opens the team-creation wizard (`TeamWizard`, mounted by App). Only
   * reachable when `backend === 'tmux'` — the button is disabled with a
   * visible reason otherwise (TEAM-09). */
  onNewTeam(): void;
  onCreateWorkspace(opts: CreateWorkspaceOpts): Promise<CreateWorkspaceResult>;
  /** Asks the daemon to resolve which setup scripts would run for `repoPath`
   * — reply lands in `setupPreview`. */
  onResolveSetup(repoPath: string): void;
  /** Re-runs setup scripts on a workspace (after a setup failure). */
  onRunSetup(workspaceId: string): void;
  /** Replaces a project's per-project setup script paths. */
  onSetProjectSetup(projectId: string, scripts: string[]): void;
  /** Adds a session to an existing workspace — a workspace can have any
   * number of these running at once. */
  onCreateSession(cwd: string, adapterId: string, name?: string): void;
  /** Kills a still-running session's process (same as the pane header's
   * "Kill session"); the session then becomes `exited`. */
  onKillSession(sessionId: string): void;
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
  onUpdateSettings(patch: Partial<AppSettings>): void;
}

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
    settings,
    teams,
    backend,
    selectedTeamId,
    onUpdateSettings,
  } = props;
  const { t } = useI18n();

  /** Recomputed on every render (including a locale switch, since `t` is a
   * new function reference from `useI18n()` whenever `locale` changes) —
   * never cached in state, so the banner can't freeze in a stale language. */
  const errorTranslationKey = lastErrorCode ? ERROR_TRANSLATION_KEYS[lastErrorCode] : undefined;
  const errorContent = errorTranslationKey
    ? renderRichMessage(t(errorTranslationKey), lastErrorParams)
    : lastError
      ? cleanDaemonError(lastError)
      : lastError;

  /** Which sidebar tab is showing — Sessões (the entire pre-teams sidebar,
   * unchanged) or Times. Ephemeral, defaults to Sessões, so every non-team
   * path renders exactly what it did before the tabs existed. */
  const [sidebarTab, setSidebarTab] = useState<'sessions' | 'teams'>('sessions');
  const [newWorkspaceDialogOpen, setNewWorkspaceDialogOpen] = useState(false);
  const [repoPath, setRepoPath] = useState(() => localStorage.getItem(LAST_REPO_STORAGE_KEY) ?? '');
  const [branch, setBranch] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  const [adapterId, setAdapterId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  /** Ticked when the create dialog shows committed (untrusted) setup scripts
   * and the user opts to trust & run them — sent as `trustRepoSetup`. Reset
   * whenever the target repo changes (trust is per-repo). */
  const [trustSetup, setTrustSetup] = useState(false);
  /** The project whose per-project setup scripts are being edited (its
   * dialog is open while non-null), plus the working draft of its paths. */
  const [setupProject, setSetupProject] = useState<ProjectInfo | null>(null);
  const [setupDraft, setSetupDraft] = useState<string[]>([]);
  const [expandedConflicts, setExpandedConflicts] = useState<string | null>(null);
  /** Set by "New workspace from this branch" — while non-null, the form is
   * locked into creating a child of this workspace: base branch can't be
   * retargeted away from it. */
  const [branchOffParent, setBranchOffParent] = useState<WorkspaceInfo | null>(null);
  /** Toggles the "add a new project" mini-form embedded inside step 1, in
   * place of the project radio list. */
  const [wsComposeOpen, setWsComposeOpen] = useState(false);
  const [wsNewProjectPath, setWsNewProjectPath] = useState('');
  /** Ids of `props.projects` captured the instant the embedded compose form
   * is submitted — a project with an id NOT in this set is the one that was
   * just added, so it gets auto-selected once `props.projects` updates (see
   * the effect below `openFormForProject`). Matched by id, not by path
   * string, since the daemon resolves the typed/browsed path with
   * `fs.realpathSync` and the two can differ (e.g. `/tmp` -> `/private/tmp`
   * on macOS). */
  const [wsComposeSnapshotIds, setWsComposeSnapshotIds] = useState<Set<string> | null>(null);
  const [addProjectDialogOpen, setAddProjectDialogOpen] = useState(false);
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
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** The tour engine opens/closes Settings imperatively (e.g. the settings
   * tour starts with the panel closed). It lives in App, above this state,
   * so it reaches it through window events rather than a threaded prop. */
  useEffect(() => {
    const open = () => setSettingsOpen(true);
    const close = () => setSettingsOpen(false);
    window.addEventListener('moide:tour-open-settings', open);
    window.addEventListener('moide:tour-close-settings', close);
    return () => {
      window.removeEventListener('moide:tour-open-settings', open);
      window.removeEventListener('moide:tour-close-settings', close);
    };
  }, []);
  /** Session id currently showing the inline rename `<input>` in place of
   * its title — Claude Code sessions only, see `Props.onRenameSession`. */
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const renameInputRef = useRef<HTMLInputElement>(null);
  /** Session id whose external attach command was just copied — flips the
   * copy button's tooltip to a "copied" confirmation for a beat, then clears
   * itself. Only ever set for tmux-backed sessions (`attachCommand` present). */
  const [copiedAttachId, setCopiedAttachId] = useState<string | null>(null);
  const copiedAttachTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Purely cosmetic (dims the row being dragged) — the drop itself is
   * handled by the target pane reading `dataTransfer`, not this state. */
  const [draggingSessionId, setDraggingSessionId] = useState<string | null>(null);
  /** A create action waiting on the naming dialog — nothing is actually
   * created until it's confirmed. `null` when the dialog is closed. */
  const [pendingCreate, setPendingCreate] = useState<PendingCreate | null>(null);
  const [namingValue, setNamingValue] = useState('');
  const [autoNameChecked, setAutoNameChecked] = useState(false);

  const isAutoNamingEnabled = () => localStorage.getItem(AUTO_NAME_STORAGE_KEY) === '1';

  const openNamingDialog = (pending: PendingCreate) => {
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

  useEffect(
    () => () => {
      if (copiedAttachTimer.current) clearTimeout(copiedAttachTimer.current);
    },
    [],
  );

  /** Copies a tmux-backed session's external attach command verbatim (private
   * socket included) so the user can reattach from a real terminal. Only
   * reachable for sessions whose backend fills `attachCommand`. */
  const copyAttachCommand = (session: SessionInfo) => {
    if (!session.attachCommand) return;
    void navigator.clipboard.writeText(session.attachCommand);
    setCopiedAttachId(session.id);
    if (copiedAttachTimer.current) clearTimeout(copiedAttachTimer.current);
    copiedAttachTimer.current = setTimeout(() => setCopiedAttachId(null), 1500);
  };

  const branchInUse =
    branch.trim() !== '' &&
    workspaces.some((w) => w.repoPath === repoPath.trim() && w.branch === branch.trim());

  /** The repo's real branches for the base-branch `Select`, plus the current
   * `baseBranch` if it isn't among them — covers the branch-off case (base
   * locked to a parent workspace's branch, which may not be in the fetched
   * list) and any value carried over before `branches` refetches, so the
   * trigger always has a matching option to render. */
  const trimmedBaseBranch = baseBranch.trim();
  const baseBranchOptions =
    trimmedBaseBranch !== '' && !branches.includes(trimmedBaseBranch)
      ? [trimmedBaseBranch, ...branches]
      : branches;

  /** Debounced base-branch lookup as the selected project changes. The
   * debounce is no longer strictly needed now that `repoPath` is set by a
   * discrete selection instead of free typing, but it's harmless to keep —
   * smaller diff, same behavior as before. */
  useEffect(() => {
    if (!newWorkspaceDialogOpen || !repoPath.trim()) return;
    const timer = setTimeout(() => props.onFetchBranches(repoPath.trim()), 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newWorkspaceDialogOpen, repoPath]);

  /** Resolve the setup-script preview for the chosen repo (same debounce as
   * the branch lookup). Trust is per-repo, so a repo change resets the
   * "trust & run committed scripts" checkbox back to off. */
  useEffect(() => {
    setTrustSetup(false);
    if (!newWorkspaceDialogOpen || !repoPath.trim()) return;
    const timer = setTimeout(() => props.onResolveSetup(repoPath.trim()), 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newWorkspaceDialogOpen, repoPath]);

  /** Auto-selects the project the embedded "add new project" compose form
   * (inside the New Workspace dialog's step 1) just created, once it shows
   * up in `props.projects` — matched by id against the snapshot taken at
   * submit time, since the daemon may resolve the path differently than
   * what was typed/browsed (e.g. symlink resolution). */
  useEffect(() => {
    if (!wsComposeSnapshotIds) return;
    const added = projects.find((p) => !wsComposeSnapshotIds.has(p.id));
    if (!added) return;
    setRepoPath(added.repoPath);
    setWsComposeOpen(false);
    setWsComposeSnapshotIds(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects, wsComposeSnapshotIds]);

  /** Opens the "New workspace" dialog from the generic top-level button —
   * the only entry point where the target project isn't already known.
   * Pre-selects the single project if there's exactly one, or the
   * last-used repo path if it's still a registered project, otherwise
   * leaves step 1's picker for the user to choose. The base branch is
   * seeded from the global default-base-branch setting (if configured)
   * rather than always the empty "current branch" state, so the form
   * reflects what's set in Settings > Git. */
  const openNewWorkspaceDialog = () => {
    setBranchOffParent(null);
    setWsComposeOpen(projects.length === 0);
    setBranch(defaultBranchName());
    setBaseBranch(settings.git.defaultBaseBranch ?? '');
    const lastPath = localStorage.getItem(LAST_REPO_STORAGE_KEY) ?? '';
    if (projects.length === 1) {
      setRepoPath(projects[0].repoPath);
    } else if (projects.some((p) => p.repoPath === lastPath)) {
      setRepoPath(lastPath);
    } else {
      setRepoPath('');
    }
    setNewWorkspaceDialogOpen(true);
  };

  /** Cancel/backdrop-close/Escape for the New Workspace dialog — mirrors
   * the old inline form's Cancel button: only `branchOffParent` is cleared,
   * `repoPath`/`branch`/`baseBranch`/`adapterId` deliberately survive so a
   * follow-up open resumes where the user left off. */
  const closeNewWorkspaceDialog = () => {
    setNewWorkspaceDialogOpen(false);
    setBranchOffParent(null);
    setWsComposeOpen(false);
    setWsComposeSnapshotIds(null);
  };

  /** Opens the create-workspace dialog pre-filled to branch off an existing
   * workspace: same repo, base branch = that workspace's own branch — a
   * "child worktree" one click away instead of re-picking the project and
   * manually picking a base branch. */
  const branchOffWorkspace = (ws: WorkspaceInfo) => {
    setRepoPath(ws.repoPath);
    setBaseBranch(ws.branch);
    setBranch(defaultBranchName());
    setBranchOffParent(ws);
    setWsComposeOpen(false);
    setNewWorkspaceDialogOpen(true);
  };

  /** Opens the create-workspace dialog pre-filled with a project's repo
   * path — the "+" on a project header. Step 1's picker still shows with
   * that project pre-selected, so the choice stays visible (and switchable)
   * rather than silently locked. */
  const openFormForProject = (path: string) => {
    setRepoPath(path);
    setBranch(defaultBranchName());
    setBaseBranch(settings.git.defaultBaseBranch ?? '');
    setBranchOffParent(null);
    setWsComposeOpen(false);
    setNewWorkspaceDialogOpen(true);
  };

  /** Opens the per-project setup-scripts editor, seeding the draft from the
   * project's stored paths (one blank row when it has none, so there's
   * always something to type into). */
  const openProjectSetup = (project: ProjectInfo) => {
    setSetupProject(project);
    setSetupDraft(project.setupScripts.length > 0 ? [...project.setupScripts] : ['']);
  };

  /** Persists the edited paths (blank rows trimmed out) and closes. */
  const saveProjectSetup = () => {
    if (!setupProject) return;
    props.onSetProjectSetup(
      setupProject.id,
      setupDraft.map((s) => s.trim()).filter(Boolean),
    );
    setSetupProject(null);
  };

  /** Only clears/closes on success — on failure (e.g. not_a_repo, or the
   * daemon rejecting the path for some other reason) the dialog stays open
   * with the entered values so the error is visible and fixable, instead
   * of silently closing and looking like nothing happened. */
  const finishCreateWorkspace = async (opts: Omit<CreateWorkspaceOpts, 'name'>, name: string) => {
    setSubmitting(true);
    const result = await props.onCreateWorkspace({ ...opts, name });
    setSubmitting(false);
    if (result.ok) {
      localStorage.setItem(LAST_REPO_STORAGE_KEY, opts.repoPath);
      setBranch('');
      setBaseBranch('');
      setBranchOffParent(null);
      setNewWorkspaceDialogOpen(false);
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
      trustRepoSetup: props.setupPreview.hasUntrustedCommitted ? trustSetup : undefined,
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
    setAddProjectDialogOpen(false);
  };

  const browseNewProjectPath = async () => {
    const picked = await open({ directory: true, multiple: false });
    if (typeof picked === 'string') setNewProjectPath(picked);
  };

  /** The "+ Add new project" mini-form embedded in step 1 of the New
   * Workspace dialog — unlike `submitAddProject` it doesn't close a dialog
   * (the parent New Workspace dialog stays open), it snapshots the current
   * project ids so the effect above can detect and auto-select the newly
   * added project once `props.projects` updates. */
  const submitWsCompose = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = wsNewProjectPath.trim();
    if (!trimmed) return;
    setWsComposeSnapshotIds(new Set(projects.map((p) => p.id)));
    props.onAddProject(trimmed);
    setWsNewProjectPath('');
  };

  const browseWsComposePath = async () => {
    const picked = await open({ directory: true, multiple: false });
    if (typeof picked === 'string') setWsNewProjectPath(picked);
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

  /** Team-owned worktrees belong to the Times tab — the Sessions tree hides
   * them (and, via the cwd match in `WorkspaceNode`, their member sessions)
   * for as long as the owning team exists. */
  const teamWorkspaceIds = new Set(teams.map((team) => team.workspaceId));
  const sessionTabWorkspaces = workspaces.filter((w) => !teamWorkspaceIds.has(w.id));

  /** Group workspaces into a parent/child tree (via parentWorkspaceId) so
   * the sidebar can render children nested under the workspace they were
   * branched off, instead of a flat list where that relationship is
   * invisible. A parent that's since been removed just falls back to
   * rendering its former children as roots. */
  const childrenByParent = new Map<string, WorkspaceInfo[]>();
  for (const w of sessionTabWorkspaces) {
    if (w.parentWorkspaceId && sessionTabWorkspaces.some((p) => p.id === w.parentWorkspaceId)) {
      const list = childrenByParent.get(w.parentWorkspaceId) ?? [];
      list.push(w);
      childrenByParent.set(w.parentWorkspaceId, list);
    }
  }
  const rootWorkspaces = sessionTabWorkspaces.filter(
    (w) => !w.parentWorkspaceId || !sessionTabWorkspaces.some((p) => p.id === w.parentWorkspaceId),
  );
  /** Then group those roots by repo, so each pinned project renders only the
   * trees that actually belong to it. */
  const rootWorkspacesByRepo = new Map<string, WorkspaceInfo[]>();
  for (const ws of rootWorkspaces) {
    const list = rootWorkspacesByRepo.get(ws.repoPath) ?? [];
    list.push(ws);
    rootWorkspacesByRepo.set(ws.repoPath, list);
  }

  /** Times tab (TEAM-06/09): a member IS a session with team metadata —
   * everything live about it (running/exited, exit code) is read off the
   * session list via `sessionId`, never duplicated on the team record. */
  const sessionById = new Map(sessions.map((s) => [s.id, s]));
  const activeTeams = teams.filter((team) => team.status === 'active');
  /** The Times tab badge count — total members across *active* teams (ended
   * teams still list, but their members no longer demand attention). */
  const teamMemberCount = activeTeams.reduce((n, team) => n + team.members.length, 0);
  /** Red-badge condition: any active-team member whose session exited with a
   * non-zero code, or that never came up at all (`failed-to-start`). A tab
   * that hides state must surface it — see the prototype's attention badge. */
  const teamHasFailure = activeTeams.some((team) =>
    team.members.some((member) => {
      if (member.spawnStatus === 'failed-to-start') return true;
      const exitCode = sessionById.get(member.sessionId)?.exitCode ?? null;
      return exitCode !== null && exitCode !== 0;
    }),
  );
  /** Attention-badge condition (OBS-07/10): a running member's agent is
   * asking for input — accent (bright) badge; the red failure state above
   * keeps precedence. */
  const teamAwaitsInput = activeTeams.some((team) =>
    team.members.some((member) => {
      const session = sessionById.get(member.sessionId);
      return session?.status === 'running' && session.activity === 'attention';
    }),
  );

  const tree: WorkspaceTreeProps = {
    sessions,
    adapters,
    settings,
    selectedId,
    visibleSessionIds,
    childrenByParent,
    collapsedWorkspaces,
    setCollapsedWorkspaces,
    expandedConflicts,
    setExpandedConflicts,
    newSessionPickerFor,
    setNewSessionPickerFor,
    setConfirmRemoveWorkspace,
    renamingSessionId,
    renameValue,
    setRenameValue,
    renameInputRef,
    copiedAttachId,
    draggingSessionId,
    setDraggingSessionId,
    branchOffWorkspace,
    triggerCreateSession,
    startRename,
    submitRename,
    onRenameInputKeyDown,
    copyAttachCommand,
    onSelect: props.onSelect,
    onSyncWorkspace: props.onSyncWorkspace,
    onRunSetup: props.onRunSetup,
    onKillSession: props.onKillSession,
    onRemoveSession: props.onRemoveSession,
  };

  return (
    <>
      {/** shadcn's default `h-svh` sizes the sidebar to the *viewport*
       * height, which overshoots our actual available space by the custom
       * `TitleBar`'s height even after containing its `fixed` positioning
       * (see the `will-change-transform` comment in App.tsx) — `svh` is a
       * viewport unit, unaffected by containing-block changes. `h-full`
       * makes it 100% of that now-correct container instead. */}
      {/** `p-2.5` overrides the floating variant's built-in `p-2` so the
       * card's gutters match the shell's 10px rhythm on every side (the
       * wrapper deliberately has no `pl` — see App.tsx). */}
      <SidebarRoot
        variant="floating"
        collapsible="offcanvas"
        className="h-full p-2.5 text-sidebar-foreground"
      >
        <SidebarContent>
          {/** Sessões | Times — each mode gets the sidebar's full height
           * instead of fighting for it (prototype 0-journey.html). The cost
           * of a tab is hidden state, paid back by the attention badge on
           * the Times trigger: member count, bright when an agent awaits
           * input, red when one failed — visible from the other tab. */}
          <Tabs
            value={sidebarTab}
            onValueChange={(v) => setSidebarTab(v as 'sessions' | 'teams')}
            className="flex min-h-0 flex-1 flex-col gap-1"
          >
            <div className="px-2 pt-2">
              <TabsList className="h-7 w-full">
                <TabsTrigger value="sessions" className="text-xs">
                  {t('sidebar.tabs.sessions')}
                </TabsTrigger>
                <TabsTrigger value="teams" className="gap-1.5 text-xs">
                  {t('sidebar.tabs.teams')}
                  {teamMemberCount > 0 ? (
                    <Badge
                      variant={
                        teamHasFailure ? 'destructive' : teamAwaitsInput ? 'default' : 'secondary'
                      }
                      title={
                        teamHasFailure
                          ? t('teams.badge.failed')
                          : teamAwaitsInput
                            ? t('teams.badge.attention')
                            : undefined
                      }
                      className="h-4 min-w-4 flex-none rounded-full px-1 font-mono text-[10px] tabular-nums"
                    >
                      {teamMemberCount}
                    </Badge>
                  ) : null}
                </TabsTrigger>
              </TabsList>
            </div>

            <TabsContent value="sessions" className="flex min-h-0 flex-col">
              <SidebarGroup className="flex min-h-0 flex-1 flex-col">
                <SidebarGroupLabel className="gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-dim">
                  <GitBranchIcon size={12} className="flex-none opacity-60" />
                  <span>{t('workspace.group.label')}</span>
                </SidebarGroupLabel>

                <SessionsNav
                  openNewWorkspaceDialog={openNewWorkspaceDialog}
                  setAddProjectDialogOpen={setAddProjectDialogOpen}
                />

                <SidebarSeparator className="my-2" />
                <SidebarGroupLabel className="gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-dim">
                  <FolderIcon size={12} className="flex-none opacity-60" />
                  <span>{t('workspace.projects.label')}</span>
                </SidebarGroupLabel>

                <ProjectTree
                  projects={projects}
                  rootWorkspacesByRepo={rootWorkspacesByRepo}
                  collapsedProjects={collapsedProjects}
                  setCollapsedProjects={setCollapsedProjects}
                  openFormForProject={openFormForProject}
                  openProjectSetup={openProjectSetup}
                  onRemoveProject={props.onRemoveProject}
                  tree={tree}
                />
              </SidebarGroup>
            </TabsContent>

            <TabsContent value="teams" className="flex min-h-0 flex-col">
              <TeamsPanel
                teams={teams}
                backend={backend}
                sessionById={sessionById}
                selectedId={selectedId}
                selectedTeamId={selectedTeamId}
                onSelect={props.onSelect}
                onSelectTeam={props.onSelectTeam}
                onNewTeam={props.onNewTeam}
              />
            </TabsContent>
          </Tabs>
        </SidebarContent>

        <FooterSection
          sessions={sessions}
          settings={settings}
          connState={connState}
          daemonPort={daemonPort}
          isTauri={isTauri}
          lastError={lastError}
          lastErrorCode={lastErrorCode}
          errorContent={errorContent}
          setSettingsOpen={setSettingsOpen}
          onSelect={props.onSelect}
        />
      </SidebarRoot>

      <SettingsPanel
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        settings={settings}
        adapters={adapters}
        isTauri={isTauri}
        onUpdateSettings={onUpdateSettings}
      />

      <AddProjectDialog
        addProjectDialogOpen={addProjectDialogOpen}
        setAddProjectDialogOpen={setAddProjectDialogOpen}
        newProjectPath={newProjectPath}
        setNewProjectPath={setNewProjectPath}
        submitAddProject={submitAddProject}
        browseNewProjectPath={browseNewProjectPath}
        errorContent={errorContent}
        lastError={lastError}
        lastErrorCode={lastErrorCode}
        isTauri={isTauri}
      />

      <NewWorkspaceDialog
        newWorkspaceDialogOpen={newWorkspaceDialogOpen}
        closeNewWorkspaceDialog={closeNewWorkspaceDialog}
        errorContent={errorContent}
        lastError={lastError}
        lastErrorCode={lastErrorCode}
        branchOffParent={branchOffParent}
        wsComposeOpen={wsComposeOpen}
        setWsComposeOpen={setWsComposeOpen}
        wsNewProjectPath={wsNewProjectPath}
        setWsNewProjectPath={setWsNewProjectPath}
        submitWsCompose={submitWsCompose}
        browseWsComposePath={browseWsComposePath}
        projects={projects}
        repoPath={repoPath}
        setRepoPath={setRepoPath}
        branch={branch}
        setBranch={setBranch}
        trimmedBaseBranch={trimmedBaseBranch}
        setBaseBranch={setBaseBranch}
        baseBranchOptions={baseBranchOptions}
        adapters={adapters}
        adapterId={adapterId}
        setAdapterId={setAdapterId}
        setupPreview={props.setupPreview}
        trustSetup={trustSetup}
        setTrustSetup={setTrustSetup}
        submitCreate={submitCreate}
        submitting={submitting}
        branchInUse={branchInUse}
        isTauri={isTauri}
        onInitRepo={props.onInitRepo}
      />

      <RemoveWorkspaceDialog
        confirmRemoveWorkspace={confirmRemoveWorkspace}
        setConfirmRemoveWorkspace={setConfirmRemoveWorkspace}
        onRemoveWorkspace={props.onRemoveWorkspace}
      />

      <NamingDialog
        pendingCreate={pendingCreate}
        setPendingCreate={setPendingCreate}
        namingValue={namingValue}
        setNamingValue={setNamingValue}
        autoNameChecked={autoNameChecked}
        setAutoNameChecked={setAutoNameChecked}
        confirmNaming={confirmNaming}
      />

      <ProjectSetupDialog
        setupProject={setupProject}
        setSetupProject={setSetupProject}
        setupDraft={setupDraft}
        setSetupDraft={setSetupDraft}
        saveProjectSetup={saveProjectSetup}
      />
    </>
  );
}
