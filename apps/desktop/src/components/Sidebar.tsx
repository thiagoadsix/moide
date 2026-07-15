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
  ChevronDown,
  Cog,
  Crown,
  Search,
  Settings as SettingsIcon,
  Sparkles,
  SquareTerminal,
  Users,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import {
  APP_DIR_NAME,
  type AdapterInfo,
  type AppSettings,
  type ProjectInfo,
  type SessionInfo,
  type SetupScript,
  type TeamInfo,
  type TeamMemberInfo,
  type TeamRole,
  type WorkspaceInfo,
} from '@moide/protocol';
import { isTauriEnv, type ConnState } from '../lib/daemon';
import { SESSION_DRAG_MIME_TYPE } from '../lib/pane-tree';
import { UsageRing } from './UsageRing';
import {
  ctxBarColor,
  ctxTextColor,
  listContextUsage,
  parseRateLimits,
  rateLimitKind,
  sessionCtxPercent,
} from '../lib/usage';
import { useI18n } from '../i18n/I18nProvider';
import { LOCALES } from '../i18n/translations';
import { useLocaleFade } from '../i18n/useLocaleFade';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './ui/select';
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
import { Badge } from './ui/badge';
import { Checkbox } from './ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './ui/collapsible';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
import { Button } from './ui/button';
import { Input } from './ui/input';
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
import { FolderIcon } from './ui/icons/folder';
import { PencilIcon } from './ui/icons/pencil';
import { ChevronLeftIcon } from './ui/icons/chevron-left';
import { GitBranchIcon, type GitBranchIconHandle } from './ui/icons/git-branch';
import { EarthIcon } from './ui/icons/earth';
import { PlusIcon, type PlusIconHandle } from './ui/icons/plus';
import { FolderPlusIcon, type FolderPlusIconHandle } from './ui/icons/folder-plus';
import { FolderOpenIcon, type FolderOpenIconHandle } from './ui/icons/folder-open';
import { RefreshCwIcon, type RefreshCwIconHandle } from './ui/icons/refresh-cw';
import { XIcon, type XIconHandle } from './ui/icons/x';
import { CopyIcon, type CopyIconHandle } from './ui/icons/copy';
import { Lamp } from './Lamp';
import { SettingsPanel } from './SettingsPanel';
import { generateRandomName } from '../lib/random-name';
import { cn, ignoreComboboxOutsideInteraction } from '../lib/utils';

const LAST_REPO_STORAGE_KEY = `${APP_DIR_NAME}.lastRepoPath`;
/** "Don't ask again" from the naming dialog — once set, every new session
 * silently gets a random name instead of prompting. */
const AUTO_NAME_STORAGE_KEY = `${APP_DIR_NAME}.autoNameSessions`;

const fieldClass = 'flex items-center gap-1.5';
/** Passed to `ui/input`'s `Input` — overrides its default `h-8`/`rounded-lg`/
 * `bg-transparent` (twMerge resolves the conflicts) down to this file's
 * denser look. `dark:bg-muted`/`dark:border-border` are repeated explicitly
 * (not just relying on the plain, unprefixed classes) because `Input` ships
 * its own `dark:bg-input/30`, and without an equally-specific `dark:`
 * override here that would win over the plain `bg-muted` in dark mode. */
const fieldInputClass =
  'h-auto w-full min-w-0 flex-1 rounded-sm border border-border bg-muted px-[9px] py-[7px] text-[12.5px] text-foreground placeholder:text-dim disabled:cursor-not-allowed disabled:opacity-[0.55] dark:border-border dark:bg-muted';
const fieldBrowseBtnClass =
  'flex size-[30px] flex-none cursor-pointer items-center justify-center rounded-sm border border-border bg-muted text-muted-foreground transition-colors duration-[120ms] ease hover:bg-card hover:text-foreground dark:hover:bg-card dark:bg-muted';
const navItemBase =
  'flex w-full cursor-pointer items-center gap-2 rounded-sm border border-transparent bg-transparent px-2 py-[7px] text-left text-[13px] font-medium text-foreground disabled:cursor-not-allowed disabled:opacity-40 enabled:hover:bg-sidebar-accent';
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
/** `focus-visible:ring-0` cancels `Input`'s own focus ring — this field is
 * already always mid-edit when mounted (border-dim, unconditional), so an
 * added ring on top would be redundant chrome rather than useful signal. */
const renameInputClass =
  'h-auto min-w-0 flex-1 rounded-sm border border-dim bg-card px-1.5 py-0.5 text-[13px] font-medium text-foreground outline-none focus-visible:ring-0 dark:bg-card';
const workspaceBadgeClass =
  'flex-none rounded-[4px] bg-card px-1 py-px font-mono text-[10px] text-muted-foreground';
const i18nFadeClass = 'motion-reduce:[animation:none] [animation:i18n-fade-in_160ms_ease]';
const chevronClass = (collapsed: boolean) =>
  cn(
    'size-3.5 flex-none transition-[transform,color] duration-150 ease',
    collapsed ? '-rotate-180 text-dim' : '-rotate-90 text-foreground',
  );
const dialogErrorBannerClass =
  'm-0 block break-words rounded-sm border border-destructive/40 bg-destructive/10 px-[9px] py-[7px] text-xs leading-[1.45] font-medium text-destructive';
