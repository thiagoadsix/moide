import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { slugBranch, type TeamInfo, type TeamMemberInfo, type TeamRole } from '@moide/protocol';
import type { SessionBackendDriver } from '../backends/types.js';
import { configDir, readJsonFile, writeJsonFile } from '../lib/config.js';
import { builtinRoleTemplates, renderInstruction } from '../lib/role-templates.js';
import type { SessionManager, Subscriber } from './session-manager.js';
import type { WorkspaceManager } from './workspace-manager.js';

export class TeamError extends Error {
  constructor(
    public code: string,
    message: string,
    /** Interpolation values for the UI's translated copy of this code — see
     * `params` on the `error` protocol message. */
    public params?: Record<string, string>,
  ) {
    super(message);
    this.name = 'TeamError';
  }
}

/** The only agent adapter that ships today. Members are always claude-code in
 * etapa 1; kept as a named constant so the future "pick your agent" seam is a
 * one-line change here, not a hunt through string literals. */
const TEAM_ADAPTER_ID = 'claude-code';

/** Persisted team records — lives beside `sessions.json` in the config dir.
 * The path helper is local rather than in `lib/config.ts` because this
 * manager is the file's only reader/writer; nothing else needs the contract. */
const TEAMS_FILE = 'teams.json';
function teamsFilePath(): string {
  return path.join(configDir(), TEAMS_FILE);
}

interface ManagedTeam {
  info: TeamInfo;
}

/**
 * A team — a daemon-level grouping of member sessions on ONE shared workspace
 * worktree, never a tmux construct (spec TEAM-02). Owns team records and the
 * member fan-out only; the worktree comes from `WorkspaceManager.createCore`
 * (agent-less core) and every member IS a normal session spawned through
 * `SessionManager.create` — attach/replay/watchers all reuse the existing
 * pipeline, nothing here duplicates session state. Each member's immutable
 * tmux `#{session_id}` is deliberately NOT copied onto the team record:
 * `SessionManager.backendNativeId(sessionId)` is the single source for it.
 */
export class TeamManager {
  private teams = new Map<string, ManagedTeam>();

  constructor(
    private sessionManager: SessionManager,
    private workspaceManager: WorkspaceManager,
    /** Global listeners (all connections) for lifecycle events. */
    private broadcastAll: Subscriber,
    /** The same driver instance `SessionManager` holds — needed here ONLY
     * for detached `sendKeys` (front-text delivery, spec TEAM-04); every
     * other session operation stays behind `SessionManager`. */
    private driver: SessionBackendDriver,
  ) {}

  list(): TeamInfo[] {
    return [...this.teams.values()].map((t) => t.info);
  }

