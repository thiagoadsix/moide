import { z } from 'zod';

export const SessionStatusSchema = z.enum(['running', 'exited']);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

/** Where a resolved worktree setup script came from — drives the
 * create-dialog's transparency list and the "untrusted, needs trust"
 * gating (only `committed` scripts, which arrive via `git pull`, are
 * gated; `global`/`project` paths were typed by the user, so they're
 * trusted by provenance). See `WorkspaceManager.resolveSetup`. */
export const SetupSourceSchema = z.enum(['global', 'project', 'committed']);
export type SetupSource = z.infer<typeof SetupSourceSchema>;

/** One resolved setup script — an absolute path plus which source list it
 * came from. */
export const SetupScriptSchema = z.object({
  path: z.string(),
  source: SetupSourceSchema,
});
export type SetupScript = z.infer<typeof SetupScriptSchema>;

/** Turns a branch name into a filesystem-safe folder name (e.g.
 * `feature/login` -> `feature-login`) used both by the daemon (the sole
 * authority on where a worktree actually lives, under `.worktrees/`) and by
 * the UI (to render an accurate preview before submitting) — shared here so
 * the two never compute different slugs for the same branch. */
export function slugBranch(branch: string): string {
  return branch.trim().replace(/[^a-zA-Z0-9._-]+/g, '-') || 'workspace';
}

export const SessionInfoSchema = z.object({
  id: z.string(),
  title: z.string(),
  adapterId: z.string(),
  cwd: z.string(),
  command: z.string(),
  backend: z.enum(['pty', 'tmux']),
  status: SessionStatusSchema,
  exitCode: z.number().nullable(),
  createdAt: z.number(),
  /** Optional live usage snapshot for this session (context %, model, tokens
   * window, time, lines...) — a deliberately generic bag so the protocol
   * stays adapter-agnostic. Each adapter fills whichever keys it can produce
   * (see `AgentAdapter.parseUsage`); the UI renders only the keys the user
   * selected in `AppSettings.contextIndicator.fields`. `undefined` until the
   * agent first reports usage (or when capture is disabled). */
  usage: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  /** Shell command to attach this session from an external terminal — filled
   * only by backends whose `caps.externalAttach` is true (tmux); `undefined`
   * for pty sessions, which have nothing to attach to. Backend-generic, same
   * contract style as `usage`: the UI shows an attach affordance only when a
   * value is present. Composed daemon-side from the driver's socket +
   * `backendSessionId` (see `SessionBackendDriver.externalAttachCommand`). */
  attachCommand: z.string().optional(),
  /** Live activity state, backend/adapter-generic — same contract style as
   * `usage`. `undefined` on pty sessions and on tmux sessions with no output yet. */
  activity: z.enum(['working', 'idle', 'attention']).optional(),
  /** Epoch ms of the last observed output; `undefined` under the same
   * conditions as `activity`. */
  lastOutputAt: z.number().optional(),
});
export type SessionInfo = z.infer<typeof SessionInfoSchema>;

/** Mirrors `SettingsFieldOption` in `@moide/adapters` — duplicated here (not
 * imported) since this is the zod validation boundary the wire format
 * actually crosses; the adapters package stays protocol-agnostic. */
export const SettingsFieldOptionSchema = z.object({
  value: z.string(),
  dangerous: z.boolean().optional(),
});
export type SettingsFieldOption = z.infer<typeof SettingsFieldOptionSchema>;

/** Mirrors `SettingsField` in `@moide/adapters`. Carries no display text —
 * see that type's doc comment for why: the UI derives every label/hint from
 * an i18n key convention instead, so a brand-new adapter's Settings section
 * renders (if untranslated) without any protocol/UI change. */
export const SettingsFieldSchema = z.object({
  key: z.string(),
  type: z.enum(['select', 'text']),
  default: z.string(),
  options: z.array(SettingsFieldOptionSchema).optional(),
});
export type SettingsField = z.infer<typeof SettingsFieldSchema>;

export const AdapterInfoSchema = z.object({
  id: z.string(),
  label: z.string(),
  available: z.boolean(),
  version: z.string().nullable(),
  binaryPath: z.string().nullable(),
  /** Hint shown in the UI when the adapter isn't available. */
  hint: z.string().nullable(),
  /** This adapter's declared Settings fields — empty for an adapter with
   * nothing to configure (e.g. `shell`). See `SettingsFieldSchema`. */
  settingsFields: z.array(SettingsFieldSchema),
  /** Link to this adapter's own CLI reference, shown as a "Docs" link atop
   * its Settings section — `null` when the adapter declares none. */
  docsUrl: z.string().nullable(),
});
export type AdapterInfo = z.infer<typeof AdapterInfoSchema>;

