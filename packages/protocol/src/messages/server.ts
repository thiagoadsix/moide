import { z } from 'zod';
import {
  AdapterInfoSchema,
  SessionInfoSchema,
  WorkspaceInfoSchema,
  ProjectInfoSchema,
  SetupScriptSchema,
  AppSettingsSchema,
  TeamInfoSchema,
} from '../entities.js';

/** Daemon -> Client. */
export const ServerMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hello'),
    protocolVersion: z.number(),
    daemonVersion: z.string(),
    backend: z.enum(['pty', 'tmux']),
    adapters: z.array(AdapterInfoSchema),
    sessions: z.array(SessionInfoSchema),
    /** Last-known cached status — the client should follow up with a
     * `workspace.list` request for a freshly-recomputed read. */
    workspaces: z.array(WorkspaceInfoSchema),
    projects: z.array(ProjectInfoSchema),
    settings: AppSettingsSchema,
  }),
  z.object({
    type: z.literal('session.created'),
    requestId: z.string(),
    session: SessionInfoSchema,
  }),
  z.object({
    type: z.literal('session.dropFile.result'),
    requestId: z.string(),
    path: z.string(),
  }),
  z.object({
    type: z.literal('session.list.result'),
    requestId: z.string(),
    sessions: z.array(SessionInfoSchema),
  }),
  /** Recent scrollback sent right after an attach. */
  z.object({ type: z.literal('session.replay'), sessionId: z.string(), data: z.string() }),
  z.object({ type: z.literal('session.output'), sessionId: z.string(), data: z.string() }),
  z.object({
    type: z.literal('session.exit'),
    sessionId: z.string(),
    exitCode: z.number().nullable(),
  }),
  /** Reply to `session.transcript` — `truncated` flags that the transcript
   * was longer than the returned tail. */
  z.object({
    type: z.literal('session.transcript.result'),
    requestId: z.string(),
    sessionId: z.string(),
    text: z.string(),
    truncated: z.boolean(),
  }),
  /** Reply to `session.preview` — a plain-text snapshot of the visible pane. */
  z.object({
    type: z.literal('session.preview.result'),
    requestId: z.string(),
    sessionId: z.string(),
    text: z.string(),
  }),
  /** Reply to `session.sendText` — `ok:false` is benign absence (dead pane, a
   * pty that couldn't take the input); caller mistakes come as typed `error`. */
  z.object({
    type: z.literal('session.sendText.result'),
    requestId: z.string(),
    sessionId: z.string(),
    ok: z.boolean(),
  }),
  /** Reply to `session.respawn` — `ok:false` when the pane is gone (killed, tmux
   * server died); a successful resurrection also arrives as `session.updated`. */
  z.object({
    type: z.literal('session.respawn.result'),
    requestId: z.string(),
    sessionId: z.string(),
    ok: z.boolean(),
  }),
  z.object({ type: z.literal('session.updated'), session: SessionInfoSchema }),
  z.object({ type: z.literal('session.removed'), sessionId: z.string() }),
  z.object({
    type: z.literal('workspace.created'),
    requestId: z.string(),
    workspace: WorkspaceInfoSchema,
    session: SessionInfoSchema,
  }),
  z.object({
    type: z.literal('workspace.list.result'),
    requestId: z.string(),
    workspaces: z.array(WorkspaceInfoSchema),
  }),
  z.object({
    type: z.literal('workspace.branches.result'),
    requestId: z.string(),
    branches: z.array(z.string()),
  }),
  /** Reply to `setup.resolve` — `scripts` is what would actually run (given
   * current trust), `hasUntrustedCommitted` flags that committed scripts
   * exist but are being withheld until the repo is trusted. */
  z.object({
    type: z.literal('setup.resolved'),
    requestId: z.string(),
    scripts: z.array(SetupScriptSchema),
    hasUntrustedCommitted: z.boolean(),
  }),
  z.object({
    type: z.literal('workspace.initRepo.result'),
    requestId: z.string(),
    repoPath: z.string(),
  }),
  /** Direct reply to `workspace.sync` — `conflicts` lists the paths still
   * marked unmerged when a rebase stops on a conflict (empty when `ok`). */
  z.object({
    type: z.literal('workspace.sync.result'),
    requestId: z.string(),
    workspaceId: z.string(),
    ok: z.boolean(),
    ahead: z.number(),
    behind: z.number(),
    dirty: z.boolean(),
    conflicts: z.array(z.string()),
  }),
  /** Broadcast whenever a workspace's status changes (e.g. after a sync). */
  z.object({ type: z.literal('workspace.updated'), workspace: WorkspaceInfoSchema }),
  z.object({ type: z.literal('workspace.removed'), workspaceId: z.string() }),
  /** `requestId` is present when this is the direct reply to `project.add`;
   * absent when broadcast as a side effect of auto-pinning a repo the first
   * time a workspace is created against it. */
  z.object({
    type: z.literal('project.added'),
    requestId: z.string().optional(),
    project: ProjectInfoSchema,
  }),
  /** Broadcast whenever a project's stored data changes (e.g. its
   * `setupScripts` were edited). */
  z.object({ type: z.literal('project.updated'), project: ProjectInfoSchema }),
  z.object({ type: z.literal('project.removed'), projectId: z.string() }),
  z.object({
    type: z.literal('team.created'),
    requestId: z.string(),
    team: TeamInfoSchema,
  }),
  z.object({
    type: z.literal('team.list.result'),
    requestId: z.string(),
    teams: z.array(TeamInfoSchema),
  }),
  /** Broadcast whenever a team's stored data changes (e.g. a member's
   * `spawnStatus`, or `status` flipping to `ended`). */
  z.object({ type: z.literal('team.updated'), team: TeamInfoSchema }),
  z.object({ type: z.literal('team.removed'), teamId: z.string() }),
  /** Reply to `team.broadcast` — one entry per RUNNING member at fan-out time
   * (empty `delivered` when the team had zero running members). */
  z.object({
    type: z.literal('team.broadcast.result'),
    requestId: z.string(),
    teamId: z.string(),
    delivered: z.array(z.object({ memberName: z.string(), ok: z.boolean() })),
  }),
  /** Live progress while a `team.suggest` drafts — one summarized step of
   * what the drafting agent is doing right now. `kind` is a stable slug the
   * UI translates (`context`, `started`, `reading`, `searching`, `running`,
   * `browsing`, `tool`, `writing`, `deterministic`); `detail` interpolates
   * into the copy. */
  z.object({
    type: z.literal('team.suggest.progress'),
    requestId: z.string(),
    kind: z.string(),
    detail: z.string().optional(),
  }),
  /** Reply to `team.suggest` — a draft composition the wizard applies to its
   * form for the user to review; the daemon creates nothing here. `reviewer`
   * is the validation brief: the concrete checks against the supplied
   * context that must hold for the work to count as applied. */
  z.object({
    type: z.literal('team.suggestion'),
    requestId: z.string(),
    workers: z.array(
      z.object({
        name: z.string(),
        front: z.string(),
        ownedPaths: z.string().optional(),
        rationale: z.string().optional(),
        taskRefs: z.array(z.string()).optional(),
      }),
    ),
    lead: z.string(),
    reviewer: z.string(),
    source: z.enum(['deterministic', 'planner']).default('planner'),
  }),
  /** Reply to `team.merge` — `ok:false` carries a `reason` (dirty worktree,
   * merge conflict, gates not satisfied); a successful merge also flips the
   * team's `status` to `merged` via a `team.updated` broadcast. */
  z.object({
    type: z.literal('team.merge.result'),
    requestId: z.string(),
    teamId: z.string(),
    ok: z.boolean(),
    reason: z.string().optional(),
  }),
  /** Broadcast whenever `settings.update` is processed — see its doc comment
   * on `ClientMessageSchema`. */
  z.object({ type: z.literal('settings.updated'), settings: AppSettingsSchema }),
  z.object({
    type: z.literal('error'),
    requestId: z.string().optional(),
    code: z.string(),
    /** English fallback for codes the UI has no translated copy for. */
    message: z.string(),
    /** Interpolation values for the UI's own translated copy of known error
     * codes (see `translations.ts`) — the daemon doesn't know the user's
     * locale, so it can't localize `message` itself. */
    params: z.record(z.string(), z.string()).optional(),
  }),
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;