  /**
   * Creates a team: one workspace worktree (branch `team/<slug>` off
   * `baseBranch`) plus one member session per entry. Validation is
   * authoritative here — the wizard enforces the same rules, but the wire is
   * open to any client. Member spawns are gated on the workspace's setup
   * scripts finishing (workers need `node_modules` etc. before they start).
   *
   * Partial failure (spec P1 AC6): a member that fails to spawn is recorded
   * as `failed-to-start`, the REMAINING members still spawn, the team record
   * is kept, and ONE `TeamError` is thrown at the end so the server surfaces
   * a typed `error` — no silent partial state; spawned members stay running.
   * The UI learns of the partially-created team via the `team.updated`
   * broadcasts emitted as each member comes up (and via `team.list`).
   */
  async create(opts: {
    name: string;
    repoPath: string;
    baseBranch: string;
    members: { name: string; role: TeamRole; front?: string }[];
    cols: number;
    rows: number;
  }): Promise<TeamInfo> {
    const name = opts.name.trim();
    if (!name) {
      throw new TeamError('invalid_team_name', 'Team name is required.');
    }
    if (opts.members.length === 0) {
      throw new TeamError('no_members', 'A team needs at least one member.');
    }
    // Exactly-one-lead invariant (fan-out is the only topology in etapa 1).
    // A lead-only team is valid — workers/reviewer are optional in any count.
    const leadCount = opts.members.filter((m) => m.role === 'lead').length;
    if (leadCount !== 1) {
      throw new TeamError(
        'exactly_one_lead',
        `A team needs exactly one lead (got ${leadCount}).`,
        { count: String(leadCount) },
      );
    }
    for (const member of opts.members) {
      if (!member.name.trim()) {
        throw new TeamError('invalid_member_name', 'Every member needs a name.');
      }
    }

    // De-collide against teams the daemon already knows (including `ended`
    // ones — their branch/worktree may still exist on disk, and reusing the
    // slug would silently check the old branch back out). Suffix, never
    // overwrite (spec Edge Cases). Collisions with branches/worktrees created
    // OUTSIDE the daemon are the backstop below: `createCore` rejects them
    // with its own typed `WorkspaceError` codes.
    const teamSlug = uniqueSlug(slugBranch(name), (candidate) =>
      [...this.teams.values()].some((t) => t.info.branch === `team/${candidate}`),
    );
    const branch = `team/${teamSlug}`;

    // Workspace anchor first — throws the shared typed `WorkspaceError` codes
    // (not_a_repo, branch_checked_out_*, base_branch_not_found…) before any
    // member exists, so a bad repo/branch never leaves a partial team.
    const { workspace, setupSession, setupDone } = await this.workspaceManager.createCore({
      repoPath: opts.repoPath,
      branch,
      baseBranch: opts.baseBranch,
      adapterId: TEAM_ADAPTER_ID,
      cols: opts.cols,
      rows: opts.rows,
    });
    if (setupSession) {
      // The transient setup session has no request of its own to reply to
      // (the pending `team.create` answers with the team), so it's broadcast
      // — same pattern as `WorkspaceManager.launchAgentAfterSetup` — letting
      // the user watch setup stream instead of a silent pause.
      this.broadcastAll({ type: 'session.created', requestId: randomUUID(), session: setupSession });
    }

    // Gate the fan-out on setup: 0 = succeeded, null = nothing ran; any other
    // code means the worktree isn't usable yet, so NO member spawns — the
    // worktree and setup logs stay for inspection/re-run (same posture as
    // `workspace.create`, where the agent simply doesn't launch). No team
    // record either: nothing started, so there is no partial state to keep.
    const setupCode = await setupDone;
    if (setupCode !== 0 && setupCode !== null) {
      throw new TeamError(
        'team_setup_failed',
        `Setup scripts exited with code ${setupCode} — no team members were started. Fix the setup and try again.`,
        { code: String(setupCode) },
      );
    }

    // Registered BEFORE the fan-out so the record exists the moment the first
    // member can (spec Edge Cases: a daemon killed mid-fan-out must leave a
    // findable team, not orphan sessions) and so each `team.updated` below
    // broadcasts a team `list()` already returns.
    const teamId = randomUUID();
    const managed: ManagedTeam = {
      info: {
        id: teamId,
        name,
        workspaceId: workspace.id,
        branch,
        // The resolved base (createCore fills defaults for a blank one), so
        // the record never stores an empty string the reviewer template and
        // etapa-4 gates would have to re-resolve.
        baseBranch: workspace.baseBranch,
        members: [],
        status: 'active',
        createdAt: Date.now(),
      },
    };
    this.teams.set(teamId, managed);
    this.persist();

    const usedMemberSlugs = new Set<string>();
    const failed: { name: string; detail: string }[] = [];
    for (const member of opts.members) {
      const memberName = member.name.trim();
      // Member slugs are only used inside `<teamSlug>--<memberSlug>` naming,
      // so de-collision is local to this team (two members typed "worker"
      // must not race for one tmux session name).
      const memberSlug = uniqueSlug(slugBranch(memberName), (c) => usedMemberSlugs.has(c));
      usedMemberSlugs.add(memberSlug);

      // Rendered BEFORE spawning so a failed-to-start member still records
      // the exact instruction it would have launched with — a later respawn
      // must reuse this text verbatim, never a re-render from current
      // defaults (TEAM-08 AC2). `ownedPaths` is empty in etapa 1:
      // auto-composition (frentes → paths) is etapa 5.
      const renderedInstruction = renderInstruction(builtinRoleTemplates[member.role], {
        team: name,
        workspace: workspace.worktreePath,
        branch,
        name: memberName,
        front: member.front,
        ownedPaths: '',
      });

      let record: TeamMemberInfo;
      try {
        const session = await this.sessionManager.create({
          adapterId: TEAM_ADAPTER_ID,
          cwd: workspace.worktreePath,
          name: memberName,
          cols: opts.cols,
          rows: opts.rows,
          roleInstruction: renderedInstruction,
          backendSessionName: `${teamSlug}--${memberSlug}`,
          tags: { team: teamSlug, role: member.role, member: memberSlug },
        });
        // Same reason as the setup session above: no request to reply to, so
        // the broadcast is what puts the member's session in every client's
        // session list (the roster joins on `sessionId` against it).
        this.broadcastAll({ type: 'session.created', requestId: randomUUID(), session });
        if (member.front) {
          // Right after spawn (decision D4) — `deliverFront` never throws, so
          // a failed delivery can't fall into the catch below and flip a
          // running member to `failed-to-start`.
          await this.deliverFront(session.id, member.front, memberName);
        }
        record = {
          id: randomUUID(),
          name: memberName,
          role: member.role,
          sessionId: session.id,
          front: member.front,
          renderedInstruction,
          spawnStatus: 'running',
        };
      } catch (err) {
        // Partial failure: record and CONTINUE — the members after this one
        // still get their chance, and the ones already running stay running.
        // `sessionId: ''` means "no session": a `SessionManager.create` throw
        // registers nothing, so there is no session id to keep (the id it
        // mints internally never left it).
        failed.push({
          name: memberName,
          detail: err instanceof Error ? err.message : String(err),
        });
        record = {
          id: randomUUID(),
          name: memberName,
          role: member.role,
          sessionId: '',
          front: member.front,
          renderedInstruction,
          spawnStatus: 'failed-to-start',
        };
      }
      managed.info = { ...managed.info, members: [...managed.info.members, record] };
      this.persist();
      this.broadcastAll({ type: 'team.updated', team: managed.info });
    }

    if (failed.length > 0) {
      // ONE typed error for the whole fan-out (spec P1 AC6) — thrown AFTER
      // the team record is complete, so the `team.create` request fails
      // loudly while the team itself (with its `failed-to-start` markers)
      // remains listable and its live members keep running.
      throw new TeamError(
        'member_spawn_failed',
        `Team "${name}" was created, but ${failed.length} of ${opts.members.length} member(s) failed to start: ${failed
          .map((f) => f.name)
          .join(', ')}. (${failed[0].detail})`,
        { team: name, members: failed.map((f) => f.name).join(', ') },
      );
    }
    return managed.info;
  }