/** "Add project" reads as the plain/secondary, setup-y action; "New
 * workspace" reads as the primary, everyday one — same distinction as the
 * two nav buttons that open them, just carried into the dialog header. */
const dialogIconBadgeSecondaryClass =
  'flex size-8 flex-none items-center justify-center rounded-md border border-border bg-muted text-muted-foreground';
const dialogIconBadgePrimaryClass =
  'flex size-8 flex-none items-center justify-center rounded-md border border-primary bg-primary text-primary-foreground';
/** Uppercase caption above a single field ("Branch name", "Base branch",
 * "Agent") — paired with `Label` for the styling the mockup's `.field-label`
 * calls for, which is dimmer/smaller than `Label`'s own default. */
const fieldLabelClass = 'text-[11px] font-semibold uppercase tracking-[0.03em] text-dim';
const projectRadioCardClass = (selected: boolean) =>
  cn(
    'flex min-w-0 w-full cursor-pointer items-center gap-2.5 rounded-md border bg-muted px-2.5 py-2 text-left transition-colors duration-[120ms] ease',
    selected ? 'border-dim bg-card' : 'border-border hover:border-dim',
  );
const radioDotClass = (selected: boolean) =>
  cn(
    'flex size-[15px] flex-none items-center justify-center rounded-full border',
    selected ? 'border-foreground' : 'border-dim',
  );

/** Numbered section heading for the two-step "New workspace" dialog — a
 * small circular badge + uppercase caption, matching the approved mockup
 * (`prototypes/mockups/1-dialog-project-first.html`). */
function StepLabel({ num, children }: { num: number; children: ReactNode }) {
  return (
    <span className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-dim">
      <span className="flex size-[15px] flex-none items-center justify-center rounded-full border border-dim text-[9px] font-bold text-muted-foreground">
        {num}
      </span>
      {children}
    </span>
  );
}

/** Icon per known adapter for the "Agent" picker — falls back to a generic
 * terminal glyph for any adapter not explicitly mapped (Codex, Gemini,
 * Aider, ... whenever they land), so the picker never renders icon-less. */
function adapterIcon(adapterId: string) {
  return adapterId === 'claude-code' ? Sparkles : SquareTerminal;
}

/** Icon per team role — the prototype's crown/gear/magnifier glyphs
 * (`0-journey.html`) mapped to their lucide equivalents. Icons are per ROLE,
 * not per adapter: with a single provider today an adapter icon would say
 * nothing about what the member *does* in the team. */
const TEAM_ROLE_ICONS: Record<TeamRole, LucideIcon> = {
  lead: Crown,
  worker: Cog,
  reviewer: Search,
};

/** Short lowercase tag for a session row's right edge (e.g. "claude",
 * "shell") — the first word of the adapter's label, so a brand-new adapter
 * needs no mapping here. Falls back to the raw id when it's not in the list.
 * The row's own status lives in the left-edge rail; this only names its kind. */
function adapterTag(adapters: AdapterInfo[], adapterId: string): string {
  const label = adapters.find((a) => a.id === adapterId)?.label ?? adapterId;
  return label.split(/\s+/)[0].toLowerCase();
}

/** Left-edge liveness rail shared by branch and session rows — replaces the
 * old inline `Lamp` square. Bright + slowly pulsing while running, dim when
 * exited; positioned absolutely so it never shifts the row's text column.
 * The host row must be `relative`. */
const railClass = (running: boolean) =>
  cn(
    'relative before:absolute before:left-[3px] before:top-1.5 before:bottom-1.5 before:w-0.5 before:rounded-full before:content-[\'\']',
    running
      ? 'before:bg-foreground before:animate-[rail-pulse_2.4s_ease-in-out_infinite] before:motion-reduce:animate-none'
      : 'before:bg-dim',
  );
/** The right-edge adapter tag — quiet mono, a touch dimmer when exited. */
const adapterTagClass = (running: boolean) =>
  cn('flex-none font-mono text-[10px] tracking-[0.03em]', running ? 'text-dim' : 'text-dim/70');

/** Default new-branch suggestion — `feat/<random-name>`, same
 * adjective-noun generator as session naming, so a new workspace never
 * requires typing a branch name by hand (editable, with a shuffle button,
 * same as the session-naming dialog). */
function defaultBranchName(): string {
  return `feat/${generateRandomName()}`;
}

/** Daemon error codes with a translated, richly formatted rendering below —
 * every other code falls back to `lastError`'s raw English text as-is.
 * Exported: `TeamWizard` renders its own inline copy of the same errors for
 * the `team.create` round trip, keyed off this exact map so the wizard and
 * this banner can never translate the same code differently. */
export const ERROR_TRANSLATION_KEYS: Record<string, string> = {
  branch_checked_out_here: 'workspace.error.branchCheckedOutHere',
  branch_checked_out_elsewhere: 'workspace.error.branchCheckedOutElsewhere',
  base_branch_not_found: 'workspace.error.baseBranchNotFound',
  drop_file_too_large: 'pane.dropFile.tooLarge',
  // `TeamError` codes (see the daemon's team-manager.ts) + the server's
  // pty-backend gate — all surfaced by `team.create`.
  teams_require_tmux: 'teams.new.requiresTmux',
  invalid_team_name: 'teams.error.invalidTeamName',
  no_members: 'teams.error.noMembers',
  exactly_one_lead: 'teams.error.exactlyOneLead',
  invalid_member_name: 'teams.error.invalidMemberName',
  team_setup_failed: 'teams.error.setupFailed',
  member_spawn_failed: 'teams.error.memberSpawnFailed',
};

