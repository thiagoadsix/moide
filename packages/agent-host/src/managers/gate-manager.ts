import fs from 'node:fs';
import path from 'node:path';
import type { GateInfo, GateKind, GateMemberState, ServerMessage, TeamInfo } from '@moide/protocol';
import { ensureGateHelper, ensureGatesDir, gatesDir, parseMarker, slugMember } from '../lib/gates.js';
import { isDirty, mergeTeamBranch, refExists, resolveGitBinary } from '../lib/git.js';
import { startGateWatcher } from '../watchers/gate-watcher.js';
import type { SessionManager } from './session-manager.js';
import type { TeamManager } from './team-manager.js';
import type { WorkspaceManager } from './workspace-manager.js';

/** Sent to each worker when the lead satisfies the plan gate (`gate plan`). The
 * workers wait for this per their role template — the payload of the plan→build
 * hold. Re-sent on reconcile when `plan.done` is already on disk; a duplicate
 * "start now" is harmless. */
const PLAN_RELEASED_MESSAGE = '▶ Plano liberado pelo lead — comece agora a trabalhar na sua frente.';

/**
 * Owns the coordination-gate state machine for every active team. The substrate
 * is marker files under `<worktree>/.moide/gates/` (see `lib/gates.ts`) watched
 * per-team (`watchers/gate-watcher.ts`); correctness rests ONLY on those files,
 * never on tmux/wait-for — so this works identically on the pty backend.
 *
 * The gate fold here is intentionally minimal (T6): it maps a marker to a
 * `GateInfo[]` delta and persists+broadcasts through `TeamManager.setGates`
 * (which rides the existing `team.updated` message — gates are team state, not
 * their own message). Idempotent: a marker that produces no real state change
 * is dropped without a broadcast.
 *
 * The single source of truth for a team's gates is its `TeamInfo.gates` record
 * on `TeamManager`; this class re-reads it on every apply rather than keeping a
 * parallel copy. Only the per-team watcher disposer (+ its `gatesDir`, needed
 * to scan for `reject-*` on a `review.done`) is held in memory here.
 *
 * Seams left for later tasks:
 * - T7 reviewer release: the `build`→`review` transition and the reopen-on-reject
 *   both leave the STATE folded here; the reviewer `sendText`/notification
 *   side-effects hang off those same points.
 * - T8 stuck/failed/force: member slots can become `failed` (derived on-read from
 *   session exit) or `forced`; `isFulfilled` already treats `forced` as done, and
 *   `stuck`/`timeoutMs`/`forced` fields are carried through untouched.
 * - T9 merge: the `merge` gate stays `open` here — only the merge action satisfies
 *   it (via `setStatus`/`setGates`). `broadcastAll` is held for T9/T11 to emit
 *   `team.merge.result` and any out-of-band notifications.
 * - T10 reconcile: `registerTeam` is safe to call on daemon restart to rebuild the
 *   initial set + rewatch; a fuller reconcile that folds already-present markers
 *   layers on top.
 */
export class GateManager {
  /** Per-team watcher handle: the disposer to stop watching + the `gatesDir`
   * kept so `onMarker` can scan the directory for `reject-*` markers when a
   * `review.done` arrives (a review is honored only when no reject is pending). */
  private watchers = new Map<string, { disposer: () => void; gatesDir: string | null }>();

  /** In-memory open timestamps for the `stuck` timeout mechanism (T8). Keyed
   * `teamId -> gateKind -> Date.now() when the gate last became open`. Only
   * `stuck` (the derived signal) is persisted; the timestamps are transient and
   * rebuilt from the current gate states on `registerTeam`/`reconcile`. */
  private openedAt = new Map<string, Map<GateKind, number>>();

  constructor(
    private teamManager: TeamManager,
    /** Held for T7 (reviewer release via `sessionManager.sendText`) and T8
     * (deriving `failed` slots from session exit). Unused by the T6 fold. */
    private sessionManager: SessionManager,
    private workspaceManager: WorkspaceManager,
    /** Held for T9/T11 (e.g. `team.merge.result`, out-of-band notifications).
     * The T6 fold broadcasts exclusively through `teamManager.setGates`. */
    private broadcastAll: (msg: ServerMessage) => void,
  ) {}

