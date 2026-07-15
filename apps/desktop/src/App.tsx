import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AdapterInfo,
  AppSettings,
  ProjectInfo,
  SessionInfo,
  SetupScript,
  TeamInfo,
  TeamRole,
  WorkspaceInfo,
} from '@moide/protocol';
import { DEFAULT_CONTEXT_INDICATOR_FIELDS } from '@moide/protocol';
import {
  Sidebar,
  type CreateWorkspaceOpts,
  type CreateWorkspaceResult,
} from './components/Sidebar';
import { SidebarProvider } from './components/ui/sidebar';
import { TeamRoster } from './components/TeamRoster';
import { TeamWizard } from './components/TeamWizard';
import { TooltipProvider } from './components/ui/tooltip';
import { PaneView, type DropZone } from './components/PaneView';
import { TitleBar } from './components/TitleBar';
import { DaemonClient, isTauriEnv, type ConnState } from './lib/daemon';
import { intentionallyKilledSessions } from './lib/killed-sessions';
import {
  ROOT_PANE_ID,
  assignSession,
  clearSessionFromTree,
  closePane,
  collectVisibleSessionIds,
  createRootPane,
  findPane,
  findPaneForSession,
  firstLeafId,
  splitPane,
  updateSizes,
  type PaneNode,
} from './lib/pane-tree';
import { useI18n } from './i18n/I18nProvider';
import { shellSingleQuote } from './lib/utils';
import { TourProvider, TourOverlay, WelcomeDialog, tours } from './tours';
import type { TourActions } from './tours';

/** Files bigger than this are rejected before ever reading their bytes —
 * matches `MAX_DROP_FILE_BYTES` in the daemon's `SessionManager.dropFile`,
 * which is the actual enforced limit; this is just an early, friendlier
 * rejection so a huge file doesn't get base64-encoded and shipped over the
 * WS connection only to bounce. */
const MAX_DROP_FILE_BYTES = 25 * 1024 * 1024;

/** `btoa` needs a binary string, and spreading a large `Uint8Array` into
 * `String.fromCharCode` blows the call stack — chunked to stay safe up to
 * `MAX_DROP_FILE_BYTES`. */
function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/** Wizard-side inputs for `team.create` — mirrors the wire message's
 * `members` entries 1:1 (see `ClientMessage` in `@moide/protocol`). */
export interface CreateTeamMemberOpts {
  name: string;
  role: TeamRole;
  /** Front/task text delivered as the member's first message after spawn —
   * omitted when the wizard left it blank. */
  front?: string;
}

export interface CreateTeamOpts {
  name: string;
  repoPath: string;
  baseBranch: string;
  members: CreateTeamMemberOpts[];
}

/** Same shape as `CreateWorkspaceResult` (the wizard waits on the daemon's
 * actual reply, never closes optimistically), plus `teamId` on success so the
 * wizard can `selectTeam` the team it just created, and `params` on failure
 * (the typed `error`'s interpolation values, e.g. `{{count}}` for
 * `exactly_one_lead`) so the wizard renders translated copy. */
export interface CreateTeamResult {
  ok: boolean;
  teamId?: string;
  code?: string;
  message?: string;
  params?: Record<string, string>;
}

/** Replace-or-append by id. `team.updated` can legitimately arrive for a team
 * this client has never seen — on partial creation failure the daemon sends
 * NO `team.created`, only `team.updated` broadcasts as members come up plus a
 * typed `error` — so both team handlers must insert, not just map. */
function upsertTeam(prev: TeamInfo[], team: TeamInfo): TeamInfo[] {
  return prev.some((t) => t.id === team.id)
    ? prev.map((t) => (t.id === team.id ? team : t))
    : [...prev, team];
}

