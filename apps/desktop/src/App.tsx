import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AdapterInfo,
  AppSettings,
  GateKind,
  ProjectInfo,
  RoleInstructionTemplates,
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
import { TeamRoster, TeamWizard } from './components/teams';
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
  /** Wizard-edited role instruction (system prompt) — launches verbatim in
   * place of the daemon-rendered default template when present. */
  roleInstruction?: string;
  /** Space-separated paths this member owns — threaded into the role
   * instruction and the reviewer's per-front diff. */
  ownedPaths?: string;
}

export interface CreateTeamOpts {
  name: string;
  repoPath: string;
  /** New-worktree source — mint `team/<slug>` off this branch; exclusive with
   * `workspaceId`. */
  baseBranch?: string;
  /** Adopt-workspace source — run the team in this existing workspace;
   * exclusive with `baseBranch`. */
  workspaceId?: string;
  members: CreateTeamMemberOpts[];
  /** Team-level role-template override (base templates that still hold
   * `{{vars}}`) — outranks the global Settings template, sits below a member's
   * verbatim `roleInstruction`. */
  roleInstructions?: RoleInstructionTemplates;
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

/** Wizard-side inputs for `team.suggest` — file paths and/or links the daemon
 * turns into a drafted composition (workers + fronts + lead briefing). */
export interface SuggestTeamOpts {
  repoPath: string;
  context: string[];
  locale?: string;
}

/** One summarized live step of an in-flight `team.suggest` — `kind` is a
 * stable slug the wizard translates, `detail` interpolates into the copy. */
export interface SuggestTeamProgress {
  kind: string;
  detail?: string;
}

/** Same round-trip contract as `CreateTeamResult`: resolved by
 * `team.suggestion` (ok, with the draft) or a typed `error`. */
export interface SuggestTeamResult {
  ok: boolean;
  workers?: { name: string; front: string; ownedPaths?: string; rationale?: string; taskRefs?: string[] }[];
  lead?: string;
  /** Validation brief for the reviewer — the checks against the supplied
   * context that must hold for the work to count as applied. */
  reviewer?: string;
  /** Which tier drafted the composition — `deterministic` reads tasks.md
   * fronts verbatim, `planner` had an agent draft them. */
  source?: 'deterministic' | 'planner';
  code?: string;
  message?: string;
  params?: Record<string, string>;
}

/** Resolved tail of `session.transcript` — `text: ''` when the backend keeps
 * no transcript for the session (pty), `truncated` when the file was longer
 * than the returned tail. */
export interface TranscriptTail {
  text: string;
  truncated: boolean;
}

/** One member's delivery outcome from a `team.broadcast` fan-out. */
export interface BroadcastDelivery {
  memberName: string;
  ok: boolean;
}

/** Resolved outcome of a `team.merge` round trip — `ok` on a landed branch,
 * else `reason` (a known `team.merge.result` code or passthrough git message)
 * for the DoneBand to translate/surface. */
export interface MergeResult {
  ok: boolean;
  reason?: string;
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
  /** Same pattern, for the wizard's `team.suggest` round trip — resolved by
   * `team.suggestion` or a typed `error` carrying the same requestId. */
  const pendingTeamSuggests = useRef(new Map<string, (result: SuggestTeamResult) => void>());
  /** Same pattern, for the roster thumbnails' `session.preview` polling —
   * resolved by `session.preview.result`, or with `null` on disconnect or a
   * typed `error`, so the roster's poll loop never hangs on a lost reply. */
  const pendingPreviews = useRef(new Map<string, (text: string | null) => void>());
  /** Same pattern, for the activity drawer's `session.transcript` fetch —
   * resolved by `session.transcript.result`, or with `null` on disconnect or
   * a typed `error`, so the drawer never hangs on a lost reply. */
  const pendingTranscripts = useRef(new Map<string, (tail: TranscriptTail | null) => void>());
  /** Same pattern, for the drawer chat's `session.sendText` — resolved by
   * `session.sendText.result` with the delivered-ok flag, or `false` on
   * disconnect / a typed error. */
  const pendingSendTexts = useRef(new Map<string, (ok: boolean) => void>());
  /** Same pattern, for `session.respawn` — resolved by `session.respawn.result`
   * ok flag, or `false` on disconnect / a typed error. */
  const pendingRespawns = useRef(new Map<string, (ok: boolean) => void>());
  /** Same pattern, for `team.broadcast` — resolved by `team.broadcast.result`
   * per-member outcomes, or `null` on disconnect / a typed error. */
  const pendingBroadcasts = useRef(new Map<string, (delivered: BroadcastDelivery[] | null) => void>());
  /** Same pattern, for `team.merge` — resolved by `team.merge.result` with the
   * `{ok,reason}` outcome, or `{ok:false, reason}` on disconnect / a typed error. */
  const pendingMerges = useRef(new Map<string, (result: MergeResult) => void>());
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
  /** Live log of the wizard's in-flight `team.suggest` (reset per request) —
   * fed by `team.suggest.progress` broadcasts for the pending requestId. */
  const [suggestProgress, setSuggestProgress] = useState<SuggestTeamProgress[]>([]);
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
    sessionHistory: { enabled: false },
    teamComposition: { maxWorkers: 5 },
    roleInstructions: {},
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
    const offState = client.onState((state) => {
      setConnState(state);
      if (state === 'disconnected' && pendingTeamCreates.current.size > 0) {
        for (const resolve of pendingTeamCreates.current.values()) {
          resolve({ ok: false, code: 'daemon_disconnected' });
        }
        pendingTeamCreates.current.clear();
      }
      if (state === 'disconnected' && pendingTeamSuggests.current.size > 0) {
        for (const resolve of pendingTeamSuggests.current.values()) {
          resolve({ ok: false, code: 'daemon_disconnected' });
        }
        pendingTeamSuggests.current.clear();
      }
      if (state === 'disconnected' && pendingPreviews.current.size > 0) {
        for (const resolve of pendingPreviews.current.values()) {
          resolve(null);
        }
        pendingPreviews.current.clear();
      }
      if (state === 'disconnected' && pendingTranscripts.current.size > 0) {
        for (const resolve of pendingTranscripts.current.values()) {
          resolve(null);
        }
        pendingTranscripts.current.clear();
      }
      if (state === 'disconnected' && pendingSendTexts.current.size > 0) {
        for (const resolve of pendingSendTexts.current.values()) {
          resolve(false);
        }
        pendingSendTexts.current.clear();
      }
      if (state === 'disconnected' && pendingRespawns.current.size > 0) {
        for (const resolve of pendingRespawns.current.values()) {
          resolve(false);
        }
        pendingRespawns.current.clear();
      }
      if (state === 'disconnected' && pendingBroadcasts.current.size > 0) {
        for (const resolve of pendingBroadcasts.current.values()) {
          resolve(null);
        }
        pendingBroadcasts.current.clear();
      }
      if (state === 'disconnected' && pendingMerges.current.size > 0) {
        for (const resolve of pendingMerges.current.values()) {
          resolve({ ok: false, reason: 'daemon_disconnected' });
        }
        pendingMerges.current.clear();
      }
    });
    const offMessage = client.onMessage((msg) => {
      switch (msg.type) {
        case 'hello':
          setAdapters(msg.adapters);
          setSessions(msg.sessions);
          setWorkspaces(msg.workspaces);
          setProjects(msg.projects);
          setSettings(msg.settings);
          setBackend(msg.backend);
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
          refreshTeams();
          break;
        case 'session.updated':
          setSessions((prev) => prev.map((s) => (s.id === msg.session.id ? msg.session : s)));
          break;
        case 'session.exit':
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
        case 'session.preview.result': {
          const resolve = pendingPreviews.current.get(msg.requestId);
          if (resolve) {
            pendingPreviews.current.delete(msg.requestId);
            resolve(msg.text);
          }
          break;
        }
        case 'session.transcript.result': {
          const resolve = pendingTranscripts.current.get(msg.requestId);
          if (resolve) {
            pendingTranscripts.current.delete(msg.requestId);
            resolve({ text: msg.text, truncated: msg.truncated });
          }
          break;
        }
        case 'session.sendText.result': {
          const resolve = pendingSendTexts.current.get(msg.requestId);
          if (resolve) {
            pendingSendTexts.current.delete(msg.requestId);
            resolve(msg.ok);
          }
          break;
        }
        case 'session.respawn.result': {
          const resolve = pendingRespawns.current.get(msg.requestId);
          if (resolve) {
            pendingRespawns.current.delete(msg.requestId);
            resolve(msg.ok);
          }
          break;
        }
        case 'team.broadcast.result': {
          const resolve = pendingBroadcasts.current.get(msg.requestId);
          if (resolve) {
            pendingBroadcasts.current.delete(msg.requestId);
            resolve(msg.delivered);
          }
          break;
        }
        case 'team.merge.result': {
          const resolve = pendingMerges.current.get(msg.requestId);
          if (resolve) {
            pendingMerges.current.delete(msg.requestId);
            resolve({ ok: msg.ok, reason: msg.reason });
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
        case 'team.removed':
          setTeams((prev) => prev.filter((team) => team.id !== msg.teamId));
          setSelectedTeamId((prev) => (prev === msg.teamId ? null : prev));
          break;
        case 'team.suggest.progress':
          if (pendingTeamSuggests.current.has(msg.requestId)) {
            setSuggestProgress((prev) =>
              [...prev, { kind: msg.kind, detail: msg.detail }].slice(-100),
            );
          }
          break;
        case 'team.suggestion': {
          const resolve = pendingTeamSuggests.current.get(msg.requestId);
          if (resolve) {
            pendingTeamSuggests.current.delete(msg.requestId);
            resolve({
              ok: true,
              workers: msg.workers,
              lead: msg.lead,
              reviewer: msg.reviewer,
              source: msg.source,
            });
          }
          break;
        }
        case 'team.list.result':
          setTeams(msg.teams);
          setSelectedTeamId((prev) =>
            prev !== null && msg.teams.some((team) => team.id === prev) ? prev : null,
          );
          break;
        case 'settings.updated':
          setSettings(msg.settings);
          break;
        case 'error': {
          /** Preview polling and transcript fetches are background chatter —
           * a typed error just resolves the pending fetch as absent, without
           * raising the user-facing error banner the other flows below rely
           * on. */
          const resolvePreview = msg.requestId
            ? pendingPreviews.current.get(msg.requestId)
            : undefined;
          if (resolvePreview && msg.requestId) {
            pendingPreviews.current.delete(msg.requestId);
            resolvePreview(null);
            break;
          }
          const resolveTranscript = msg.requestId
            ? pendingTranscripts.current.get(msg.requestId)
            : undefined;
          if (resolveTranscript && msg.requestId) {
            pendingTranscripts.current.delete(msg.requestId);
            resolveTranscript(null);
            break;
          }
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
          const resolveTeamSuggest = msg.requestId
            ? pendingTeamSuggests.current.get(msg.requestId)
            : undefined;
          if (resolveTeamSuggest && msg.requestId) {
            pendingTeamSuggests.current.delete(msg.requestId);
            resolveTeamSuggest({
              ok: false,
              code: msg.code,
              message: msg.message,
              params: msg.params,
            });
          }
          const resolveSendText = msg.requestId
            ? pendingSendTexts.current.get(msg.requestId)
            : undefined;
          if (resolveSendText && msg.requestId) {
            pendingSendTexts.current.delete(msg.requestId);
            resolveSendText(false);
          }
          const resolveRespawn = msg.requestId
            ? pendingRespawns.current.get(msg.requestId)
            : undefined;
          if (resolveRespawn && msg.requestId) {
            pendingRespawns.current.delete(msg.requestId);
            resolveRespawn(false);
          }
          const resolveBroadcast = msg.requestId
            ? pendingBroadcasts.current.get(msg.requestId)
            : undefined;
          if (resolveBroadcast && msg.requestId) {
            pendingBroadcasts.current.delete(msg.requestId);
            resolveBroadcast(null);
          }
          const resolveMerge = msg.requestId ? pendingMerges.current.get(msg.requestId) : undefined;
          if (resolveMerge && msg.requestId) {
            pendingMerges.current.delete(msg.requestId);
            resolveMerge({ ok: false, reason: msg.code });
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
      workspaceId: opts.workspaceId,
      members: opts.members,
      roleInstructions: opts.roleInstructions,
    });
    return promise;
  };

  /** `team.suggest` round trip, same contract as `createTeam` — resolves with
   * the drafted composition or a typed error; the wizard applies the draft to
   * its form, nothing is created. */
  const suggestTeam = (opts: SuggestTeamOpts): Promise<SuggestTeamResult> => {
    const requestId = crypto.randomUUID();
    setSuggestProgress([]);
    const promise = new Promise<SuggestTeamResult>((resolve) => {
      pendingTeamSuggests.current.set(requestId, resolve);
    });
    client.send({
      type: 'team.suggest',
      requestId,
      repoPath: opts.repoPath,
      context: opts.context,
      locale: opts.locale,
    });
    return promise;
  };

  /** Removes an ended team's record — the daemon broadcasts `team.removed`,
   * which every client (including this one) applies to its list. */
  const removeTeam = (teamId: string) => {
    client.send({ type: 'team.remove', teamId });
  };

  /** `session.preview` round trip for the roster thumbnails — resolves with
   * the plain-text pane snapshot (`''` when the backend can't capture: pty,
   * dead session, transcripts unavailable) or `null` when the daemon is
   * unreachable or replied a typed error. Stable identity (`useCallback`) so
   * the roster's polling interval isn't re-created on unrelated re-renders. */
  const fetchSessionPreview = useCallback(
    (sessionId: string): Promise<string | null> => {
      if (client.state !== 'connected') return Promise.resolve(null);
      const requestId = crypto.randomUUID();
      const promise = new Promise<string | null>((resolve) => {
        pendingPreviews.current.set(requestId, resolve);
      });
      client.send({ type: 'session.preview', requestId, sessionId });
      return promise;
    },
    [client],
  );

  /** `session.transcript` round trip for the member activity drawer —
   * resolves with the ANSI-stripped tail (`text: ''` when no transcript
   * exists: pty backend, file gone) or `null` when the daemon is unreachable
   * or replied a typed error. Stable identity (`useCallback`) so the
   * drawer's refetch effect isn't re-armed on unrelated re-renders. */
  const fetchSessionTranscript = useCallback(
    (sessionId: string, maxBytes?: number): Promise<TranscriptTail | null> => {
      if (client.state !== 'connected') return Promise.resolve(null);
      const requestId = crypto.randomUUID();
      const promise = new Promise<TranscriptTail | null>((resolve) => {
        pendingTranscripts.current.set(requestId, resolve);
      });
      client.send({ type: 'session.transcript', requestId, sessionId, maxBytes });
      return promise;
    },
    [client],
  );

  /** `session.sendText` round trip for the drawer chat — resolves the
   * delivered-ok flag (`false` on disconnect, a typed error, or a backend that
   * couldn't take the input). Stable identity for the drawer's handlers. */
  const sendMemberText = useCallback(
    (sessionId: string, text: string): Promise<boolean> => {
      if (client.state !== 'connected') return Promise.resolve(false);
      const requestId = crypto.randomUUID();
      const promise = new Promise<boolean>((resolve) => {
        pendingSendTexts.current.set(requestId, resolve);
      });
      client.send({ type: 'session.sendText', requestId, sessionId, text });
      return promise;
    },
    [client],
  );

  /** `session.interrupt` — fire-and-forget (no reply); sends the adapter's
   * interrupt byte sequence to a running member. */
  const interruptMember = useCallback(
    (sessionId: string): void => {
      client.send({ type: 'session.interrupt', sessionId });
    },
    [client],
  );

  /** `session.respawn` round trip — resolves the ok flag (`false` on
   * disconnect, a typed error, or a pane that's gone). */
  const respawnMember = useCallback(
    (sessionId: string): Promise<boolean> => {
      if (client.state !== 'connected') return Promise.resolve(false);
      const requestId = crypto.randomUUID();
      const promise = new Promise<boolean>((resolve) => {
        pendingRespawns.current.set(requestId, resolve);
      });
      client.send({ type: 'session.respawn', requestId, sessionId });
      return promise;
    },
    [client],
  );

  /** `team.broadcast` round trip — resolves the per-member delivery outcomes
   * (`null` on disconnect or a typed error). */
  const broadcastToTeam = useCallback(
    (teamId: string, text: string): Promise<BroadcastDelivery[] | null> => {
      if (client.state !== 'connected') return Promise.resolve(null);
      const requestId = crypto.randomUUID();
      const promise = new Promise<BroadcastDelivery[] | null>((resolve) => {
        pendingBroadcasts.current.set(requestId, resolve);
      });
      client.send({ type: 'team.broadcast', requestId, teamId, text });
      return promise;
    },
    [client],
  );

  /** `team.merge` round trip — resolves the `{ok,reason}` outcome
   * (`{ok:false, reason:'daemon_disconnected'}` when unreachable, or the typed
   * error code on a rejected request). The DoneBand stays actionable on a
   * blocked merge so the user can retry. */
  const mergeTeam = useCallback(
    (teamId: string): Promise<MergeResult> => {
      if (client.state !== 'connected')
        return Promise.resolve({ ok: false, reason: 'daemon_disconnected' });
      const requestId = crypto.randomUUID();
      const promise = new Promise<MergeResult>((resolve) => {
        pendingMerges.current.set(requestId, resolve);
      });
      client.send({ type: 'team.merge', requestId, teamId });
      return promise;
    },
    [client],
  );

  /** `team.gate.force` — fire-and-forget (no reply); overrides a stuck safety
   * gate for the team. The daemon owns the resulting gate state, rebroadcast
   * via `team.updated`. */
  const forceOpenGate = useCallback(
    (teamId: string, kind: GateKind): void => {
      client.send({ type: 'team.gate.force', teamId, kind });
    },
    [client],
  );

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

  /** Always sends the full, locally-merged settings object — the wire
   * contract (`settings.update` in `@moide/protocol`) takes no sparse patch. */
  const updateSettings = (patch: Partial<AppSettings>) => {
    client.send({ type: 'settings.update', settings: { ...settings, ...patch } });
  };

  /** Imperative hooks the tour engine uses to drive UI that lives deeper in
   * the tree (the Settings panel state is owned by `Sidebar`, which listens
   * for these events). */
  /** Pane the panes tour split into existence; null when no demo pane is
   * open. Cleaned up by `endPaneDemo` on tour end. */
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

  const focusedPane = findPane(paneTree, focusedPaneId);
  const selectedId = focusedPane?.type === 'leaf' ? focusedPane.sessionId : null;
  const multiplePanes = paneTree.type !== 'leaf';
  const visibleSessionIds = collectVisibleSessionIds(paneTree);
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
        {/** No `pl`: the floating sidebar is `fixed` and sits on the wrapper's
         * padding-box origin, ignoring left padding that flow content pays —
         * a wrapper `pl` would double-count against the sidebar container's
         * own `p-2.5`, making the sidebar↔pane gap wider than every other
         * gutter. The sidebar's container padding supplies the left gutter. */}
        <div className="flex min-h-0 flex-1 bg-background py-2.5 pr-2.5 will-change-transform">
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

          <main className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-[12px] border border-border bg-panel shadow-[0_1px_2px_rgba(0,0,0,0.4),0_12px_28px_-12px_rgba(0,0,0,0.6)] transition-[margin] duration-200 ease-linear peer-data-[state=collapsed]:ml-2.5">
            {selectedTeam ? (
              <TeamRoster
                team={selectedTeam}
                sessions={sessions}
                workspaces={workspaces}
                adapters={adapters}
                contextIndicator={settings.contextIndicator}
                backend={backend}
                onSelectSession={selectSession}
                onRemoveTeam={removeTeam}
                onFetchPreview={fetchSessionPreview}
                onFetchTranscript={fetchSessionTranscript}
                onSendText={sendMemberText}
                onInterrupt={interruptMember}
                onRespawn={respawnMember}
                onBroadcast={broadcastToTeam}
                onMerge={() => mergeTeam(selectedTeam.id)}
                onForceOpen={(kind) => forceOpenGate(selectedTeam.id, kind)}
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
          workspaces={workspaces}
          teams={teams}
          settings={settings}
          onFetchBranches={fetchBranches}
          onCreateTeam={createTeam}
          onSuggestTeam={suggestTeam}
          suggestProgress={suggestProgress}
          onCreated={selectTeam}
        />
        <TourOverlay />
        <WelcomeDialog ready={connState === 'connected'} />
      </TourProvider>
    </TooltipProvider>
  );
}