/**
 * A git worktree — purely a git identity (repo/worktree/branch/base/parent
 * + status). Deliberately carries no session reference: a workspace can
 * have zero, one, or many live sessions at once (multiple terminals/agent
 * sessions in the same worktree directory), so "which sessions belong to
 * this workspace" is derived client-side by matching `SessionInfo.cwd`
 * against `worktreePath`, never stored here. `ahead`/`behind`/`dirty` are
 * `null` until the first status computation succeeds — they're best-effort
 * git reads, not guaranteed at creation time. `rebasing` is always known
 * (cheap fs check) and true while a `workspace.sync` rebase is paused on a
 * conflict, waiting for manual resolution in a shell session.
 */
export const WorkspaceInfoSchema = z.object({
  id: z.string(),
  repoPath: z.string(),
  worktreePath: z.string(),
  branch: z.string(),
  baseBranch: z.string(),
  /** The workspace this one was branched off via the sidebar's "New
   * workspace from this branch" action — `null` for a top-level workspace
   * created against the repo directly. Drives the parent/child tree in the
   * sidebar; not resolved against `baseBranch` (a workspace can be rebased
   * onto a different base than its creation parent over time). */
  parentWorkspaceId: z.string().nullable(),
  /** The agent adapter this workspace was created for — recorded so the
   * daemon can (re)launch that same agent after its setup scripts finish
   * (initial create and the "Re-run setup" action). Empty string only for
   * workspaces persisted before this field existed; callers fall back to a
   * default agent then. */
  adapterId: z.string().default(''),
  ahead: z.number().nullable(),
  behind: z.number().nullable(),
  dirty: z.boolean().nullable(),
  rebasing: z.boolean(),
  /** Paths still marked unmerged while `rebasing` is true; empty otherwise. */
  conflicts: z.array(z.string()),
  createdAt: z.number(),
});
export type WorkspaceInfo = z.infer<typeof WorkspaceInfoSchema>;

/** The fan-out topology roles — the only topology in etapa 1. Exactly one
 * `lead` per team (enforced in the wizard AND daemon-side); `worker`/`reviewer`
 * are optional in any count (a lead-only team is valid). */
export const TeamRoleSchema = z.enum(['lead', 'worker', 'reviewer']);
export type TeamRole = z.infer<typeof TeamRoleSchema>;

/** The three editable role templates. Each optional: absent/blank = fall through
 * to the next precedence tier (per-team → global → built-in). `.default({})` on
 * AppSettings keeps older settings.json parseable; `.optional()` on a team record
 * keeps older teams.json parseable. */
export const RoleInstructionTemplatesSchema = z.object({
  lead: z.string().optional(),
  worker: z.string().optional(),
  reviewer: z.string().optional(),
});
export type RoleInstructionTemplates = z.infer<typeof RoleInstructionTemplatesSchema>;

/**
 * One team member. A member IS a session with team metadata — `sessionId`
 * points at the `SessionInfo` it runs as, so attach/replay/watchers all flow
 * through the existing session pipeline; nothing here duplicates session
 * state (status, exit code, usage… live on the session).
 */
export const TeamMemberInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: TeamRoleSchema,
  /** The member's assigned slug — the de-duped `slugBranch(name)` fixed at team
   * creation and used as the ONE gate identity: gate slot keys, the marker
   * filenames the member writes, and the injected `MOIDE_MEMBER_SLUG` all resolve
   * to this. `.default('')` so pre-4b persisted teams parse (the daemon falls
   * back to slugging the name for those). */
  slug: z.string().default(''),
  /** The moIDE session this member runs as — the join key into the normal
   * session list; everything live about the member is read from there. */
  sessionId: z.string(),
  /** The front/task text delivered as the member's first message after spawn
   * (best-effort, see TEAM-04) — `undefined` when the wizard left it blank. */
  front: z.string().optional(),
  /** The member's owned paths (space-separated) — the front's disjoint file
   * ownership. Populated by auto-composition (etapa 5); until then it is absent
   * and the reviewer reviews the single branch diff. Consumed by the reviewer
   * release for per-front `git diff -- <ownedPaths>`. */
  ownedPaths: z.string().optional(),
  /** The role template rendered at spawn time, persisted VERBATIM: a
   * respawn-after-reconcile reuses this exact text, never a re-render from
   * current defaults (TEAM-08 AC2) — otherwise editing the global templates
   * would silently rewrite a running team's standing instructions. */
  renderedInstruction: z.string(),
  /** Partial-failure marker (spec P1 AC6): when one member fails to spawn
   * mid-creation, already-spawned members stay `running` and the failed one
   * is recorded as `failed-to-start` — no silent partial state. */
  spawnStatus: z.enum(['running', 'failed-to-start']),
});
export type TeamMemberInfo = z.infer<typeof TeamMemberInfoSchema>;