  /**
   * Builds a team's initial 4-gate set and starts watching its marker dir.
   * Idempotent-friendly: safe to call again (e.g. on reconcile) — it rebuilds
   * the initial set and re-registers the watcher (disposing any prior one).
   */
  registerTeam(team: TeamInfo): void {
    const gates = this.buildInitialGates(team);

    const worktreePath = this.workspaceManager.list().find((w) => w.id === team.workspaceId)
      ?.worktreePath;

    this.watchers.get(team.id)?.disposer();

    let dir: string | null = null;
    if (!worktreePath) {
      console.error(
        `[gate-manager] no worktree for team ${team.id} (workspace ${team.workspaceId}) — gates init without a watcher`,
      );
      this.watchers.set(team.id, { disposer: () => {}, gatesDir: null });
    } else {
      dir = gatesDir(worktreePath);
      ensureGatesDir(worktreePath);
      ensureGateHelper(worktreePath);
      const disposer = startGateWatcher(dir, (name) => this.onMarker(team.id, name));
      this.watchers.set(team.id, { disposer, gatesDir: dir });
    }

    this.teamManager.setGates(team.id, gates);
    this.syncOpenedAt(team.id, gates);
  }

  /**
   * Applies one marker to the team's gates as an idempotent state fold. Reads
   * the current gates from the team record, computes a delta, and persists +
   * broadcasts ONLY when something actually changed.
   */
  onMarker(teamId: string, markerName: string): void {
    const team = this.teamManager.getTeam(teamId);
    if (!team) return;
    const parsed = parseMarker(markerName);
    if (!parsed) return;

    const gates = team.gates.map((g) => ({ ...g, members: { ...g.members } }));

    if (parsed.failed && parsed.member) {
      if (!this.markerExists(teamId, markerName)) return;
      let failedChanged = false;
      for (const gate of gates) {
        const slot = gate.members[parsed.member];
        if (slot === undefined || slot === 'satisfied' || slot === 'forced' || slot === 'failed') {
          continue;
        }
        gate.members[parsed.member] = 'failed';
        failedChanged = true;
      }
      if (!failedChanged) return;
      this.teamManager.setGates(teamId, gates);
      this.syncOpenedAt(teamId, gates);
      return;
    }

    const build = gates.find((g) => g.kind === 'build');
    const review = gates.find((g) => g.kind === 'review');
    const plan = gates.find((g) => g.kind === 'plan');
    const buildStateBefore = build?.state;
    const planStateBefore = plan?.state;
    const toConsume: string[] = [];
    let changed = false;

    switch (parsed.kind) {
      case 'plan': {
        if (plan && plan.state !== 'satisfied') {
          for (const key of Object.keys(plan.members)) plan.members[key] = 'satisfied';
          plan.state = 'satisfied';
          changed = true;
        }
        break;
      }

      case 'build': {
        if (!build || !parsed.member || !(parsed.member in build.members)) break;

        if (parsed.reject) {
          if (!this.markerExists(teamId, markerName)) break;
          if (build.members[parsed.member] !== 'waiting') {
            build.members[parsed.member] = 'waiting';
            changed = true;
          }
          if (build.state !== 'open') {
            build.state = 'open';
            changed = true;
          }
          if (review && Object.keys(review.members).length > 0) {
            for (const key of Object.keys(review.members)) {
              if (review.members[key] !== 'waiting') {
                review.members[key] = 'waiting';
                changed = true;
              }
            }
            if (review.state !== 'open') {
              review.state = 'open';
              changed = true;
            }
          }
        } else {
          if (build.members[parsed.member] !== 'satisfied') {
            build.members[parsed.member] = 'satisfied';
            changed = true;
          }
          if (this.markerExists(teamId, `reject-${parsed.member}`)) {
            toConsume.push(`reject-${parsed.member}`);
          }
          if (this.markerExists(teamId, `failed-${parsed.member}`)) {
            toConsume.push(`failed-${parsed.member}`);
          }
          if (this.recomputeState(build.members) !== build.state) {
            build.state = allFulfilled(build.members) ? 'satisfied' : 'open';
            changed = true;
          }
        }
        break;
      }

      case 'review': {
        if (!review || this.hasRejectMarkers(teamId)) break;
        for (const key of Object.keys(review.members)) {
          if (review.members[key] !== 'satisfied') {
            review.members[key] = 'satisfied';
            changed = true;
          }
        }
        if (this.recomputeState(review.members) !== review.state) {
          review.state = allFulfilled(review.members) ? 'satisfied' : 'open';
          changed = true;
        }
        break;
      }
    }

    if (!changed) return;
    this.teamManager.setGates(teamId, gates);
    this.syncOpenedAt(teamId, gates);

    for (const marker of toConsume) this.unlinkMarker(teamId, marker);
    if (build && buildStateBefore === 'open' && build.state === 'satisfied') {
      this.releaseReviewers(team);
    }
    if (plan && planStateBefore === 'open' && plan.state === 'satisfied') {
      this.releaseWorkers(team);
    }
  }

