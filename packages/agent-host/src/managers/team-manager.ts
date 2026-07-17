import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  slugBranch,
  type GateInfo,
  type TeamInfo,
  type TeamMemberInfo,
  type TeamRole,
  type WorkspaceInfo,
} from '@moide/protocol';
import type { SessionBackendDriver } from '../backends/types.js';
import {
  configDir,
  READY_SETTLE_MS,
  READY_TIMEOUT_MS,
  readJsonFile,
  SENDTEXT_MAX_BYTES,
  writeJsonFile,
} from '../lib/config.js';
import { gatesDir } from '../lib/gates.js';
import { renderInstruction, resolveRoleTemplate, type RoleInstructionTemplates } from '../lib/role-templates.js';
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

  /**
   * Lifecycle seam for the GateManager (wired in index.ts, T11): invoked with
   * `'created'` once a team is fully populated in `create()`, and `'removed'`
   * in `remove()`. Kept as an optional hook so TeamManager never constructs or
   * imports GateManager (that ownership lives in index.ts) — the gate layer is
   * a pure add-on, absent when unset (e.g. in tests or the smoke daemon).
   */
  onTeamLifecycle?: (team: TeamInfo, event: 'created' | 'removed') => void;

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
    /** Mint a fresh `team/<slug>` worktree off this branch (the classic path;
     * defaults to the repo's current branch when blank). Ignored when
     * `workspaceId` is set. */
    baseBranch?: string;
    /** Adopt this existing workspace's worktree + branch instead of minting one
     * (spec team-adopt-workspace) — wins over `baseBranch` when both are set. */
    workspaceId?: string;
    members: { name: string; role: TeamRole; front?: string; roleInstruction?: string; ownedPaths?: string }[];
    /** Per-team role-template override (wizard), stored on the record; wins over the global tier. */
    roleInstructions?: RoleInstructionTemplates;
    /** The global Settings templates (server injects `settingsManager.get().roleInstructions`); base below any per-team override. */
    globalRoleInstructions?: RoleInstructionTemplates;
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
    /** Exactly-one-lead invariant (fan-out topology); a lead-only team is valid — workers/reviewer are optional in any count. */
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

    /** De-collide against known teams including `ended` ones — suffix, never
     * overwrite. Names every member (`<teamSlug>--<memberSlug>`) on BOTH worktree
     * sources; only the new-worktree path also uses it for the branch. */
    const teamSlug = uniqueSlug(slugBranch(name), (candidate) =>
      [...this.teams.values()].some((t) => t.info.branch === `team/${candidate}`),
    );

    /** Worktree source: ADOPT an existing workspace (its branch, no new branch,
     * no setup, no merge phase) or MINT a fresh `team/<slug>`. Either resolves to
     * one `workspace` + `branch` the fan-out below shares. */
    let workspace: WorkspaceInfo;
    let branch: string;
    if (opts.workspaceId) {
      const existing = this.workspaceManager.list().find((w) => w.id === opts.workspaceId);
      if (!existing) {
        throw new TeamError('workspace_not_found', 'Workspace não encontrado.');
      }
      if (existing.rebasing) {
        throw new TeamError('workspace_rebasing', 'Finalize o rebase da worktree antes de rodar um time nela.');
      }
      if ([...this.teams.values()].some((t) => t.info.status === 'active' && t.info.workspaceId === existing.id)) {
        throw new TeamError('workspace_has_team', 'Esta worktree já roda um time ativo.', {
          workspace: existing.branch,
        });
      }
      workspace = existing;
      branch = existing.branch;
    } else {
      branch = `team/${teamSlug}`;
      /** Workspace anchor first — typed `WorkspaceError`s fire before any member exists, so a bad repo/branch never leaves a partial team. */
      const created = await this.workspaceManager.createCore({
        repoPath: opts.repoPath,
        branch,
        baseBranch: opts.baseBranch,
        adapterId: TEAM_ADAPTER_ID,
        cols: opts.cols,
        rows: opts.rows,
      });
      workspace = created.workspace;
      if (created.setupSession) {
        /** No request of its own to reply to (the pending `team.create` answers with the team) — broadcast, so the user watches setup stream instead of a silent pause. */
        this.broadcastAll({ type: 'session.created', requestId: randomUUID(), session: created.setupSession });
      }
      /** Fan-out gated on setup (0 = ok, null = nothing ran) — any other code spawns NO member and keeps no team record; the worktree + setup logs stay for inspection/re-run. */
      const setupCode = await created.setupDone;
      if (setupCode !== 0 && setupCode !== null) {
        throw new TeamError(
          'team_setup_failed',
          `Setup scripts exited with code ${setupCode} — no team members were started. Fix the setup and try again.`,
          { code: String(setupCode) },
        );
      }
    }

    /** Registered BEFORE the fan-out — a daemon killed mid-fan-out must leave a findable team (not orphan sessions), and each `team.updated` below must broadcast a team `list()` already returns. */
    const teamId = randomUUID();
    const managed: ManagedTeam = {
      info: {
        id: teamId,
        name,
        workspaceId: workspace.id,
        branch,
        /** Resolved base (createCore fills defaults for a blank one) — the record never stores an empty string later consumers would re-resolve. */
        baseBranch: workspace.baseBranch,
        members: [],
        status: 'active',
        gates: [],
        roleInstructions: opts.roleInstructions,
        createdAt: Date.now(),
      },
    };
    this.teams.set(teamId, managed);
    this.persist();

    const usedMemberSlugs = new Set<string>();
    const failed: { name: string; detail: string }[] = [];
    for (const member of opts.members) {
      const memberName = member.name.trim();
      /** Member slugs only exist inside `<teamSlug>--<memberSlug>` naming — de-collision is local to this team. */
      const memberSlug = uniqueSlug(slugBranch(memberName), (c) => usedMemberSlugs.has(c));
      usedMemberSlugs.add(memberSlug);

      /** Resolved BEFORE spawning so a failed-to-start member still records the exact instruction it would have launched with — a later respawn reuses this text verbatim (TEAM-08 AC2). A wizard-edited `roleInstruction` launches verbatim in place of the rendered default. */
      const base = resolveRoleTemplate(member.role, opts.roleInstructions, opts.globalRoleInstructions);
      const renderedInstruction = member.roleInstruction?.trim()
        ? member.roleInstruction
        : renderInstruction(base, {
            team: name,
            workspace: workspace.worktreePath,
            branch,
            name: memberName,
            nameSlug: memberSlug,
            front: member.front,
            ownedPaths: member.ownedPaths ?? '',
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
          tags: {
            team: teamSlug,
            role: member.role,
            member: memberSlug,
            ...(member.ownedPaths?.trim() ? { owns: member.ownedPaths.trim() } : {}),
          },
          env: {
            MOIDE_MEMBER_SLUG: memberSlug,
            MOIDE_GATES_DIR: gatesDir(workspace.worktreePath),
          },
        });
        /** Broadcast (no request to reply to) — this is what puts the member's session in every client's list; the roster joins on `sessionId` against it. */
        this.broadcastAll({ type: 'session.created', requestId: randomUUID(), session });
        if (member.front) {
          /** Fire-and-forget: the OBS-06 readiness gate inside `deliverFront` waits up
           * to READY_TIMEOUT_MS — awaiting here would serialize the member fan-out.
           * Safe to drop: `deliverFront` never throws (decision D4). */
          void this.deliverFront(session.id, member.front, memberName);
        }
        record = {
          id: randomUUID(),
          name: memberName,
          role: member.role,
          slug: memberSlug,
          sessionId: session.id,
          front: member.front,
          ownedPaths: member.ownedPaths,
          renderedInstruction,
          spawnStatus: 'running',
        };
      } catch (err) {
        /** Partial failure: record and CONTINUE — later members still get their chance, running ones stay running. `sessionId: ''` means "no session ever registered". */
        failed.push({
          name: memberName,
          detail: err instanceof Error ? err.message : String(err),
        });
        record = {
          id: randomUUID(),
          name: memberName,
          role: member.role,
          slug: memberSlug,
          sessionId: '',
          front: member.front,
          ownedPaths: member.ownedPaths,
          renderedInstruction,
          spawnStatus: 'failed-to-start',
        };
      }
      managed.info = { ...managed.info, members: [...managed.info.members, record] };
      this.persist();
      this.broadcastAll({ type: 'team.updated', team: managed.info });
    }

    /** Gate seam: the team is now fully populated, so the initial gate set can
     * be built from its membership. Fired even on partial failure (below) —
     * gates track the members that DID start; a re-spawn later re-satisfies. */
    this.onTeamLifecycle?.(managed.info, 'created');

    if (failed.length > 0) {
      /** ONE typed error for the whole fan-out, thrown AFTER the record is complete — the request fails loudly while the team stays listable and live members keep running. */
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

  /** Removes an ENDED team's record — the worktree/branch are never touched
   * (once no team owns the workspace, the Sessions tab lists it again and
   * `workspace.remove` handles the rest). Exited member sessions still
   * listed are removed best-effort so nothing orphan lingers in the UI. */
  remove(teamId: string): void {
    const managed = this.teams.get(teamId);
    if (!managed) return;
    if (managed.info.status !== 'ended') {
      throw new TeamError('team_active', 'Only ended teams can be removed.');
    }
    for (const member of managed.info.members) {
      if (!member.sessionId) continue;
      try {
        this.sessionManager.remove(member.sessionId);
      } catch {}
    }
    this.teams.delete(teamId);
    this.persist();
    this.broadcastAll({ type: 'team.removed', teamId });
    /** Gate seam: stop the team's marker watcher + drop its gate state. */
    this.onTeamLifecycle?.(managed.info, 'removed');
  }

  /** In-memory team record by id (undefined when unknown) — the GateManager's
   * single-source-of-truth read for a team's current `gates`. */
  getTeam(teamId: string): TeamInfo | undefined {
    return this.teams.get(teamId)?.info;
  }

  /** Replaces a team's gate state, persists, and broadcasts `team.updated`
   * (gates ride the existing team message — no dedicated gate message). No-op
   * for an unknown team. */
  setGates(teamId: string, gates: GateInfo[]): void {
    const managed = this.teams.get(teamId);
    if (!managed) return;
    managed.info = { ...managed.info, gates };
    this.persist();
    this.broadcastAll({ type: 'team.updated', team: managed.info });
  }

  /** Sets a team's terminal/lifecycle status (e.g. `'merged'` after T9's merge),
   * persists, and broadcasts `team.updated`. No-op for an unknown team. */
  setStatus(teamId: string, status: TeamInfo['status']): void {
    const managed = this.teams.get(teamId);
    if (!managed) return;
    managed.info = { ...managed.info, status };
    this.persist();
    this.broadcastAll({ type: 'team.updated', team: managed.info });
  }

  /** Fans `text` out to every RUNNING member via `SessionManager.sendText` (the
   * per-member CTL-02 path: sanitize + bracketed paste), collecting a per-member
   * outcome. Never aborts on one failure; an ended team is a typed error, zero
   * running members an empty result (absence). Oversized payloads are rejected
   * up front — a message channel, not a file transfer. */
  async broadcast(teamId: string, text: string): Promise<{ memberName: string; ok: boolean }[]> {
    const managed = this.teams.get(teamId);
    if (!managed) {
      throw new TeamError('team_not_found', 'Team não encontrado.');
    }
    if (managed.info.status === 'ended') {
      throw new TeamError('team_ended', 'Este team já foi encerrado.');
    }
    if (Buffer.byteLength(text, 'utf8') > SENDTEXT_MAX_BYTES) {
      throw new TeamError('payload_too_large', 'Mensagem excede o tamanho máximo.');
    }
    const liveIds = new Set(
      this.sessionManager
        .list()
        .filter((s) => s.status === 'running')
        .map((s) => s.id),
    );
    const delivered: { memberName: string; ok: boolean }[] = [];
    for (const member of managed.info.members) {
      if (!member.sessionId || !liveIds.has(member.sessionId)) continue;
      let ok = false;
      try {
        ok = await this.sessionManager.sendText(member.sessionId, text);
      } catch {
        ok = false;
      }
      delivered.push({ memberName: member.name, ok });
    }
    return delivered;
  }

  /** The status of the team a session belongs to, or `undefined` when it isn't a
   * team member — the respawn route uses it to keep `ended` teams terminal
   * (their members aren't respawnable). */
  memberTeamStatus(sessionId: string): 'active' | 'ended' | 'merged' | undefined {
    for (const managed of this.teams.values()) {
      if (managed.info.members.some((m) => m.sessionId === sessionId)) {
        return managed.info.status;
      }
    }
    return undefined;
  }

  /** Best-effort front delivery as the member's FIRST message (TEAM-04), ready-gated
   * on first-settle so the boot burst can't swallow the Enter; on timeout it sends
   * anyway + logs (OBS-06). Never throws (D4); skipped on pty; `front` persists. */
  private async deliverFront(sessionId: string, front: string, memberName: string): Promise<void> {
    try {
      if (!this.driver.sendKeys) return;
      const outcome = await this.sessionManager.awaitFirstSettle(sessionId, {
        settleMs: READY_SETTLE_MS,
        timeoutMs: READY_TIMEOUT_MS,
      });
      if (outcome === 'timeout') {
        console.error(
          `[team-manager] readiness timed out for member "${memberName}" — sending front anyway`,
        );
      }
      await this.sessionManager.sendText(sessionId, front);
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
      /** `failed-to-start` members carry `sessionId: ''` — never live, so they can't keep a team alive on their own. */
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

/** First of `base`, `base-2`, `base-3`… for which `taken` is false — the
 * suffix-never-overwrite rule from the spec's Edge Cases. */
function uniqueSlug(base: string, taken: (candidate: string) => boolean): string {
  if (!taken(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!taken(candidate)) return candidate;
  }
}