/** The four coordination checkpoints a team passes through, in order:
 * `plan` (lead releases workers), `build` (every non-reviewer member's front
 * is built), `review` (reviewer(s) approve), `merge` (the branch lands on its
 * base). Kind is stable and human-readable — it doubles as the marker-file
 * slug on disk (`<worktree>/.moide/gates/`). */
export const GateKindSchema = z.enum(['plan', 'build', 'review', 'merge']);
export type GateKind = z.infer<typeof GateKindSchema>;

/** One member's slot within a gate. `waiting`/`satisfied` are the normal
 * marker-driven states; `failed` is derived on-read when the member's session
 * exited with a non-zero code; `forced` records that a `team.gate.force`
 * bypassed this outstanding member. */
export const GateMemberStateSchema = z.enum(['waiting', 'satisfied', 'failed', 'forced']);
export type GateMemberState = z.infer<typeof GateMemberStateSchema>;

/**
 * A coordination gate's live state, derived from marker files + session
 * status and broadcast as part of `TeamInfo` (never its own message). Provider
 * -agnostic: the substrate is marker files under `<worktree>/.moide/gates/`,
 * not any tmux primitive.
 */
export const GateInfoSchema = z.object({
  kind: GateKindSchema,
  /** `open` while any member slot is still outstanding; `satisfied` once every
   * relevant member is `satisfied`/`forced`. */
  state: z.enum(['open', 'satisfied']),
  /** Per-member slot state, keyed by `TeamMemberInfo.name` (the stable, human
   * key that also equals the marker filename slug). */
  members: z.record(z.string(), GateMemberStateSchema),
  /** Set when the gate can't progress on its own (a member's session
   * `failed`), signalling the UI to surface a force affordance. `.default(false)`
   * keeps older `teams.json` parseable. */
  stuck: z.boolean().default(false),
  /** Present only after a `team.gate.force`: who forced it, when, and which
   * members were still outstanding at that moment. */
  forced: z
    .object({ by: z.string(), at: z.number(), outstanding: z.array(z.string()) })
    .optional(),
  /** Auto-force timeout in ms; `0` (the default) disables it. `.default(0)`
   * keeps older `teams.json` parseable. */
  timeoutMs: z.number().default(0),
});
export type GateInfo = z.infer<typeof GateInfoSchema>;

/**
 * A team — a daemon-level grouping of member sessions, never a tmux
 * construct. All members share ONE workspace worktree (`workspaceId` is that
 * anchor) on branch `branch` off `baseBranch`, so the single-worktree
 * protocol (workers never commit, lead serializes commits) has a single
 * ground truth on disk.
 */
export const TeamInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** The one shared worktree every member runs in — resolves to a
   * `WorkspaceInfo`; the team never owns git state of its own. */
  workspaceId: z.string(),
  branch: z.string(),
  baseBranch: z.string(),
  members: z.array(TeamMemberInfoSchema),
  /** `ended` = the tmux server died (reboot/logout) or the team has zero
   * live members — the record is kept, never auto-deleted, so ended teams
   * still list (worktree left intact: the user's code is sacred). `merged` =
   * the team's branch was landed on its base via `team.merge` (terminal). */
  status: z.enum(['active', 'ended', 'merged']),
  /** Live coordination-gate state (plan/build/review/merge), derived from
   * marker files + session status. `.default([])` keeps older `teams.json`
   * (written before gates existed) parseable. */
  gates: z.array(GateInfoSchema).default([]),
  /** Per-team override of the role templates, captured at create from the
   * wizard. Wins over the global (Settings) template when resolving a member's
   * base instruction. `.optional()` keeps older `teams.json` parseable; the
   * member's actually-launched text is still frozen on `renderedInstruction`. */
  roleInstructions: RoleInstructionTemplatesSchema.optional(),
  createdAt: z.number(),
});
export type TeamInfo = z.infer<typeof TeamInfoSchema>;

/** A repo pinned in the sidebar's "Projects" grouping — persists
 * independently of whether it currently has any workspaces, so a repo you
 * use often stays one click away from "new workspace here" instead of
 * disappearing the moment its last workspace is removed. */