  /**
   * Maps a session exit to a `failed` slot on any gate still awaiting that
   * member AND writes a durable `failed-<slug>` marker so the failure survives a
   * daemon restart (reconcile re-derives it from disk rather than reverting the
   * slot to `waiting`). Only a real, non-zero exit fails a slot; a clean or
   * killed exit is left untouched; a slot already `satisfied`/`forced` is never
   * downgraded. Persists + broadcasts only on a real delta.
   */
  onMemberExit(teamId: string, sessionId: string, code: number | null): void {
    if (code == null || code === 0) return;
    const team = this.teamManager.getTeam(teamId);
    if (!team) return;
    const member = team.members.find((m) => m.sessionId === sessionId);
    if (!member) return;
    const key = memberSlug(member);

    this.writeFailedMarker(teamId, key);

    const gates = team.gates.map((g) => ({ ...g, members: { ...g.members } }));
    let changed = false;
    for (const gate of gates) {
      const slot = gate.members[key];
      if (slot === undefined || slot === 'satisfied' || slot === 'forced') continue;
      gate.members[key] = 'failed';
      changed = true;
    }
    if (!changed) return;
    this.teamManager.setGates(teamId, gates);
  }

  /**
   * Marks every open gate whose open-age exceeds its (opt-in) `timeoutMs` as
   * `stuck`. Default-disabled: `timeoutMs` is 0 on every gate today, so this is
   * inert until a caller sets a per-gate timeout. `stuck` never auto-resolves
   * (this method only ever sets it). No timer wiring exists yet — T11 (or a
   * future daemon interval) is expected to call this periodically. Persists +
   * broadcasts only on a real delta.
   */
  tickStuck(now: number): void {
    for (const [teamId, opened] of this.openedAt) {
      const team = this.teamManager.getTeam(teamId);
      if (!team) continue;
      const gates = team.gates.map((g) => ({ ...g, members: { ...g.members } }));
      let changed = false;
      for (const gate of gates) {
        if (gate.state !== 'open' || gate.timeoutMs <= 0 || gate.stuck) continue;
        const at = opened.get(gate.kind);
        if (at == null) continue;
        if (now - at >= gate.timeoutMs) {
          gate.stuck = true;
          changed = true;
        }
      }
      if (changed) this.teamManager.setGates(teamId, gates);
    }
  }

