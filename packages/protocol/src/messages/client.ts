import { z } from 'zod';
import {
  AppSettingsSchema,
  GateKindSchema,
  RoleInstructionTemplatesSchema,
  TeamRoleSchema,
} from '../entities.js';

/** Client -> Daemon. */
export const ClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('session.create'),
    requestId: z.string(),
    adapterId: z.string(),
    cwd: z.string().optional(),
    /** Set at launch (e.g. via Claude Code's `-n/--name`) rather than
     * renamed after the fact — see the daemon's `SessionManager.create`. */
    name: z.string().optional(),
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
  }),
  z.object({ type: z.literal('session.list'), requestId: z.string() }),
  z.object({
    type: z.literal('session.attach'),
    sessionId: z.string(),
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
  }),
  z.object({ type: z.literal('session.detach'), sessionId: z.string() }),
  z.object({ type: z.literal('session.input'), sessionId: z.string(), data: z.string() }),
  z.object({
    type: z.literal('session.resize'),
    sessionId: z.string(),
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
  }),
  /** Kills the process of a running session. */
  z.object({ type: z.literal('session.kill'), sessionId: z.string() }),
  /** Removes an already-exited session from the list. */
  z.object({ type: z.literal('session.remove'), sessionId: z.string() }),
  /** Sets the display title directly, bypassing the PTY entirely — for
   * adapters with no internal "name" state of their own to keep in sync
   * (e.g. a plain shell), unlike Claude Code's `/rename`, which has to be
   * typed into the PTY so Claude Code's own state changes too, not just
   * ours (see the UI's `renameSession`). Also sidesteps the title-watcher
   * race a themed shell prompt can otherwise win by re-emitting its own OSC
   * title on the very next prompt redraw. */
  z.object({ type: z.literal('session.rename'), sessionId: z.string(), title: z.string() }),
  /** A file (typically an image) dropped onto a terminal pane — the browser
   * doesn't expose a real filesystem path for a dropped `File` (and Tauri's
   * own native drag-drop is off, see `dragDropEnabled` in tauri.conf.json —
   * needed for the sidebar's own session drag-and-drop), so the daemon
   * writes the bytes to a temp file and hands back a real path the UI can
   * type into the terminal, same as dropping a file onto a native terminal
   * app. `dataBase64` is capped server-side, see `SessionManager.dropFile`. */
  z.object({
    type: z.literal('session.dropFile'),
    requestId: z.string(),
    sessionId: z.string(),
    name: z.string(),
    dataBase64: z.string(),
  }),
  /** Asks for the tail of a session's plain-text transcript. Answered with
   * `session.transcript.result`; `maxBytes` is clamped server-side. */
  z.object({
    type: z.literal('session.transcript'),
    requestId: z.string(),
    sessionId: z.string(),
    maxBytes: z.number().int().positive().optional(),
  }),
  /** Asks for a one-shot snapshot of the session's visible pane, for roster
   * thumbnails. Answered with `session.preview.result`. */
  z.object({
    type: z.literal('session.preview'),
    requestId: z.string(),
    sessionId: z.string(),
  }),
  /** Delivers `text` to a session's pane and submits it (trailing Enter),
   * multiline-safe via bracketed paste. Answered with `session.sendText.result`;
   * `ok:false` (no typed error) when the backend can't take detached input. */
  z.object({
    type: z.literal('session.sendText'),
    requestId: z.string(),
    sessionId: z.string(),
    text: z.string(),
  }),
  /** Sends the adapter's interrupt byte sequence to a session — fire-and-forget,
   * no reply (same posture as `session.input`). */
  z.object({ type: z.literal('session.interrupt'), sessionId: z.string() }),
  /** Respawns an EXITED tmux session's pane in place (tmux reruns the original
   * argv). Answered with `session.respawn.result`; typed errors for a running
   * session, a pty backend, or an ended team. */
  z.object({
    type: z.literal('session.respawn'),
    requestId: z.string(),
    sessionId: z.string(),
  }),
  /** Creates a git worktree on `branch` (off `baseBranch`, defaults to the
   * repo's current branch) and launches a linked session inside it. The
   * worktree's path is computed by the daemon, always under
   * `<repoPath>/.worktrees/` — never supplied by the client. */
  z.object({
    type: z.literal('workspace.create'),
    requestId: z.string(),
    repoPath: z.string(),
    branch: z.string(),
    baseBranch: z.string().optional(),
    /** Set when created via "New workspace from this branch" on an existing
     * workspace row — see `WorkspaceInfoSchema.parentWorkspaceId`. */
    parentWorkspaceId: z.string().optional(),
    adapterId: z.string(),
    /** Name for the bundled initial session — see `session.create`'s `name`. */
    name: z.string().optional(),
    /** Set when the create dialog's "trust & run committed scripts" checkbox
     * is ticked — persists trust for this repo (see `AppSettings.setupTrust`)
     * so its `.moide/setup*` scripts run now and on every future create. */
    trustRepoSetup: z.boolean().optional(),
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
  }),
  z.object({ type: z.literal('workspace.list'), requestId: z.string() }),
  /** Resolves which setup scripts would run for `repoPath` (given current
   * trust), for the create dialog's transparency list + trust checkbox. */
  z.object({ type: z.literal('setup.resolve'), requestId: z.string(), repoPath: z.string() }),
  /** Re-runs worktree setup scripts on an existing workspace (the "Re-run
   * setup" action offered after a setup script failed) — spawns a fresh
   * setup session in its worktree and, on success, launches the workspace's
   * agent. */
  z.object({
    type: z.literal('workspace.runSetup'),
    requestId: z.string(),
    workspaceId: z.string(),
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
  }),
  /** Lists local branches of `repoPath`, for the base-branch picker in the
   * create-workspace form. */
  z.object({ type: z.literal('workspace.branches'), requestId: z.string(), repoPath: z.string() }),
  /** `git init` + an initial empty commit at `repoPath` — offered by the UI
   * when `workspace.create` fails with the `not_a_repo` error code, so the
   * user isn't stuck typing/browsing to a path that doesn't have git yet. */
  z.object({ type: z.literal('workspace.initRepo'), requestId: z.string(), repoPath: z.string() }),
  /** Fetches + rebases the workspace onto its base branch. */
  z.object({ type: z.literal('workspace.sync'), requestId: z.string(), workspaceId: z.string() }),
  /** Kills the linked session (if running) then removes the worktree. */
  z.object({ type: z.literal('workspace.remove'), workspaceId: z.string() }),
  /** Pins `repoPath` as a project — idempotent, returns the existing entry
   * if already pinned. */
  z.object({ type: z.literal('project.add'), requestId: z.string(), repoPath: z.string() }),
  /** Blocked (see `workspace.remove.blocked`-style errors) while the project
   * still has any workspace — never cascades into deleting worktrees. */
  z.object({ type: z.literal('project.remove'), projectId: z.string() }),
  /** Replaces a project's per-project setup script paths
   * (`ProjectInfo.setupScripts`). Broadcasts `project.updated`. */
  z.object({
    type: z.literal('project.setSetup'),
    projectId: z.string(),
    scripts: z.array(z.string()),
  }),
  /** Creates a team of member sessions sharing ONE worktree. The worktree
   * source is exactly one of: `baseBranch` (mint a fresh `team/<slug>` worktree
   * off it) or `workspaceId` (ADOPT an existing workspace — the team runs on
   * that workspace's branch, no new branch, no merge phase). `workspaceId` wins
   * if both arrive; neither ⇒ typed `missing_worktree_source`. Exactly one
   * `lead` member (fan-out); the wizard enforces it, the daemon re-validates.
   * Answered with `team.created` or a typed `error`. */
  z.object({
    type: z.literal('team.create'),
    requestId: z.string(),
    name: z.string(),
    repoPath: z.string(),
    /** Mint a fresh `team/<slug>` worktree off this branch — exclusive with
     * `workspaceId`. */
    baseBranch: z.string().optional(),
    /** Adopt this existing workspace's worktree + branch instead of minting one
     * — exclusive with `baseBranch`. */
    workspaceId: z.string().optional(),
    members: z.array(
      z.object({
        name: z.string(),
        role: TeamRoleSchema,
        /** Front/task text delivered as the member's first message after
         * spawn (best-effort) — omitted when the wizard left it blank. */
        front: z.string().optional(),
        /** Wizard-edited role instruction (system prompt) — launches verbatim
         * in place of the daemon-rendered default template when present. */
        roleInstruction: z.string().optional(),
        /** Owned paths (space-separated) for this member — auto-composition
         * provenance; drives the reviewer's per-front `git diff -- <paths>`. */
        ownedPaths: z.string().optional(),
      })
    ),
    /** Team-level role-template override (lead/worker/reviewer), captured from
     * the wizard's per-team editor. Distinct from each member's verbatim
     * `roleInstruction` above: this is a BASE TEMPLATE (still holds `{{vars}}`)
     * the daemon renders, and it outranks the global Settings template but sits
     * below a member's verbatim override. `.optional()` — omitted when the user
     * customized nothing. */
    roleInstructions: RoleInstructionTemplatesSchema.optional(),
  }),
  z.object({ type: z.literal('team.list'), requestId: z.string() }),
  /** Removes an ENDED team's record (typed error `team_active` otherwise) and
   * best-effort removes its exited member sessions. The worktree/branch are
   * never touched — once no team owns the workspace it reappears in the
   * Sessions tab, where `workspace.remove` already handles it. Broadcasts
   * `team.removed`. */
  z.object({ type: z.literal('team.remove'), teamId: z.string() }),
  /** Fans `text` out to every RUNNING member of a team (the per-member
   * `session.sendText` path). Answered with `team.broadcast.result` carrying a
   * per-member delivery outcome; partial failures don't abort the fan-out. */
  z.object({
    type: z.literal('team.broadcast'),
    requestId: z.string(),
    teamId: z.string(),
    text: z.string(),
  }),
  /** Merges the team's branch into its base branch (`--no-ff`) once its gates
   * allow it. Answered with `team.merge.result` carrying `ok` and, on failure,
   * a `reason` (e.g. dirty worktree, merge conflict) — never throws. */
  z.object({
    type: z.literal('team.merge'),
    requestId: z.string(),
    teamId: z.string(),
  }),
  /** Force-satisfies a team's gate, releasing whatever it was blocking even
   * with members still outstanding — fire-and-forget, no reply (same posture
   * as `session.interrupt`); the resulting gate state rides the next
   * `team.updated` broadcast. */
  z.object({
    type: z.literal('team.gate.force'),
    teamId: z.string(),
    kind: GateKindSchema,
  }),
  /** Asks the daemon to draft a team composition (workers + fronts + lead
   * briefing) from user-supplied context: repo-relative/absolute file paths
   * and/or http(s) links. Answered with `team.suggestion` or a typed `error`
   * — nothing is created; the wizard applies the draft to its form for the
   * user to review. Adapter-agnostic on the wire; the daemon currently
   * drafts via the first available agent CLI (see `team-suggest.ts`). */
  z.object({
    type: z.literal('team.suggest'),
    requestId: z.string(),
    repoPath: z.string(),
    context: z.array(z.string()).min(1),
    /** UI locale (e.g. `pt-BR`) so the drafted fronts match the user's language. */
    locale: z.string().optional(),
  }),
  /** Replaces the whole settings object — the client always sends its full,
   * locally-merged copy rather than a sparse patch, so there's no server-side
   * partial-merge to get wrong (a nested field like `claudeCode.extraArgs`
   * silently reverting to its default because a patch only touched
   * `claudeCode.permissionMode` is exactly the bug this avoids). No
   * `requestId`/direct reply (same as `workspace.remove`/`project.remove`):
   * the daemon broadcasts `settings.updated` either way, which every
   * connection (including the sender) applies to its local state. */
  z.object({
    type: z.literal('settings.update'),
    settings: AppSettingsSchema,
  }),
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;