export const ProjectInfoSchema = z.object({
  id: z.string(),
  repoPath: z.string(),
  /** Auto-derived from the repo folder's basename — no rename UI (yet). */
  name: z.string(),
  /** Per-project worktree setup script paths (files or directories) the user
   * typed for this repo — trusted by provenance, run in addition to the
   * global `worktreeSetup` list and any committed `.moide/setup*` scripts.
   * `.default([])` keeps projects.json entries written before this existed
   * parseable. */
  setupScripts: z.array(z.string()).default([]),
  createdAt: z.number(),
});
export type ProjectInfo = z.infer<typeof ProjectInfoSchema>;

/** One adapter's launch customization — `options` holds values for that
 * adapter's own declared `settingsFields` (keyed by field `key`), and
 * `extraArgs` is the universal raw-CLI-flags escape hatch every adapter
 * gets regardless of what it declares. See `AgentAdapter.launch` in
 * `@moide/adapters`. */
export const AdapterLaunchOptionsSchema = z.object({
  options: z.record(z.string(), z.string()),
  /** Naive whitespace-split from a single Settings text field, so a quoted
   * value with embedded spaces (e.g. `--allowedTools "Bash(git log *)"`)
   * isn't supported. */
  extraArgs: z.array(z.string()),
});
export type AdapterLaunchOptions = z.infer<typeof AdapterLaunchOptionsSchema>;

export const GitSettingsSchema = z.object({
  /** Base branch used when `workspace.create` omits `baseBranch` — `null`
   * (the default) keeps today's behavior of resolving it from the repo's
   * currently checked-out branch. Set once here instead of retyped into
   * every "New workspace" form. */
  defaultBaseBranch: z.string().nullable(),
  /** Also deletes the local branch (safe `git branch -d` — best-effort; an
   * unmerged branch is left alone rather than force-deleted) when a
   * workspace is removed. `false` (the default) keeps today's behavior:
   * only the worktree goes, the branch survives. */
  deleteBranchOnRemove: z.boolean(),
  /** Remote name used to resolve the sync/rebase target when the base
   * branch has no configured upstream — `null` keeps today's implicit
   * `origin` fallback (see `resolveSyncTarget` in `agent-host/src/lib/git.ts`). */
  defaultRemote: z.string().nullable(),
  /** Base directory new worktrees are created under, outside the repo —
   * `null` keeps today's `<repoPath>/.worktrees/`. A child workspace ("New
   * workspace from this branch") always nests under its parent's own
   * directory regardless of this setting. */
  worktreesDir: z.string().nullable(),
  /** Minutes between automatic fetch+rebase sweeps of every workspace —
   * `null` (the default) disables it, keeping today's manual-only "Sync"
   * button behavior. A workspace that's dirty or already mid-rebase is
   * skipped by a sweep, never auto-touched. */
  autoSyncIntervalMinutes: z.number().nullable(),
});
export type GitSettings = z.infer<typeof GitSettingsSchema>;

export const OnboardingSettingsSchema = z.object({
  /** Tour id -> highest tour definition version the user completed or skipped. */
  completedTours: z.record(z.string(), z.number()),
});
export type OnboardingSettings = z.infer<typeof OnboardingSettingsSchema>;

/** All selectable pieces of the per-session usage badge, in render order.
 * Adapter-generic keys — an adapter fills the matching `SessionInfo.usage`
 * values it can produce; the badge shows only the keys the user enabled. */
export const CONTEXT_INDICATOR_FIELD_KEYS = [
  'model',
  'version',
  'ctxBar',
  'ctxPercent',
  'ctxFree',
  'ctxWindow',
  'time',
  'apiTime',
  'lines',
] as const;
export type ContextIndicatorField = (typeof CONTEXT_INDICATOR_FIELD_KEYS)[number];

/** Sensible default subset shown the first time a user enables the badge. */
export const DEFAULT_CONTEXT_INDICATOR_FIELDS: ContextIndicatorField[] = [
  'model',
  'ctxBar',
  'ctxPercent',
  'ctxWindow',
];

export const ContextIndicatorSettingsSchema = z.object({
  /** Master switch — default off, the user opts in (see spec CUI-2). */
  enabled: z.boolean(),
  /** Which `CONTEXT_INDICATOR_FIELD_KEYS` to render, in list order. Kept as a
   * loose `string[]` (not an enum) so a field added in a newer build doesn't
   * make an older `settings.json` fail to parse. */
  fields: z.array(z.string()),
});
export type ContextIndicatorSettings = z.infer<typeof ContextIndicatorSettingsSchema>;