  /**
   * Attempts to merge a team's branch into its base. Pure precondition
   * assembly + delegation to `mergeTeamBranch` (which itself never corrupts the
   * repo). Returns a typed result; NEVER throws. On success sets the team
   * `merged` and satisfies the `merge` gate. No auto-cleanup of the worktree or
   * member sessions — that stays a separate, explicit user action.
   */
  async requestMerge(teamId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    const team = this.teamManager.getTeam(teamId);
    if (!team) return { ok: false, reason: 'team_not_found' };

    const review = team.gates.find((g) => g.kind === 'review');
    if (!review || review.state !== 'satisfied') {
      return { ok: false, reason: 'review_not_satisfied' };
    }

    const sessions = this.sessionManager.list();
    const working = team.members.some((m) => {
      if (!m.sessionId) return false;
      return sessions.find((s) => s.id === m.sessionId)?.activity === 'working';
    });
    if (working) return { ok: false, reason: 'member_working' };

    const workspace = this.workspaceManager.list().find((w) => w.id === team.workspaceId);
    if (!workspace) return { ok: false, reason: 'workspace_not_found' };
    const bin = await resolveGitBinary();
    if (!bin) return { ok: false, reason: 'git_unavailable' };
    if (await isDirty(bin, workspace.worktreePath)) {
      return { ok: false, reason: 'worktree_dirty' };
    }
    if (!(await refExists(bin, workspace.repoPath, team.baseBranch))) {
      return { ok: false, reason: 'base_unreachable' };
    }

    const result = await mergeTeamBranch(bin, workspace.repoPath, team.branch, team.baseBranch);
    if (!result.ok) return { ok: false, reason: result.reason };

    this.teamManager.setStatus(teamId, 'merged');
    const merged = this.teamManager.getTeam(teamId);
    if (merged) {
      const gates = merged.gates.map((g) => ({ ...g, members: { ...g.members } }));
      const mergeGate = gates.find((g) => g.kind === 'merge');
      if (mergeGate && mergeGate.state !== 'satisfied') {
        mergeGate.state = 'satisfied';
        this.teamManager.setGates(teamId, gates);
        this.syncOpenedAt(teamId, gates);
      }
    }
    return { ok: true };
  }

  /**
   * Force-satisfies a gate (human override). Flips it `satisfied`, records a
   * `forced` note (`by`/`at`/`outstanding` = slot keys not satisfied at force
   * time) and marks those outstanding slots `forced` so `allFulfilled` treats
   * them as done. Late markers on an already-satisfied gate stay idempotent
   * (T6). Persists + broadcasts. No-op for an unknown team/gate.
   */
  forceOpen(teamId: string, kind: GateKind, by: string): void {
    const team = this.teamManager.getTeam(teamId);
    if (!team) return;
    const gates = team.gates.map((g) => ({ ...g, members: { ...g.members } }));
    const gate = gates.find((g) => g.kind === kind);
    if (!gate) return;

    const outstanding = Object.entries(gate.members)
      .filter(([, s]) => s !== 'satisfied' && s !== 'forced')
      .map(([slug]) => slug);
    for (const slug of outstanding) gate.members[slug] = 'forced';
    gate.state = 'satisfied';
    gate.forced = { by, at: Date.now(), outstanding };

    this.teamManager.setGates(teamId, gates);
    this.syncOpenedAt(teamId, gates);
  }

  /**
   * Rebuilds every live team's gate state from DISK on daemon boot. For an
   * active team: `registerTeam` (fresh initial gates + watcher), then a full
   * scan of its `gatesDir` replaying every present marker through `onMarker`,
   * so satisfied/reject state is reconstructed from the markers (which win over
   * the persisted cache). Ended/merged teams are disposed. Runs AFTER
   * `teamManager.reconcile()` — T11 wires the call.
   */
  reconcile(): void {
    for (const team of this.teamManager.list()) {
      if (team.status === 'ended' || team.status === 'merged') {
        this.dispose(team.id);
        continue;
      }
      this.registerTeam(team);
      const dir = this.watchers.get(team.id)?.gatesDir;
      if (!dir) continue;
      let files: string[] = [];
      try {
        files = fs.readdirSync(dir);
      } catch {
        files = [];
      }
      for (const file of files) {
        if (parseMarker(file)) this.onMarker(team.id, file);
      }
    }
  }

  /** Stops watching a team's marker dir and drops its in-memory handle. */
  dispose(teamId: string): void {
    this.watchers.get(teamId)?.disposer();
    this.watchers.delete(teamId);
    this.openedAt.delete(teamId);
  }

  /** Stops every watcher — daemon shutdown. */
  disposeAll(): void {
    for (const teamId of [...this.watchers.keys()]) this.dispose(teamId);
  }