export default function App() {
  const client = useMemo(() => new DaemonClient(), []);
  /** Resolves the promise `createWorkspace()` returned for a given
   * requestId once the daemon actually replies (success or error) — the
   * create-workspace form waits on this instead of closing/clearing
   * optimistically the moment the WS message is sent. */
  const pendingCreates = useRef(new Map<string, (result: CreateWorkspaceResult) => void>());
  /** Same pattern as `pendingCreates`, for `dropFilesOnSession`'s round trip
   * to the daemon-assigned temp path — resolves to `null` on failure (the
   * `error` case below already populates `lastError`/`lastErrorCode` for
   * that, same as every other daemon error). */
  const pendingDropFiles = useRef(new Map<string, (path: string | null) => void>());
  /** Same pattern as `pendingCreates`, for the team wizard's `team.create`
   * round trip — resolved by `team.created` (success) or a typed `error`
   * carrying the same requestId (validation / partial-failure cases). */
  const pendingTeamCreates = useRef(new Map<string, (result: CreateTeamResult) => void>());
  const { t } = useI18n();

  const [connState, setConnState] = useState<ConnState>('connecting');
  const [adapters, setAdapters] = useState<AdapterInfo[]>([]);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [workspaces, setWorkspaces] = useState<WorkspaceInfo[]>([]);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [teams, setTeams] = useState<TeamInfo[]>([]);
  /** Which session backend the daemon booted with (from `hello`) — teams are
   * tmux-only (spec TEAM-09), so the Times UI gates creation on this. `null`
   * until the first `hello` arrives. */
  const [backend, setBackend] = useState<'pty' | 'tmux' | null>(null);
  /** The team whose roster the main area shows — parallel to the session
   * selection (which stays derived from pane-tree focus, see `selectedId`
   * below) because a team selection has no pane to derive from. Non-null wins:
   * the roster replaces the pane view; picking a session clears it back to
   * terminals. Always `null` on non-team paths, so they are untouched. */
  const [selectedTeamId, setSelectedTeamId] = useState<string | null>(null);
  /** Whether the team-creation wizard dialog is showing — opened by the
   * sidebar's "Novo time" (already gated there on the tmux backend). */
  const [teamWizardOpen, setTeamWizardOpen] = useState(false);
  const [paneTree, setPaneTree] = useState<PaneNode>(() => createRootPane());
  const [focusedPaneId, setFocusedPaneIdState] = useState(ROOT_PANE_ID);
  /** Mirrors `focusedPaneId` for the WS message handler below, which is
   * registered once per `client` instance (see its `[client]` deps) and
   * would otherwise always see the `focusedPaneId` from that first render
   * — a stale closure, not the pane actually focused at message time. */
  const focusedPaneIdRef = useRef(focusedPaneId);
  const setFocusedPaneId = (paneId: string) => {
    focusedPaneIdRef.current = paneId;
    setFocusedPaneIdState(paneId);
  };
  const [lastError, setLastError] = useState<string | null>(null);
  const [lastErrorCode, setLastErrorCode] = useState<string | null>(null);
  /** Raw interpolation values for `lastErrorCode`'s translated copy — kept
   * separate from a pre-translated string so the banner can re-translate
   * itself if the user switches language while it's still showing, instead
   * of freezing in whatever locale was active when the error arrived. */
  const [lastErrorParams, setLastErrorParams] = useState<Record<string, string> | undefined>(
    undefined,
  );
  const [branches, setBranches] = useState<string[]>([]);
  /** Resolved setup scripts for the repo currently typed in the create
   * dialog — populated by `setup.resolve`'s reply, shown as a transparency
   * list + trust checkbox before the workspace is created. */
  const [setupPreview, setSetupPreview] = useState<{
    scripts: SetupScript[];
    hasUntrustedCommitted: boolean;
  }>({ scripts: [], hasUntrustedCommitted: false });
  const [settings, setSettings] = useState<AppSettings>({
    git: {
      defaultBaseBranch: null,
      deleteBranchOnRemove: false,
      defaultRemote: null,
      worktreesDir: null,
      autoSyncIntervalMinutes: null,
    },
    adapterLaunchOptions: {},
    worktreeSetup: [],
    setupTrust: {},
    onboarding: { completedTours: {} },
    contextIndicator: { enabled: false, fields: DEFAULT_CONTEXT_INDICATOR_FIELDS },
    backendPreference: 'auto',
  });
  /** Tour completions applied locally, kept so a completion that never reached
   * the daemon (socket down at the time) can be re-sent on the next `hello`
   * instead of being reverted to the server's older copy. */
  const locallyCompletedTours = useRef<Record<string, number>>({});

  const refreshWorkspaces = () => {
    client.send({ type: 'workspace.list', requestId: crypto.randomUUID() });
  };

  const refreshTeams = () => {
    client.send({ type: 'team.list', requestId: crypto.randomUUID() });
  };

  useEffect(() => {
    const offState = client.onState(setConnState);
    const offMessage = client.onMessage((msg) => {
      switch (msg.type) {
        case 'hello':
          setAdapters(msg.adapters);
          setSessions(msg.sessions);
          setWorkspaces(msg.workspaces);
          setProjects(msg.projects);
          setSettings(msg.settings);
          setBackend(msg.backend);
          // Re-apply tour completions the daemon never received (e.g. the tour
          // was finished while the socket was down) — otherwise this `hello`
          // would silently revert them to the server's older copy.
          {
            const serverDone = msg.settings.onboarding.completedTours;
            const local = locallyCompletedTours.current;
            const merged = { ...serverDone };
            let changed = false;
            for (const [id, version] of Object.entries(local)) {
              if ((serverDone[id] ?? -1) < version) {
                merged[id] = version;
                changed = true;
              }
            }
            if (changed) {
              client.send({
                type: 'settings.update',
                settings: { ...msg.settings, onboarding: { completedTours: merged } },
              });
            }
          }
          refreshWorkspaces();
          // Teams aren't in `hello` — fetched on every (re)connect, same as
          // the `workspace.list` refresh above.
          refreshTeams();
          break;
        case 'session.updated':
          setSessions((prev) => prev.map((s) => (s.id === msg.session.id ? msg.session : s)));
          break;
        case 'session.exit':
          // A clean exit (code 0) closes the session right away instead of
          // leaving a dead pane behind — only a non-zero/unknown exit code
          // is worth keeping around for the user to inspect.
          if (msg.exitCode === 0) {
            client.send({ type: 'session.remove', sessionId: msg.sessionId });
          } else {
            setSessions((prev) =>
              prev.map((s) =>
                s.id === msg.sessionId ? { ...s, status: 'exited', exitCode: msg.exitCode } : s,
              ),
            );
          }
          break;
        case 'session.removed':
          setSessions((prev) => prev.filter((s) => s.id !== msg.sessionId));
          setPaneTree((prev) => clearSessionFromTree(prev, msg.sessionId));
          break;
        case 'workspace.created': {
          setWorkspaces((prev) => [...prev, msg.workspace]);
          setSessions((prev) => [...prev, msg.session]);
          setPaneTree((prev) => assignSession(prev, focusedPaneIdRef.current, msg.session.id));
          const resolve = pendingCreates.current.get(msg.requestId);
          if (resolve) {
            pendingCreates.current.delete(msg.requestId);
            resolve({ ok: true });
          }
          break;
        }
        case 'session.created':
          setSessions((prev) => [...prev, msg.session]);
          setPaneTree((prev) => assignSession(prev, focusedPaneIdRef.current, msg.session.id));
          break;
        case 'session.dropFile.result': {
          const resolve = pendingDropFiles.current.get(msg.requestId);
          if (resolve) {
            pendingDropFiles.current.delete(msg.requestId);
            resolve(msg.path);
          }
          break;
        }
        case 'workspace.updated':
          setWorkspaces((prev) =>
            prev.map((w) => (w.id === msg.workspace.id ? msg.workspace : w)),
          );
          break;
        case 'workspace.removed':
          setWorkspaces((prev) => prev.filter((w) => w.id !== msg.workspaceId));
          break;
        case 'workspace.list.result':
          setWorkspaces(msg.workspaces);
          break;
        case 'workspace.branches.result':
          setBranches(msg.branches);
          break;
        case 'setup.resolved':
          setSetupPreview({ scripts: msg.scripts, hasUntrustedCommitted: msg.hasUntrustedCommitted });
          break;
        case 'workspace.initRepo.result':
          setLastError(null);
          setLastErrorCode(null);
          break;
        case 'workspace.sync.result':
          if (!msg.ok) {
            setLastError(t('workspace.sync.conflict', { count: msg.conflicts.length }));
          }
          break;
        case 'project.added':
          setProjects((prev) => (prev.some((p) => p.id === msg.project.id) ? prev : [...prev, msg.project]));
          break;
        case 'project.updated':
          setProjects((prev) => prev.map((p) => (p.id === msg.project.id ? msg.project : p)));
          break;
        case 'project.removed':
          setProjects((prev) => prev.filter((p) => p.id !== msg.projectId));
          break;
        case 'team.created': {
          // Upsert, not append — the daemon broadcasts `team.updated` as each
          // member comes up DURING creation, so by the time this direct reply
          // arrives the team is usually already in state.
          setTeams((prev) => upsertTeam(prev, msg.team));
          const resolve = pendingTeamCreates.current.get(msg.requestId);
          if (resolve) {
            pendingTeamCreates.current.delete(msg.requestId);
            resolve({ ok: true, teamId: msg.team.id });
          }
          break;
        }
        case 'team.updated':
          setTeams((prev) => upsertTeam(prev, msg.team));
          break;
        case 'team.list.result':
          setTeams(msg.teams);
          // A reconnect can land on a daemon that no longer knows the selected
          // team (e.g. fresh config dir) — drop the selection rather than
          // leave the main area pointing at a roster that no longer exists.
          setSelectedTeamId((prev) =>
            prev !== null && msg.teams.some((team) => team.id === prev) ? prev : null,
          );
          break;
        case 'settings.updated':
          setSettings(msg.settings);
          break;
        case 'error': {
          // `msg.message` is an English fallback for codes with no
          // translated copy (see `ERROR_TRANSLATION_KEYS` in Sidebar.tsx) —
          // kept raw here, not translated, so the banner re-renders in
          // whatever locale is active right now rather than freezing in
          // whichever one was active when the error arrived.
          setLastError(msg.message);
          setLastErrorCode(msg.code);
          setLastErrorParams(msg.params);
          const resolveCreate = msg.requestId ? pendingCreates.current.get(msg.requestId) : undefined;
          if (resolveCreate && msg.requestId) {
            pendingCreates.current.delete(msg.requestId);
            resolveCreate({ ok: false, code: msg.code, message: msg.message });
          }
          const resolveDropFile = msg.requestId ? pendingDropFiles.current.get(msg.requestId) : undefined;
          if (resolveDropFile && msg.requestId) {
            pendingDropFiles.current.delete(msg.requestId);
            resolveDropFile(null);
          }
          const resolveTeamCreate = msg.requestId
            ? pendingTeamCreates.current.get(msg.requestId)
            : undefined;
          if (resolveTeamCreate && msg.requestId) {
            pendingTeamCreates.current.delete(msg.requestId);
            resolveTeamCreate({
              ok: false,
              code: msg.code,
              message: msg.message,
              params: msg.params,
            });
          }
          break;
        }
      }
    });
    client.start();
    return () => {
      offState();
      offMessage();
      client.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  // Erros somem sozinhos depois de alguns segundos — exceto not_a_repo, that
  // one waits for the user to act on the "initialize it?" prompt instead.
  useEffect(() => {
    if (!lastError || lastErrorCode === 'not_a_repo') return;
    const timer = setTimeout(() => {
      setLastError(null);
      setLastErrorCode(null);
    }, 6000);
    return () => clearTimeout(timer);
  }, [lastError, lastErrorCode]);

  /** Puts a session into whichever pane currently has focus — with no
   * splits (the common case, `focusedPaneId` always `ROOT_PANE_ID`), this
   * is byte-for-byte the old single-pane "select" behavior. If the session
   * is already showing in some *other* pane, jumps focus there instead of
   * assigning it into the focused pane too — otherwise picking an
   * already-open session from the sidebar would silently duplicate it
   * across two panes with no visible sign that's what happened. */
  const selectSession = (sessionId: string) => {
    // Picking a session always returns the main area to the terminals — a
    // no-op (`null` already) on every non-team path.
    setSelectedTeamId(null);
    const existingPaneId = findPaneForSession(paneTree, sessionId);
    if (existingPaneId) {
      setFocusedPaneId(existingPaneId);
    } else {
      setPaneTree((prev) => assignSession(prev, focusedPaneId, sessionId));
    }
    refreshWorkspaces();
  };

  /** Shows `teamId`'s roster in the main area (replacing the pane view) —
   * the pane tree itself is left untouched, so clearing the selection (via
   * `selectSession`) restores the exact terminal layout the user had. */
  const selectTeam = (teamId: string) => {
    setSelectedTeamId(teamId);
  };

  const splitFocusedPane = (paneId: string, orientation: 'horizontal' | 'vertical') => {
    setPaneTree((prev) => splitPane(prev, paneId, orientation, 'after', null));
  };

  const closeFocusedPane = (paneId: string) => {
    const next = closePane(paneTree, paneId);
    setPaneTree(next);
    if (focusedPaneId === paneId) setFocusedPaneId(firstLeafId(next));
  };

  const resizePane = (splitId: string, sizes: [number, number]) => {
    setPaneTree((prev) => updateSizes(prev, splitId, sizes));
  };

  /** A session dragged out of the sidebar and dropped on a pane — `center`
   * just replaces that pane's session, an edge splits it in the matching
   * direction with the dropped session filling the new half. Focus follows
   * the drop so a follow-up sidebar click targets where the user just
   * placed something, not wherever was focused before the drag. */
  const dropSessionOnPane = (paneId: string, sessionId: string, zone: DropZone) => {
    if (zone === 'center') {
      setPaneTree((prev) => assignSession(prev, paneId, sessionId));
      setFocusedPaneId(paneId);
      return;
    }
    const orientation = zone === 'left' || zone === 'right' ? 'horizontal' : 'vertical';
    const position = zone === 'left' || zone === 'top' ? 'before' : 'after';
    const newPaneId = crypto.randomUUID();
    setPaneTree((prev) => splitPane(prev, paneId, orientation, position, sessionId, newPaneId));
    setFocusedPaneId(newPaneId);
  };

  const createWorkspace = (opts: CreateWorkspaceOpts): Promise<CreateWorkspaceResult> => {
    const requestId = crypto.randomUUID();
    const promise = new Promise<CreateWorkspaceResult>((resolve) => {
      pendingCreates.current.set(requestId, resolve);
    });
    client.send({
      type: 'workspace.create',
      requestId,
      repoPath: opts.repoPath,
      branch: opts.branch,
      baseBranch: opts.baseBranch || undefined,
      parentWorkspaceId: opts.parentWorkspaceId,
      adapterId: opts.adapterId,
      name: opts.name,
      trustRepoSetup: opts.trustRepoSetup,
      cols: 80,
      rows: 24,
    });
    return promise;
  };

  /** `team.create` round trip, same contract as `createWorkspace`: the
   * returned promise resolves only when the daemon actually replies —
   * `team.created` (ok, with the new `teamId`) or a typed `error` for this
   * requestId (validation, `teams_require_tmux`, partial spawn failure...).
   * No optimistic state: the team itself lands via `team.updated` /
   * `team.created` handlers above. */
  const createTeam = (opts: CreateTeamOpts): Promise<CreateTeamResult> => {
    const requestId = crypto.randomUUID();
    const promise = new Promise<CreateTeamResult>((resolve) => {
      pendingTeamCreates.current.set(requestId, resolve);
    });
    client.send({
      type: 'team.create',
      requestId,
      name: opts.name,
      repoPath: opts.repoPath,
      baseBranch: opts.baseBranch,
      members: opts.members,
    });
    return promise;
  };

  /** Asks the daemon which setup scripts would run for `repoPath` — the
   * create dialog calls this as the user settles on a repo, and the reply
   * lands in `setupPreview` (see the `setup.resolved` handler). */
  const resolveSetup = (repoPath: string) => {
    client.send({ type: 'setup.resolve', requestId: crypto.randomUUID(), repoPath });
  };

  /** Re-runs a workspace's setup scripts (offered after a setup failure). */
  const runSetup = (workspaceId: string) => {
    client.send({ type: 'workspace.runSetup', requestId: crypto.randomUUID(), workspaceId, cols: 80, rows: 24 });
  };

  /** Replaces a project's per-project setup script paths. */
  const setProjectSetup = (projectId: string, scripts: string[]) => {
    client.send({ type: 'project.setSetup', projectId, scripts });
  };

  /** Adds a session to an existing workspace — just the plain, generic
   * `session.create` message pointed at that workspace's worktree; a
   * workspace can have any number of these at once. */
  const createSession = (cwd: string, adapterId: string, name?: string) => {
    client.send({
      type: 'session.create',
      requestId: crypto.randomUUID(),
      adapterId,
      cwd,
      name,
      cols: 80,
      rows: 24,
    });
  };

  const killSession = (sessionId: string) => {
    // Flag it as a deliberate kill so the Terminal shows a clean "session
    // ended" for the resulting exit instead of the process's raw exit code.
    intentionallyKilledSessions.add(sessionId);
    client.send({ type: 'session.kill', sessionId });
  };

  const removeSession = (sessionId: string) => {
    client.send({ type: 'session.remove', sessionId });
  };

  /** Claude Code has no external rename API — the only way to change a
   * session's name from outside is to literally type `/rename` into its own
   * prompt, same as the user would, so Claude Code's own internal state
   * changes too, not just ours. This is the actual injection boundary, so
   * control characters are stripped here (not just trusted from the caller)
   * — otherwise a stray `\n`/`\r` in `name` would inject extra keystrokes
   * into a live shell beyond the rename itself.
   *
   * A plain shell has no equivalent internal state to keep in sync, so it
   * gets a direct `session.rename` instead of PTY injection — typing an OSC
   * title escape into the prompt was tried and discarded: a themed prompt
   * (oh-my-zsh, starship, powerlevel10k, ...) re-emits its own OSC title on
   * the very next redraw and wins the race a moment later, so the rename
   * silently reverted itself. */
  const renameSession = (sessionId: string, name: string) => {
    // eslint-disable-next-line no-control-regex
    const sanitized = name.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
    if (!sanitized) return;
    const session = sessions.find((s) => s.id === sessionId);
    if (session?.adapterId === 'shell') {
      client.send({ type: 'session.rename', sessionId, title: sanitized });
    } else {
      client.send({ type: 'session.input', sessionId, data: `/rename ${sanitized}\r` });
    }
  };

  /** A dropped file (image or otherwise) has no real filesystem path once
   * it's a browser `File` — the daemon writes it to a temp path and hands
   * that back, which gets typed at the cursor (not submitted — no trailing
   * `\r`) same as dropping a file onto a native terminal app. Sequential,
   * not parallel, so a multi-file drop types its paths in a predictable
   * left-to-right order instead of racing. */
  const dropFilesOnSession = async (sessionId: string, files: File[]) => {
    for (const file of files) {
      if (file.size > MAX_DROP_FILE_BYTES) {
        // Raw English fallback, not `t(...)` — see `ERROR_TRANSLATION_KEYS`
        // in Sidebar.tsx, which renders this code's translated copy at
        // render time instead, same as every daemon-originated error.
        setLastError('File too large (max 25MB).');
        setLastErrorCode('drop_file_too_large');
        setLastErrorParams(undefined);
        continue;
      }
      const requestId = crypto.randomUUID();
      const promise = new Promise<string | null>((resolve) => {
        pendingDropFiles.current.set(requestId, resolve);
      });
      const dataBase64 = arrayBufferToBase64(await file.arrayBuffer());
      client.send({ type: 'session.dropFile', requestId, sessionId, name: file.name, dataBase64 });
      const filePath = await promise;
      if (filePath) {
        client.send({ type: 'session.input', sessionId, data: `${shellSingleQuote(filePath)} ` });
      }
    }
  };

  const addProject = (repoPath: string) => {
    client.send({ type: 'project.add', requestId: crypto.randomUUID(), repoPath });
  };

  const removeProject = (projectId: string) => {
    client.send({ type: 'project.remove', projectId });
  };

  const fetchBranches = (repoPath: string) => {
    client.send({ type: 'workspace.branches', requestId: crypto.randomUUID(), repoPath });
  };

  const initRepo = (repoPath: string) => {
    client.send({ type: 'workspace.initRepo', requestId: crypto.randomUUID(), repoPath });
  };

  const syncWorkspace = (workspaceId: string) => {
    client.send({ type: 'workspace.sync', requestId: crypto.randomUUID(), workspaceId });
  };

  const removeWorkspace = (workspaceId: string) => {
    client.send({ type: 'workspace.remove', workspaceId });
  };

  // Always sends the full, locally-merged settings object — see
  // `settings.update`'s doc comment in `@moide/protocol` for why a sparse
  // patch isn't sent over the wire.
  const updateSettings = (patch: Partial<AppSettings>) => {
    client.send({ type: 'settings.update', settings: { ...settings, ...patch } });
  };

  /** Imperative hooks the tour engine uses to drive UI that lives deeper in
   * the tree (the Settings panel state is owned by `Sidebar`, which listens
   * for these events). */
  // Pane the panes tour split into existence for its close-pane step; null when
  // no demo pane is currently open. Cleaned up by `endPaneDemo` on tour end.
  const demoPaneId = useRef<string | null>(null);
  const tourActions = useMemo<TourActions>(
    () => ({
      openSettings: () => window.dispatchEvent(new CustomEvent('moide:tour-open-settings')),
      closeSettings: () => window.dispatchEvent(new CustomEvent('moide:tour-close-settings')),
      startPaneDemo: () => {
        if (demoPaneId.current) return;
        const newId = crypto.randomUUID();
        setPaneTree((prev) => splitPane(prev, firstLeafId(prev), 'horizontal', 'after', null, newId));
        demoPaneId.current = newId;
      },
      endPaneDemo: () => {
        const id = demoPaneId.current;
        if (!id) return;
        demoPaneId.current = null;
        setPaneTree((prev) => {
          const nextTree = closePane(prev, id);
          if (focusedPaneIdRef.current === id) setFocusedPaneId(firstLeafId(nextTree));
          return nextTree;
        });
      },
    }),
    [],
  );

  /** Persist a finished/skipped tour as `{ tourId: version }`; the local
   * record backs the `hello` reconciliation above. */
  const completeTour = (tourId: string, version: number) => {
    locallyCompletedTours.current = { ...locallyCompletedTours.current, [tourId]: version };
    updateSettings({
      onboarding: {
        completedTours: { ...settings.onboarding.completedTours, [tourId]: version },
      },
    });
  };

  // The sidebar highlights whichever session is showing in the *focused*
  // pane — with no splits that's just the one pane there is.
  const focusedPane = findPane(paneTree, focusedPaneId);
  const selectedId = focusedPane?.type === 'leaf' ? focusedPane.sessionId : null;
  const multiplePanes = paneTree.type !== 'leaf';
  // Every session on screen right now, not just the focused one — with
  // split panes, two sessions can be visible side by side at once, and the
  // sidebar needs to mark both, not just whichever pane has focus.
  const visibleSessionIds = collectVisibleSessionIds(paneTree);
  // Non-null while a team is selected — the main area then shows its roster
  // instead of the pane view (spec TEAM-07). The pane tree state is left
  // untouched underneath, so picking any session (which clears the team
  // selection, see `selectSession`) restores the exact terminal layout.
  const selectedTeam = teams.find((team) => team.id === selectedTeamId) ?? null;

  return (
    <TooltipProvider>
      <TourProvider
        tours={tours}
        completedTours={settings.onboarding.completedTours}
        onComplete={completeTour}
        actions={tourActions}
      >
      <SidebarProvider
        className="h-full w-full flex-col overflow-hidden rounded-[12px] bg-background"
        style={{ '--sidebar-width': '300px' } as React.CSSProperties}
      >
        <TitleBar />
        {/* shadcn's `Sidebar` renders its visible card as `position: fixed`,
         * anchored to the browser viewport by default — that ignores our
         * custom `TitleBar` sitting above this row, so the sidebar rendered
         * too tall and overlapped it. `will-change-transform` makes this row
         * the containing block for that fixed element instead (a standard,
         * spec'd escape hatch — `will-change: transform` is explicitly one of
         * the properties that scopes `position: fixed` descendants to the
         * nearest ancestor that sets it), so the sidebar is correctly
         * clipped to this row's own bounds. */}
        {/* No flex `gap` between the sidebar and main — an offcanvas sidebar
         * collapses to width 0 but a flex gap would still reserve its 10px
         * beside `main`, leaving dead space against the collapsed edge. The
         * spacing lives on `main`'s left margin instead, keyed off the
         * sidebar's own `peer` collapse state so it disappears with it. */}
        <div className="flex min-h-0 flex-1 bg-background p-2.5 will-change-transform">
          <Sidebar
            adapters={adapters}
            workspaces={workspaces}
            projects={projects}
            sessions={sessions}
            selectedId={selectedId}
            visibleSessionIds={visibleSessionIds}
            connState={connState}
            daemonPort={client.info?.port ?? null}
            isTauri={isTauriEnv()}
            lastError={lastError}
            lastErrorCode={lastErrorCode}
            lastErrorParams={lastErrorParams}
            branches={branches}
            setupPreview={setupPreview}
            settings={settings}
            teams={teams}
            backend={backend}
            selectedTeamId={selectedTeamId}
            onSelect={selectSession}
            onSelectTeam={selectTeam}
            onNewTeam={() => setTeamWizardOpen(true)}
            onCreateWorkspace={createWorkspace}
            onResolveSetup={resolveSetup}
            onRunSetup={runSetup}
            onSetProjectSetup={setProjectSetup}
            onCreateSession={createSession}
            onKillSession={killSession}
            onRemoveSession={removeSession}
            onRenameSession={renameSession}
            onSyncWorkspace={syncWorkspace}
            onRemoveWorkspace={removeWorkspace}
            onFetchBranches={fetchBranches}
            onInitRepo={initRepo}
            onAddProject={addProject}
            onRemoveProject={removeProject}
            onUpdateSettings={updateSettings}
          />

          <main className="ml-2.5 flex min-w-0 flex-1 flex-col overflow-hidden rounded-[12px] border border-border bg-panel shadow-[0_1px_2px_rgba(0,0,0,0.4),0_12px_28px_-12px_rgba(0,0,0,0.6)] transition-[margin] duration-200 ease-linear peer-data-[state=collapsed]:ml-0">
            {selectedTeam ? (
              <TeamRoster
                team={selectedTeam}
                sessions={sessions}
                workspaces={workspaces}
                adapters={adapters}
                contextIndicator={settings.contextIndicator}
                onSelectSession={selectSession}
              />
            ) : (
              <PaneView
                node={paneTree}
                sessions={sessions}
                client={client}
                focusedPaneId={focusedPaneId}
                multiplePanes={multiplePanes}
                contextIndicator={settings.contextIndicator}
                onFocus={setFocusedPaneId}
                onSplit={splitFocusedPane}
                onClose={closeFocusedPane}
                onSizesChange={resizePane}
                onDropSession={dropSessionOnPane}
                onDropFiles={dropFilesOnSession}
                onCreateSession={createSession}
                onRemoveSession={removeSession}
              />
            )}
          </main>
        </div>
      </SidebarProvider>
        <TeamWizard
          open={teamWizardOpen}
          onOpenChange={setTeamWizardOpen}
          projects={projects}
          branches={branches}
          teams={teams}
          settings={settings}
          onFetchBranches={fetchBranches}
          onCreateTeam={createTeam}
          onCreated={selectTeam}
        />
        <TourOverlay />
        <WelcomeDialog ready={connState === 'connected'} />
      </TourProvider>
    </TooltipProvider>
  );
}