export const SessionHistorySettingsSchema = z.object({
  /** Master switch — default off, the user opts in. When on, session
   * transcripts are kept on disk after the session is removed (and across
   * boot sweeps), and `pty` sessions get a daemon-side transcript too. When
   * off, transcripts are observability-only: they live and die with the
   * session (and `pty` sessions write none). */
  enabled: z.boolean(),
});
export type SessionHistorySettings = z.infer<typeof SessionHistorySettingsSchema>;

/** User-configurable app settings, persisted daemon-side in `settings.json`
 * (see `agent-host/src/managers/settings-manager.ts`) — shared across every window,
 * unlike UI-only preferences (theme, locale) which live in each window's own
 * `localStorage` and never touch the daemon. */
export const AppSettingsSchema = z.object({
  git: GitSettingsSchema,
  onboarding: OnboardingSettingsSchema,
  /** Per-adapter launch customization, keyed by `AgentAdapter.id` — a
   * missing entry means "use that adapter's own defaults" (every declared
   * field's own `default`, no extra args). Deliberately adapter-agnostic:
   * a brand-new adapter needs no change here, just its own entry appearing
   * once the user configures it. */
  adapterLaunchOptions: z.record(z.string(), AdapterLaunchOptionsSchema),
  /** Global worktree setup script paths (files or directories) run right
   * after every `worktree add`, before the agent launches — arbitrary paths
   * the user typed (e.g. `~/scripts/boot.sh`), so trusted by provenance. A
   * directory expands to its sorted `*.sh` children. Runs before per-project
   * (`ProjectInfo.setupScripts`) and committed (`.moide/setup*`) scripts.
   * `.default([])` keeps older `settings.json` parseable. */
  worktreeSetup: z.array(z.string()).default([]),
  /** Per-repo trust decisions for *committed* setup scripts (`.moide/setup.d/*.sh`
   * + `.moide/setup.sh`), keyed by the repo's canonical (realpath) path.
   * Committed scripts arrive via `git pull`, so they only run once the user
   * has explicitly trusted that repo (VS Code workspace-trust model). Typed
   * paths are never gated. `.default({})` keeps older files parseable. */
  setupTrust: z.record(z.string(), z.boolean()).default({}),
  /** Native per-session usage badge in the pane header (context %, model,
   * tokens window, time, lines). Opt-in and field-configurable. Adapter-generic
   * — the daemon only relays a `SessionInfo.usage` bag; how it's produced is the
   * adapter's business. `.default(...)` keeps older `settings.json` parseable. */
  contextIndicator: ContextIndicatorSettingsSchema.default({
    enabled: false,
    fields: DEFAULT_CONTEXT_INDICATOR_FIELDS,
  }),
  /** Which session backend the daemon uses at startup — `'auto'` (the default)
   * keeps today's behavior of detecting tmux and using it when available,
   * falling back to pty; `'pty'` skips tmux detection entirely so a user with
   * tmux installed can still opt out. Read only at daemon boot; changing it
   * never migrates existing sessions (Settings shows a "restart required"
   * hint). `.default('auto')` keeps older `settings.json` parseable. */
  backendPreference: z.enum(['auto', 'pty']).default('auto'),
  /** Durable local session history (see `SessionHistorySettingsSchema`).
   * Backend-generic: tmux transcripts come from `pipe-pane`, pty ones from a
   * daemon-side tee — the UI never needs to know which. `.default(...)` keeps
   * older `settings.json` parseable. */
  sessionHistory: SessionHistorySettingsSchema.default({ enabled: false }),
  /** Auto-composition tuning. `maxWorkers` caps the worker fronts a drafted
   * team plan proposes (deterministic tier merges the smallest fronts; the
   * planner bounds its prompt). `.default(...)` keeps older `settings.json`
   * parseable. */
  teamComposition: z.object({ maxWorkers: z.number() }).default({ maxWorkers: 5 }),
  /** Team-wide role instruction templates, one optional markdown string per
   * role. A blank/absent role falls through to the built-in default; a set one
   * becomes the base the daemon renders (below any per-team or per-member
   * override). `.default({})` keeps older `settings.json` parseable. */
  roleInstructions: RoleInstructionTemplatesSchema.default({}),
});
export type AppSettings = z.infer<typeof AppSettingsSchema>;

/** Content of the daemon.json file written by agent-host in configDir. */
export const DaemonInfoSchema = z.object({
  port: z.number(),
  token: z.string(),
  pid: z.number(),
  protocolVersion: z.number(),
  startedAt: z.number(),
});
export type DaemonInfo = z.infer<typeof DaemonInfoSchema>;