  /**
   * The initial 4-gate set for a fresh team:
   * - `plan`: born `open` holding the lead's one slot when the team has workers
   *   (the lead releases them via `gate plan`, which fires `releaseWorkers`);
   *   vacuously `satisfied` with no members when there are no workers to hold.
   * - `build`: one `waiting` slot per non-reviewer member; `open`, or vacuous
   *   `satisfied` when there are no build members.
   * - `review`: one `waiting` slot per reviewer; `open`, or vacuous `satisfied`
   *   when there is no reviewer.
   * - `merge`: no members, `open` (only the merge action satisfies it).
   * Member slots are keyed by the member's assigned `slug` (via `memberSlug`) so
   * they round-trip with the marker filenames `parseMarker` yields.
   */
  private buildInitialGates(team: TeamInfo): GateInfo[] {
    const buildMembers: Record<string, GateMemberState> = {};
    const reviewMembers: Record<string, GateMemberState> = {};
    let leadSlug: string | undefined;
    let workerCount = 0;
    for (const member of team.members) {
      const key = memberSlug(member);
      if (member.role === 'reviewer') reviewMembers[key] = 'waiting';
      else buildMembers[key] = 'waiting';
      if (member.role === 'lead') leadSlug = key;
      if (member.role === 'worker') workerCount += 1;
    }
    const planMembers: Record<string, GateMemberState> =
      workerCount > 0 && leadSlug ? { [leadSlug]: 'waiting' } : {};
    return [
      {
        kind: 'plan',
        state: Object.keys(planMembers).length === 0 ? 'satisfied' : 'open',
        members: planMembers,
        stuck: false,
        timeoutMs: 0,
      },
      {
        kind: 'build',
        state: Object.keys(buildMembers).length === 0 ? 'satisfied' : 'open',
        members: buildMembers,
        stuck: false,
        timeoutMs: 0,
      },
      {
        kind: 'review',
        state: Object.keys(reviewMembers).length === 0 ? 'satisfied' : 'open',
        members: reviewMembers,
        stuck: false,
        timeoutMs: 0,
      },
      { kind: 'merge', state: 'open', members: {}, stuck: false, timeoutMs: 0 },
    ];
  }

  /** The state a gate SHOULD hold given its member slots — `satisfied` once
   * every slot is fulfilled (satisfied or forced), else `open`. An empty slot
   * set counts as satisfied (a vacuous gate). */
  private recomputeState(members: Record<string, GateMemberState>): 'open' | 'satisfied' {
    return allFulfilled(members) ? 'satisfied' : 'open';
  }

  /** Whether any `reject-*` marker is currently present in the team's gate dir. */
  private hasRejectMarkers(teamId: string): boolean {
    const dir = this.watchers.get(teamId)?.gatesDir;
    if (!dir) return false;
    try {
      return fs.readdirSync(dir).some((f) => parseMarker(f)?.reject === true);
    } catch {
      return false;
    }
  }

  /** Absolute path to a marker filename in the team's gate dir (null when the
   * team has no resolved dir — e.g. missing worktree). */
  private markerPath(teamId: string, name: string): string | null {
    const dir = this.watchers.get(teamId)?.gatesDir;
    return dir ? path.join(dir, name) : null;
  }

  /** Whether a specific marker file currently exists on disk. */
  private markerExists(teamId: string, name: string): boolean {
    const full = this.markerPath(teamId, name);
    return full ? fs.existsSync(full) : false;
  }

  /** Deletes a marker file, swallowing ENOENT (and any other unlink error) —
   * a missing file is the desired end state anyway. */
  private unlinkMarker(teamId: string, name: string): void {
    const full = this.markerPath(teamId, name);
    if (!full) return;
    try {
      fs.unlinkSync(full);
    } catch {}
  }

  /**
   * Writes the durable `failed-<slug>` marker into the team's gate dir (no-op
   * when the team has no resolved dir). Best-effort — recording the failure must
   * never throw out of the session-exit path.
   */
  private writeFailedMarker(teamId: string, slug: string): void {
    const full = this.markerPath(teamId, `failed-${slug}`);
    if (!full) return;
    try {
      fs.writeFileSync(full, '');
    } catch {}
  }