/** Last-resort tidy-up for a daemon error with no dedicated translated
 * message (`code` not in `ERROR_TRANSLATION_KEYS`). Node's `execFile` wraps
 * shell-outs as `Command failed: <full command>\n<stderr>` — the command
 * (absolute binary paths, internal flags) is noise, so surface just the
 * stderr, or from the first `fatal:`/`error:` marker; falls back to the
 * original text when it's not that shape. Exported for `TeamWizard`'s
 * inline error banner (same fallback, same round-trip contract). */
export function cleanDaemonError(message: string): string {
  const afterNewline = message.match(/\n([\s\S]+)$/);
  if (message.startsWith('Command failed:') && afterNewline) return afterNewline[1].trim();
  const marker = message.match(/\b(?:fatal|error):\s.+/i);
  if (marker) return marker[0].trim();
  return message.trim();
}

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
  /** Trust this repo's committed `.moide/setup*` scripts (create dialog's
   * "trust & run" checkbox) so they run alongside the typed-path scripts. */
  trustRepoSetup?: boolean;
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
    settings,
    teams,
    backend,
    selectedTeamId,
    onUpdateSettings,
  } = props;
  const { locale, setLocale, t } = useI18n();
  // Global context rollup for the footer — every session reporting context,
  // hottest first. `[0]` is the collapsed summary (the session closest to its
  // limit); the whole list is the expanded breakdown. Empty when the feature is
  // off or nothing is reporting yet.
  const contextUsage = settings.contextIndicator.enabled ? listContextUsage(sessions) : [];
  const contextPeak = contextUsage[0] ?? null;
  // Account-wide plan limits (session 5h, weekly, Fable once it ships) — same
  // across sessions, so read from whichever session first reported them.
  const rateLimits = settings.contextIndicator.enabled
    ? parseRateLimits(sessions.find((s) => typeof s.usage?.rateLimits === 'string')?.usage)
    : [];
  /** Compact reset hint: "46m", "2h 3m", or "Thu 13:00" for >24h out. */
  const formatReset = (reset: number | null): string => {
    if (!reset) return '';
    const ms = reset * 1000 - Date.now();
    if (ms <= 0) return '';
    const min = Math.round(ms / 60000);
    if (min < 60) return `${min}m`;
    if (min < 60 * 24) return `${Math.floor(min / 60)}h ${min % 60}m`;
    const d = new Date(reset * 1000);
    return `${d.toLocaleDateString(locale, { weekday: 'short' })} ${d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}`;
  };

  // Recomputed on every render (including a locale switch, since `t` is a
  // new function reference from `useI18n()` whenever `locale` changes) —
  // never cached in state, so the banner can't freeze in a stale language.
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
  // The tour engine opens/closes Settings imperatively (e.g. the settings tour
  // starts with the panel closed). It lives in App, above this state, so it
  // reaches it through window events rather than a threaded prop.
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
  const [pendingCreate, setPendingCreate] = useState<
    | null
    | { kind: 'workspace'; opts: Omit<CreateWorkspaceOpts, 'name'> }
    | { kind: 'session'; cwd: string; adapterId: string }
  >(null);
  const [namingValue, setNamingValue] = useState('');
  const [autoNameChecked, setAutoNameChecked] = useState(false);
  const namingInputRef = useRef<HTMLInputElement>(null);
  const newWorkspacePlusRef = useRef<PlusIconHandle>(null);
  const newTeamPlusRef = useRef<PlusIconHandle>(null);
  const addProjectFolderRef = useRef<FolderPlusIconHandle>(null);
  const branchShuffleRef = useRef<RefreshCwIconHandle>(null);
  const wsAddProjectLinkIconRef = useRef<PlusIconHandle>(null);
  const namingShuffleRef = useRef<RefreshCwIconHandle>(null);
  const browseProjectFolderRef = useRef<FolderOpenIconHandle>(null);
  const browseWsComposeFolderRef = useRef<FolderOpenIconHandle>(null);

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

  const toggleSetMember = (set: Set<string>, id: string): Set<string> => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  };

  const branchInUse =
    branch.trim() !== '' &&
    workspaces.some((w) => w.repoPath === repoPath.trim() && w.branch === branch.trim());

  // The repo's real branches for the base-branch `Select`, plus the current
  // `baseBranch` if it isn't among them — covers the branch-off case (base
  // locked to a parent workspace's branch, which may not be in the fetched
  // list) and any value carried over before `branches` refetches, so the
  // trigger always has a matching option to render.
  const trimmedBaseBranch = baseBranch.trim();
  const baseBranchOptions =
    trimmedBaseBranch !== '' && !branches.includes(trimmedBaseBranch)
      ? [trimmedBaseBranch, ...branches]
      : branches;

  const notTauriHintRef = useLocaleFade<HTMLParagraphElement>();
  const languageLabelRef = useLocaleFade<HTMLSpanElement>();
  const statusLabelRef = useLocaleFade<HTMLSpanElement>();
  const statusPortRef = useLocaleFade<HTMLSpanElement>();

  // Debounced base-branch lookup as the selected project changes. The
  // debounce is no longer strictly needed now that `repoPath` is set by a
  // discrete selection instead of free typing, but it's harmless to keep —
  // smaller diff, same behavior as before.
  useEffect(() => {
    if (!newWorkspaceDialogOpen || !repoPath.trim()) return;
    const timer = setTimeout(() => props.onFetchBranches(repoPath.trim()), 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newWorkspaceDialogOpen, repoPath]);

  // Resolve the setup-script preview for the chosen repo (same debounce as
  // the branch lookup). Trust is per-repo, so a repo change resets the
  // "trust & run committed scripts" checkbox back to off.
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
   * leaves step 1's picker for the user to choose. */
  const openNewWorkspaceDialog = () => {
    setBranchOffParent(null);
    setWsComposeOpen(projects.length === 0);
    setBranch(defaultBranchName());
    // Seed the base branch from the global default-base-branch setting (if
    // configured) rather than always the empty "current branch" state, so
    // the form reflects what's set in Settings > Git.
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

  const finishCreateWorkspace = async (opts: Omit<CreateWorkspaceOpts, 'name'>, name: string) => {
    setSubmitting(true);
    const result = await props.onCreateWorkspace({ ...opts, name });
    setSubmitting(false);
    // Only clear/close on success — on failure (e.g. not_a_repo, or the
    // daemon rejecting the path for some other reason) the dialog stays open
    // with the entered values so the error is visible and fixable, instead
    // of silently closing and looking like nothing happened.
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
              {workspaceSessions.map((session) => {
                // Plain closure var, not `useRef` — runs per session inside
                // a loop, so a hook here would break the rules of hooks.
                let removeSessionIconHandle: XIconHandle | null = null;
                let copyAttachIconHandle: CopyIconHandle | null = null;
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
                        railClass(session.status === 'running'),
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
              })}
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
                {children.map((child) => renderWorkspaceNode(child, depth + 1))}
              </SidebarMenuSub>
            ) : null}
          </CollapsibleContent>
        </Collapsible>
      </SidebarMenuItem>
    );
  };

  // ---- Times tab (TEAM-06/09) ----------------------------------------------
  // A member IS a session with team metadata — everything live about it
  // (running/exited, exit code) is read off the session list via `sessionId`,
  // never duplicated on the team record.
  const sessionById = new Map(sessions.map((s) => [s.id, s]));
  const activeTeams = teams.filter((team) => team.status === 'active');
  /** The Times tab badge count — total members across *active* teams (ended
   * teams still list, but their members no longer demand attention). */
  const teamMemberCount = activeTeams.reduce((n, team) => n + team.members.length, 0);
  /** Red-badge condition: any active-team member whose session exited with a
   * non-zero code, or that never came up at all (`failed-to-start`). A tab
   * that hides state must surface it — see the prototype's attention badge. */
  const teamNeedsAttention = activeTeams.some((team) =>
    team.members.some((member) => {
      if (member.spawnStatus === 'failed-to-start') return true;
      const exitCode = sessionById.get(member.sessionId)?.exitCode ?? null;
      return exitCode !== null && exitCode !== 0;
    }),
  );

  const renderTeamMemberRow = (member: TeamMemberInfo) => {
    const session = sessionById.get(member.sessionId);
    const running = session?.status === 'running';
    const exitCode = session?.exitCode ?? null;
    const failed = member.spawnStatus === 'failed-to-start' || (exitCode !== null && exitCode !== 0);
    // Clicking a member opens it as a normal terminal session — the whole
    // existing select/attach/replay flow, nothing team-specific. A member
    // whose session is gone (removed) has nothing to open.
    const memberSelected = session !== undefined && selectedId === session.id;
    const RoleIcon = TEAM_ROLE_ICONS[member.role];
    return (
      <SidebarMenuSubItem key={member.id}>
        <div
          role="button"
          tabIndex={0}
          className={cn(
            'group/row flex items-center gap-[5px] rounded-sm border px-2 py-1 text-[12.5px]',
            railClass(running),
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

  const renderTeamNode = (team: TeamInfo) => {
    const ended = team.status === 'ended';
    const isTeamSelected = selectedTeamId === team.id;
    const teamRunning =
      !ended && team.members.some((m) => sessionById.get(m.sessionId)?.status === 'running');
    return (
      // Ended teams stay listed (never auto-deleted, see `TeamInfo.status`),
      // just dimmed as a whole with an explicit "encerrado" tag on the row.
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
          {/* Sessões | Times — each mode gets the sidebar's full height
            * instead of fighting for it (prototype 0-journey.html). The cost
            * of a tab is hidden state, paid back by the attention badge on
            * the Times trigger: member count, red when any member needs a
            * look, visible from the other tab. */}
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
                      variant={teamNeedsAttention ? 'destructive' : 'secondary'}
                      title={teamNeedsAttention ? t('teams.badge.failed') : undefined}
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
    
                <SidebarMenu>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      data-tour="sidebar.new-workspace"
                      className={navItemBase}
                      onClick={openNewWorkspaceDialog}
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
                      onClick={() => setAddProjectDialogOpen(true)}
                      onMouseEnter={() => addProjectFolderRef.current?.startAnimation()}
                      onMouseLeave={() => addProjectFolderRef.current?.stopAnimation()}
                    >
                      <FolderPlusIcon ref={addProjectFolderRef} size={14} className="flex-none" />
                      <span className={navItemLabelClass}>{t('workspace.project.add')}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                </SidebarMenu>
    
                <SidebarSeparator className="my-2" />
                <SidebarGroupLabel className="gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-dim">
                  <FolderIcon size={12} className="flex-none opacity-60" />
                  <span>{t('workspace.projects.label')}</span>
                </SidebarGroupLabel>
    
                <SidebarMenu data-tour="sidebar.session-list" className="min-h-0 flex-1 overflow-y-auto border-l border-border pl-[5px]">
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
            </TabsContent>

            <TabsContent value="teams" className="flex min-h-0 flex-col">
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
                          {/* A disabled button swallows pointer events, so the
                            * tooltip anchors on this wrapper span instead —
                            * TEAM-09 wants the *reason* visible, not just an
                            * inert disabled state. */}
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
                        // Also disabled while `backend` is still unknown
                        // (`null`, pre-`hello`) — no tooltip then: there is
                        // no reason to explain yet, just no daemon answer.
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
            </TabsContent>
          </Tabs>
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

          <Button
            type="button"
            data-tour="sidebar.settings"
            variant="ghost"
            className="w-full justify-start gap-2"
            onClick={() => setSettingsOpen(true)}
          >
            <SettingsIcon size={14} className="flex-none opacity-75" />
            {t('settings.trigger')}
          </Button>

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

          {contextPeak ? (
            <Collapsible className="rounded-md border border-border bg-muted">
              {/* Collapsed: summary of the hottest session. Expanded: every
               * session reporting context, each clickable to open it. */}
              <CollapsibleTrigger asChild>
                <button
                  type="button"
                  title={t('sidebar.usage.aggregateTooltip', { count: String(contextUsage.length) })}
                  className="group/ctx flex w-full items-center gap-2 px-2 py-[6px] text-left"
                >
                  <span className="flex-none text-[10px] font-semibold uppercase tracking-[0.06em] text-dim">ctx</span>
                  <span className="flex h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-card">
                    <span
                      className={cn('h-full rounded-full transition-[width]', ctxBarColor(contextPeak.pct))}
                      style={{ width: `${Math.min(100, Math.max(0, contextPeak.pct))}%` }}
                    />
                  </span>
                  <span className={cn('flex-none font-mono text-[11px] font-semibold tabular-nums', ctxTextColor(contextPeak.pct))}>
                    {contextPeak.pct}%
                  </span>
                  {contextUsage.length > 1 ? (
                    <span className="flex-none rounded-full border border-border px-1.5 py-px font-mono text-[10px] text-muted-foreground">
                      {contextUsage.length}
                    </span>
                  ) : null}
                  <ChevronDown
                    size={13}
                    className="flex-none text-dim transition-transform duration-150 group-data-[state=open]/ctx:rotate-180"
                  />
                </button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="flex flex-col gap-2 border-t border-border p-1.5">
                  {rateLimits.length ? (
                    <div>
                      <div className="px-1 pb-1 text-[9.5px] font-semibold uppercase tracking-[0.07em] text-dim">
                        {t('sidebar.usage.planLabel')}
                      </div>
                      <div className="flex flex-col gap-1.5">
                        {rateLimits.map((rl) => {
                          const kind = rateLimitKind(rl.key);
                          const label =
                            kind === 'other' ? rl.key.replace(/_/g, ' ') : t(`sidebar.usage.limit.${kind}`);
                          const reset = formatReset(rl.reset);
                          return (
                            <div key={rl.key} className="flex items-center gap-2">
                              <div className="w-[104px] flex-none">
                                <div className="truncate text-[11px] leading-tight text-foreground" title={label}>
                                  {label}
                                </div>
                                {reset ? <div className="truncate text-[9px] leading-tight text-dim">{reset}</div> : null}
                              </div>
                              <span className="flex h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-card">
                                <span
                                  className={cn('h-full rounded-full', ctxBarColor(rl.pct))}
                                  style={{ width: `${Math.min(100, Math.max(0, rl.pct))}%` }}
                                />
                              </span>
                              <span
                                className={cn(
                                  'w-8 flex-none text-right font-mono text-[10.5px] font-semibold tabular-nums',
                                  ctxTextColor(rl.pct),
                                )}
                              >
                                {rl.pct}%
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}

                  <div>
                    <div className="px-1 pb-1 text-[9.5px] font-semibold uppercase tracking-[0.07em] text-dim">
                      {t('sidebar.usage.sessionsLabel')}
                    </div>
                    <ul className="flex flex-col gap-px">
                      {contextUsage.map(({ session, pct }) => (
                        <li key={session.id}>
                          <button
                            type="button"
                            onClick={() => props.onSelect(session.id)}
                            className="flex w-full items-center gap-2 rounded-sm px-1.5 py-1 text-left transition-colors duration-[120ms] ease hover:bg-sidebar-accent"
                          >
                            <UsageRing pct={pct} size={12} />
                            <span className="min-w-0 flex-1 truncate text-[11.5px] text-foreground">{session.title}</span>
                            <span
                              className={cn(
                                'flex-none font-mono text-[10.5px] font-semibold tabular-nums',
                                ctxTextColor(pct),
                              )}
                            >
                              {pct}%
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </CollapsibleContent>
            </Collapsible>
          ) : null}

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

      <SettingsPanel
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        settings={settings}
        adapters={adapters}
        isTauri={isTauri}
        onUpdateSettings={onUpdateSettings}
      />

      <Dialog open={addProjectDialogOpen} onOpenChange={setAddProjectDialogOpen}>
        <DialogContent className="sm:max-w-md" onOpenAutoFocus={(e) => e.preventDefault()}>
          <DialogHeader>
            <div className="flex items-start gap-3">
              <span className={dialogIconBadgeSecondaryClass}>
                <FolderPlusIcon size={15} />
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-1 pt-0.5">
                <DialogTitle>{t('workspace.project.add')}</DialogTitle>
                <DialogDescription>{t('workspace.project.dialog.subtitle')}</DialogDescription>
              </div>
            </div>
          </DialogHeader>

          {lastError && lastErrorCode !== 'not_a_repo' ? (
            <p className={dialogErrorBannerClass}>{errorContent}</p>
          ) : null}

          <form className="flex flex-col gap-3" onSubmit={submitAddProject}>
            <div className={fieldClass}>
              <Input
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
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                className="flex-1 sm:flex-none"
                onClick={() => setAddProjectDialogOpen(false)}
              >
                {t('workspace.form.cancel')}
              </Button>
              <Button type="submit" className="flex-1 sm:flex-none" disabled={!newProjectPath.trim()}>
                {t('workspace.project.submit')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={newWorkspaceDialogOpen}
        onOpenChange={(open) => {
          if (!open) closeNewWorkspaceDialog();
        }}
      >
        <DialogContent
          className="sm:max-w-md"
          onOpenAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={ignoreComboboxOutsideInteraction}
        >
          <DialogHeader>
            <div className="flex items-start gap-3">
              <span className={dialogIconBadgePrimaryClass}>
                <GitBranchIcon size={15} />
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-1 pt-0.5">
                <DialogTitle>{t('workspace.new.action')}</DialogTitle>
                <DialogDescription>{t('workspace.new.dialog.subtitle')}</DialogDescription>
              </div>
            </div>
          </DialogHeader>

          {lastError && lastErrorCode !== 'not_a_repo' ? (
            <p className={dialogErrorBannerClass}>{errorContent}</p>
          ) : null}

          {/* Deliberately NOT a shared scrolling wrapper around step 2 — the
           * base-branch Select's floating popup is portaled outside this
           * tree, and nesting it inside a scrollable ancestor risks the
           * popup's position going stale relative to that scroll container.
           * Only the project list (the one part that can genuinely grow long)
           * gets its own bounded, scrollable box below.
           *
           * `min-w-0` here is load-bearing, not decorative: `DialogContent`
           * is `display: grid`, and a grid item defaults to `min-width:
           * auto` same as a flex item — an unbreakable string anywhere deep
           * inside (a long repo path, say) can force THIS whole grid item
           * wider than the dialog's own `max-w-md`, and every flex-col
           * sibling below (project rows, the base-branch combobox, the
           * adapter picker) stretches to match that now-too-wide box. */}
          <div className="flex min-w-0 flex-col gap-4">
            {/* Step 1 — choose a project. Shown for every entry point EXCEPT
              * "branch off an existing workspace" (`branchOffParent`), where
              * the project is implied by the parent and re-picking it would
              * be meaningless. With a single project it renders as one
              * pre-selected card, so the user always sees which project the
              * workspace lands in. `min-w-0` here (and on the scroll box and
              * every card) is load-bearing: `DialogContent` is `display:
              * grid`, whose items default to `min-width: auto`, so a long
              * unbreakable repo path could otherwise force this whole column
              * wider than the dialog's `max-w-md` and drag every field with
              * it. */}
            {branchOffParent === null ? (
              <div className="flex min-w-0 flex-col gap-2">
                <StepLabel num={1}>{t('workspace.form.step.chooseProject')}</StepLabel>
                {wsComposeOpen ? (
                  <form
                    className="flex min-w-0 flex-col gap-2.5 rounded-md border border-dashed border-border bg-muted/40 p-2.5"
                    onSubmit={submitWsCompose}
                  >
                    {projects.length > 0 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        className="h-auto self-start gap-1 p-0 text-[11.5px] text-muted-foreground hover:bg-transparent hover:text-foreground"
                        onClick={() => setWsComposeOpen(false)}
                      >
                        <ChevronLeftIcon size={12} />
                        {t('workspace.form.backToProjects')}
                      </Button>
                    ) : null}
                    <div className="flex min-w-0 flex-col gap-1.5">
                      <Label htmlFor="ws-compose-path" className={fieldLabelClass}>
                        {t('workspace.form.repoPath.label')}
                      </Label>
                      <div className={fieldClass}>
                        <Input
                          id="ws-compose-path"
                          className={cn(fieldInputClass, 'font-mono')}
                          value={wsNewProjectPath}
                          onChange={(e) => setWsNewProjectPath(e.target.value)}
                          placeholder={t('workspace.form.repoPath.placeholder')}
                          spellCheck={false}
                        />
                        {isTauri ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="icon-sm"
                            className={fieldBrowseBtnClass}
                            title={t('workspace.form.browse')}
                            onClick={browseWsComposePath}
                            onMouseEnter={() => browseWsComposeFolderRef.current?.startAnimation()}
                            onMouseLeave={() => browseWsComposeFolderRef.current?.stopAnimation()}
                          >
                            <FolderOpenIcon ref={browseWsComposeFolderRef} size={14} />
                          </Button>
                        ) : null}
                      </div>
                    </div>
                    <div className="flex justify-end gap-1.5">
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() =>
                          projects.length > 0 ? setWsComposeOpen(false) : closeNewWorkspaceDialog()
                        }
                      >
                        {t('workspace.form.cancel')}
                      </Button>
                      <Button type="submit" disabled={!wsNewProjectPath.trim()}>
                        {t('workspace.project.submit')}
                      </Button>
                    </div>
                  </form>
                ) : (
                  <>
                    <div className="flex max-h-[30vh] min-w-0 flex-col gap-1.5 overflow-y-auto">
                      {projects.map((project) => {
                        const selected = repoPath.trim() === project.repoPath;
                        return (
                          <button
                            key={project.id}
                            type="button"
                            className={projectRadioCardClass(selected)}
                            onClick={() => setRepoPath(project.repoPath)}
                          >
                            <span className={radioDotClass(selected)}>
                              {selected ? <span className="size-[7px] rounded-full bg-foreground" /> : null}
                            </span>
                            <span className="flex min-w-0 flex-col gap-0.5">
                              <span className="truncate text-[12.5px] font-medium text-foreground">
                                {project.name}
                              </span>
                              <span
                                className="truncate font-mono text-[11px] text-muted-foreground"
                                title={project.repoPath}
                              >
                                {project.repoPath}
                              </span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      className="h-auto self-start gap-1.5 p-0 text-xs font-medium text-muted-foreground hover:bg-transparent hover:text-foreground"
                      onClick={() => setWsComposeOpen(true)}
                      onMouseEnter={() => wsAddProjectLinkIconRef.current?.startAnimation()}
                      onMouseLeave={() => wsAddProjectLinkIconRef.current?.stopAnimation()}
                    >
                      <PlusIcon ref={wsAddProjectLinkIconRef} size={13} className="flex-none" />
                      {t('workspace.form.addProjectLink')}
                    </Button>
                  </>
                )}
              </div>
            ) : null}

            {/* Step 2 — configure the workspace. Only once a project is
              * settled (`repoPath` set) and the inline add-project form isn't
              * taking over step 1. */}
            {repoPath.trim() !== '' && !wsComposeOpen ? (
              <form className="flex min-w-0 flex-col gap-3.5" onSubmit={submitCreate}>
                <StepLabel num={branchOffParent === null ? 2 : 1}>
                  {t('workspace.form.step.configure')}
                </StepLabel>

                {branchOffParent ? (
                  <p className={cn(hintClass, 'mx-0 mt-0 rounded-sm border border-border bg-card px-2 py-1.5')}>
                    {t('workspace.form.branchingFrom', { branch: branchOffParent.branch })}
                  </p>
                ) : null}

                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label htmlFor="ws-branch-name" className={fieldLabelClass}>
                    {t('workspace.form.branch.label')}
                  </Label>
                  <div className={fieldClass}>
                    <Input
                      id="ws-branch-name"
                      className={cn(fieldInputClass, 'font-mono')}
                      value={branch}
                      onChange={(e) => setBranch(e.target.value)}
                      placeholder={t('workspace.form.branch.placeholder')}
                      spellCheck={false}
                    />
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
                  <p className={cn(hintClass, 'mx-0')}>{t('workspace.form.branch.newOnlyHint')}</p>
                  {branchInUse ? (
                    <p className={cn(hintClass, 'mx-0')}>{t('workspace.form.branchInUse')}</p>
                  ) : null}
                </div>

                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label className={fieldLabelClass}>{t('workspace.form.baseBranch.label')}</Label>
                  <Select
                    // Empty value (no explicit base) shows the placeholder,
                    // not a listed option — the daemon then resolves it to
                    // the global default or the repo's current branch (see
                    // `WorkspaceManager.create`). The dropdown lists only
                    // real branches.
                    value={trimmedBaseBranch}
                    onValueChange={setBaseBranch}
                    disabled={branchOffParent !== null}
                  >
                    <SelectTrigger
                      size="sm"
                      className="w-full bg-muted text-[12.5px] dark:bg-muted"
                      aria-label={t('workspace.form.baseBranch.label')}
                    >
                      <SelectValue placeholder={t('workspace.form.baseBranch.placeholder')} />
                    </SelectTrigger>
                    <SelectContent>
                      {baseBranchOptions.map((item) => (
                        <SelectItem key={item} value={item}>
                          {item}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className={cn(hintClass, 'mx-0')}>
                    {branchOffParent
                      ? t('workspace.form.baseBranchLocked')
                      : t('workspace.form.baseBranch.hint')}
                  </p>
                </div>

                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label className={fieldLabelClass}>{t('workspace.form.adapter.label')}</Label>
                  <div className="grid grid-cols-2 gap-2">
                    {adapters.map((adapter) => {
                      const Icon = adapterIcon(adapter.id);
                      const selected = adapter.id === adapterId;
                      return (
                        <Button
                          key={adapter.id}
                          type="button"
                          variant="outline"
                          disabled={!adapter.available}
                          title={adapter.label}
                          onClick={() => setAdapterId(adapter.id)}
                          className={cn(
                            'h-auto min-w-0 justify-center gap-2 py-2.5 text-[12.5px]',
                            selected && 'border-foreground bg-card dark:bg-card',
                          )}
                        >
                          <Icon
                            size={14}
                            className={cn('flex-none', selected ? 'text-foreground' : 'text-muted-foreground')}
                          />
                          <span className="truncate">{adapter.label}</span>
                        </Button>
                      );
                    })}
                  </div>
                </div>

                {props.setupPreview.scripts.length > 0 || props.setupPreview.hasUntrustedCommitted ? (
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label className={fieldLabelClass}>{t('workspace.form.setup.label')}</Label>
                    {props.setupPreview.scripts.length > 0 ? (
                      <ul className="flex min-w-0 list-none flex-col gap-1 rounded-sm border border-border bg-card p-2">
                        {props.setupPreview.scripts.map((s) => (
                          <li key={s.path} className="flex min-w-0 items-center gap-2">
                            <span className="flex-none rounded-sm bg-muted px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                              {t(`workspace.form.setup.source.${s.source}`)}
                            </span>
                            <span className="truncate font-mono text-[11px]" title={s.path}>
                              {s.path}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {props.setupPreview.hasUntrustedCommitted ? (
                      <Label className="flex cursor-pointer items-start gap-2 rounded-sm border border-border bg-card p-2 text-[12px] font-normal text-muted-foreground">
                        <Checkbox
                          className="mt-0.5"
                          checked={trustSetup}
                          onCheckedChange={(checked) => setTrustSetup(checked === true)}
                        />
                        <span className="min-w-0">{t('workspace.form.setup.trust')}</span>
                      </Label>
                    ) : null}
                    <p className={cn(hintClass, 'mx-0')}>{t('workspace.form.setup.hint')}</p>
                  </div>
                ) : null}

                {lastErrorCode === 'not_a_repo' ? (
                  <div className="flex flex-col gap-1.5 rounded-sm border border-border bg-card p-2">
                    <p className="m-0 text-xs text-muted-foreground">{t('workspace.form.notARepo')}</p>
                    <Button type="button" onClick={() => props.onInitRepo(repoPath.trim())}>
                      {t('workspace.form.initRepo')}
                    </Button>
                  </div>
                ) : null}

                <DialogFooter>
                  <Button
                    type="button"
                    variant="ghost"
                    className="flex-1 sm:flex-none"
                    onClick={closeNewWorkspaceDialog}
                  >
                    {t('workspace.form.cancel')}
                  </Button>
                  <Button
                    type="submit"
                    className="flex-1 sm:flex-none"
                    disabled={!repoPath.trim() || !branch.trim() || !adapterId || branchInUse || submitting}
                  >
                    {submitting ? t('workspace.form.submitting') : t('workspace.form.submit')}
                  </Button>
                </DialogFooter>
              </form>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>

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
            <Input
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
            <Button type="button" variant="ghost" className="flex-1" onClick={() => setPendingCreate(null)}>
              {t('workspace.form.cancel')}
            </Button>
            <Button type="button" className="flex-1" onClick={confirmNaming}>
              {t('session.naming.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Per-project setup scripts editor — arbitrary paths (files or dirs)
        * that run for every workspace created under this project, in addition
        * to the global list and any committed `.moide/setup*` scripts. */}
      <Dialog
        open={setupProject !== null}
        onOpenChange={(open) => {
          if (!open) setSetupProject(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('workspace.project.setup')}</DialogTitle>
            <DialogDescription>
              {t('workspace.project.setupDescription', { name: setupProject?.name ?? '' })}
            </DialogDescription>
          </DialogHeader>
          <div className="flex min-w-0 flex-col gap-2">
            {setupDraft.map((value, i) => (
              <div key={i} className="flex min-w-0 items-center gap-1.5">
                <Input
                  className="font-mono text-[12.5px]"
                  value={value}
                  placeholder={t('workspace.project.setupPlaceholder')}
                  spellCheck={false}
                  onChange={(e) =>
                    setSetupDraft((prev) => prev.map((v, j) => (j === i ? e.target.value : v)))
                  }
                />
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  title={t('workspace.project.setupRemove')}
                  onClick={() =>
                    setSetupDraft((prev) =>
                      prev.length > 1 ? prev.filter((_, j) => j !== i) : [''],
                    )
                  }
                >
                  <XIcon size={13} />
                </Button>
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start gap-1.5"
              onClick={() => setSetupDraft((prev) => [...prev, ''])}
            >
              <PlusIcon size={13} />
              {t('workspace.project.setupAdd')}
            </Button>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              className="flex-1 sm:flex-none"
              onClick={() => setSetupProject(null)}
            >
              {t('workspace.form.cancel')}
            </Button>
            <Button type="button" className="flex-1 sm:flex-none" onClick={saveProjectSetup}>
              {t('workspace.project.setupSave')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