  /** Best-effort delivery of a member's front text as its FIRST message
   * (spec TEAM-04): straight after spawn via the driver's detached
   * `sendKeys`, targeted by the immutable tmux `#{session_id}`. Silently
   * skipped when the driver can't address detached sessions (`pty` has no
   * `sendKeys`) or no native id was captured; a failed delivery is logged
   * and swallowed — it must NEVER fail the member or the team (decision
   * D4), and `front` stays persisted on the member record regardless, so
   * nothing is lost. The agent TUI may not be ready to receive input yet;
   * readiness detection is etapa 2 (pipe-pane) — documented limitation,
   * not a bug. */
  private async deliverFront(sessionId: string, front: string, memberName: string): Promise<void> {
    try {
      if (!this.driver.sendKeys) return;
      const nativeId = this.sessionManager.backendNativeId(sessionId);
      if (!nativeId) return;
      await this.driver.sendKeys(nativeId, front);
    } catch (err) {
      console.error(`[team-manager] front delivery to member "${memberName}" failed:`, err);
    }
  }

  /**
   * Restores persisted teams on daemon startup. MUST run after
   * `SessionManager.reconcile()` (index.ts enforces the order): membership
   * resolves against session liveness, so the session map has to be settled
   * first. A member is live when its session came back and is still
   * `running`; a team with ZERO live members — tmux server died
   * (reboot/logout), or the daemon was killed between workspace creation and
   * the first spawn (spec Edge Cases) — is marked `ended` but KEPT: ended
   * teams still list (spec TEAM-08 AC3, no zombie teams but no silent
   * disappearance either) and the worktree is left intact — the user's code
   * is sacred, nothing here ever touches git. `ended` is terminal: a
   * previously-ended record never resurrects even if a session id happens to
   * be reused. Member records (including `renderedInstruction`, which a
   * future respawn must reuse verbatim — TEAM-08 AC2) round-trip untouched.
   * No broadcasts: the server isn't up yet, the first `team.list` carries
   * the result. Also a no-op cleanup point: re-persisting normalizes the
   * file after resolution.
   */
  reconcile(): void {
    const persisted = readJsonFile<TeamInfo[]>(teamsFilePath(), []);
    if (persisted.length === 0) return;
    const liveSessionIds = new Set(
      this.sessionManager
        .list()
        .filter((s) => s.status === 'running')
        .map((s) => s.id),
    );
    let regrouped = 0;
    let ended = 0;
    for (const entry of persisted) {
      // `failed-to-start` members carry `sessionId: ''`, which never matches
      // a live session — they can't keep a team alive on their own.
      const hasLiveMember = entry.members.some((m) => liveSessionIds.has(m.sessionId));
      const status = entry.status === 'ended' || !hasLiveMember ? 'ended' : 'active';
      if (status === 'ended') ended++;
      else regrouped++;
      this.teams.set(entry.id, { info: { ...entry, status } });
    }
    console.log(`[team-manager] reconcile: ${regrouped} regrouped, ${ended} ended (no live members)`);
    this.persist();
  }

  /** Persists every team record to `teams.json` — same shape of call-site
   * discipline as `SessionManager.persist()` (invoked after every record
   * mutation; no batching, mutations are low-frequency user events). Unlike
   * sessions, ALL teams are written regardless of backend or status: `ended`
   * teams must keep listing across restarts (spec TEAM-08 AC3 / TEAM-09,
   * even under pty), and `TeamInfo` is already plain JSON — the in-memory
   * record IS the persisted shape, so `renderedInstruction` round-trips
   * verbatim for a future respawn (TEAM-08 AC2). */
  private persist(): void {
    writeJsonFile(teamsFilePath(), this.list());
  }
}

// ---------------------------------------------------------------------------
// Slug helpers (module-level — no instance state)
// ---------------------------------------------------------------------------

/** First of `base`, `base-2`, `base-3`… for which `taken` is false — the
 * suffix-never-overwrite rule from the spec's Edge Cases. */
function uniqueSlug(base: string, taken: (candidate: string) => boolean): string {
  if (!taken(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!taken(candidate)) return candidate;
  }
}