  /**
   * Releases the reviewer(s): fires the review instruction to every reviewer
   * member with a live session. Fire-and-forget — `sendText` is async and
   * `onMarker` is sync, so a dead/absent reviewer session must never throw here.
   */
  private releaseReviewers(team: TeamInfo): void {
    const message = this.buildReviewerMessage(team);
    for (const member of team.members) {
      if (member.role !== 'reviewer' || !member.sessionId) continue;
      void this.sessionManager.sendText(member.sessionId, message).catch(() => {});
    }
  }

  /** Notifies every worker that the lead released the plan gate — the behavioral
   * half of the plan→build hold (workers wait for it per their role template).
   * Mirrors `releaseReviewers`; fire-and-forget, tolerant of a dead session. */
  private releaseWorkers(team: TeamInfo): void {
    for (const member of team.members) {
      if (member.role !== 'worker' || !member.sessionId) continue;
      void this.sessionManager.sendText(member.sessionId, PLAN_RELEASED_MESSAGE).catch(() => {});
    }
  }

  /**
   * The pt-BR reviewer-release instruction. Lists every non-reviewer member as a
   * front and, per member, the diff to run: `git diff -- <ownedPaths>` when that
   * member has owned paths (etapa 5), otherwise the single branch diff with a
   * note that per-front scoping is pending — never an empty `git diff --`. The
   * bounce command uses the member's assigned slug.
   */
  private buildReviewerMessage(team: TeamInfo): string {
    const workers = team.members.filter((m) => m.role !== 'reviewer');
    const anyPaths = workers.some((m) => m.ownedPaths?.trim());
    const fronts = workers
      .map((m) => {
        const front = m.front?.trim() ? m.front.trim() : '(sem front)';
        const paths = m.ownedPaths?.trim();
        const diff = paths ? `git diff -- ${paths}` : 'git diff (diff único da branch)';
        return `- ${m.name}: ${front}\n    revise: ${diff}\n    devolver: echo > .moide/gates/reject-${memberSlug(m)}`;
      })
      .join('\n');
    const header = anyPaths
      ? `Revise por frente contra a branch base "${team.baseBranch}":`
      : `Revise o diff único da branch contra a base "${team.baseBranch}" — o recorte por frente (posse de paths) chega na etapa 5:`;
    return [
      '[moIDE] Build verde — todos os builds passaram. Hora do review.',
      '',
      header,
      fronts,
      '',
      'Aprovar tudo: echo ok > .moide/gates/review.done',
      'Devolver uma frente reabre o build daquele worker (comando acima).',
    ].join('\n');
  }

  /**
   * Syncs the in-memory open-timestamp map from a gates array: stamps `now` when
   * a gate is open and has no timestamp yet, clears it once the gate closes.
   * Feeds `tickStuck`'s open-age comparison (T8).
   */
  private syncOpenedAt(teamId: string, gates: GateInfo[], now: number = Date.now()): void {
    let map = this.openedAt.get(teamId);
    if (!map) {
      map = new Map();
      this.openedAt.set(teamId, map);
    }
    for (const gate of gates) {
      if (gate.state === 'open') {
        if (!map.has(gate.kind)) map.set(gate.kind, now);
      } else {
        map.delete(gate.kind);
      }
    }
  }
}

/** A member slot is "fulfilled" when it's `satisfied` or `forced`;
 * `waiting`/`failed` are outstanding. */
function allFulfilled(members: Record<string, GateMemberState>): boolean {
  return Object.values(members).every((s) => s === 'satisfied' || s === 'forced');
}

/** The one gate identity for a member — the assigned `slug` persisted at team
 * creation (de-duped), falling back to slugging the name for pre-4b records that
 * never stored one. Slot keys, marker filenames, and `MOIDE_MEMBER_SLUG` all
 * resolve to this same value. */
function memberSlug(member: { slug?: string; name: string }): string {
  return member.slug && member.slug.length > 0 ? member.slug : slugMember(member.name);
}
