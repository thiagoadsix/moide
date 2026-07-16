import fs from 'node:fs';
import path from 'node:path';
import type { GateInfo, GateKind, GateMemberState, ServerMessage, TeamInfo } from '@moide/protocol';
import { ensureGatesDir, gatesDir, parseMarker, slugMember } from '../lib/gates.js';
import { isDirty, mergeTeamBranch, refExists, resolveGitBinary } from '../lib/git.js';
import { startGateWatcher } from '../watchers/gate-watcher.js';
import type { SessionManager } from './session-manager.js';
import type { TeamManager } from './team-manager.js';
import type { WorkspaceManager } from './workspace-manager.js';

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
    // Rebuild the initial set from the current membership.
    const gates = this.buildInitialGates(team);

    // Resolve the worktree (gates live under `<worktree>/.moide/gates/`). A
    // missing workspace is not fatal: init the gates anyway, just skip watching.
    const worktreePath = this.workspaceManager.list().find((w) => w.id === team.workspaceId)
      ?.worktreePath;

    // Replace any prior watcher for this team before installing a new one.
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
      const disposer = startGateWatcher(dir, (name) => this.onMarker(team.id, name));
      this.watchers.set(team.id, { disposer, gatesDir: dir });
    }

    // Persist + broadcast the initial gates (rides `team.updated`).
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

    // Work on a shallow-but-safe clone so a no-op never mutates the live record.
    const gates = team.gates.map((g) => ({ ...g, members: { ...g.members } }));
    const build = gates.find((g) => g.kind === 'build');
    const review = gates.find((g) => g.kind === 'review');
    const plan = gates.find((g) => g.kind === 'plan');
    // Captured from the persisted state (the clone starts equal) so T7 can fire
    // the reviewer release ONLY on a real build open->satisfied transition.
    const buildStateBefore = build?.state;
    // A reject marker consumed by a re-satisfied build, deleted after setGates.
    let rejectToConsume: string | null = null;
    let changed = false;

    switch (parsed.kind) {
      case 'plan': {
        if (plan && plan.state !== 'satisfied') {
          plan.state = 'satisfied';
          changed = true;
        }
        break;
      }

      case 'build': {
        // `member` is a slug; the gate is keyed by the same slug (`slugMember`),
        // so it round-trips. An unknown member slot is ignored.
        if (!build || !parsed.member || !(parsed.member in build.members)) break;

        if (parsed.reject) {
          // Presence is truth: deleting a reject marker (T7 consume path) also
          // fires the watcher, so ignore a reject whose file is already gone —
          // otherwise consuming a reject would immediately reopen the gate again.
          if (!this.markerExists(teamId, markerName)) break;
          // REOPEN: bounce this member's build back to `waiting`, reopen the
          // build gate, AND re-park the reviewer(s) (the review must be re-earned).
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
          // DONE: satisfy this member; the gate closes once every slot is done.
          if (build.members[parsed.member] !== 'satisfied') {
            build.members[parsed.member] = 'satisfied';
            changed = true;
          }
          // If this member was previously rejected, the just-arrived build-done
          // re-satisfies it — mark the stale `reject-<slug>` for deletion so a
          // later `review.done` is no longer blocked by it (consumed post-commit).
          if (this.markerExists(teamId, `reject-${parsed.member}`)) {
            rejectToConsume = `reject-${parsed.member}`;
          }
          if (this.recomputeState(build.members) !== build.state) {
            build.state = allFulfilled(build.members) ? 'satisfied' : 'open';
            changed = true;
          }
        }
        break;
      }

      case 'review': {
        // A `review.done` is honored only when NO `reject-*` marker is pending
        // on disk — a bounce outranks a stale approval.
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

      // `merge` is never satisfied by a marker (T9's merge action does it); an
      // unknown/null parse never reaches here (guarded above).
    }

    if (!changed) return;
    this.teamManager.setGates(teamId, gates);
    this.syncOpenedAt(teamId, gates);

    // T7 side-effects — run AFTER the state delta is persisted + broadcast.
    // 1. Consume the stale reject marker a re-satisfied build just cleared.
    if (rejectToConsume) this.unlinkMarker(teamId, rejectToConsume);
    // 2. Release the reviewer(s) on a REAL build open->satisfied transition
    //    (never on every build-done). The reopen-on-reject re-parks them (T6),
    //    so this same path re-fires once the build goes green again.
    if (build && buildStateBefore === 'open' && build.state === 'satisfied') {
      this.releaseReviewers(team);
    }
  }

  // --- T8: stuck / failed handling ---------------------------------------

  /**
   * Maps a session exit to a `failed` slot on any gate still awaiting that
   * member. Only a real, non-zero exit (`code != null && code !== 0`) fails a
   * slot; a clean exit (0) or a killed/unknown code (null) is left untouched.
   * A slot already `satisfied`/`forced` is never downgraded. Persists +
   * broadcasts only on a real delta. A `failed` slot does NOT satisfy the gate
   * (`allFulfilled` excludes it), so the gate stays `open`. Wired by T11 from
   * the session-exit path.
   */
  onMemberExit(teamId: string, sessionId: string, code: number | null): void {
    if (code == null || code === 0) return;
    const team = this.teamManager.getTeam(teamId);
    if (!team) return;
    const member = team.members.find((m) => m.sessionId === sessionId);
    if (!member) return;
    const key = slugMember(member.name);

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

  // --- T9: merge + force -------------------------------------------------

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

    // 1. review must be satisfied.
    const review = team.gates.find((g) => g.kind === 'review');
    if (!review || review.state !== 'satisfied') {
      return { ok: false, reason: 'review_not_satisfied' };
    }

    // 2. no joined member session may be actively working.
    const sessions = this.sessionManager.list();
    const working = team.members.some((m) => {
      if (!m.sessionId) return false;
      return sessions.find((s) => s.id === m.sessionId)?.activity === 'working';
    });
    if (working) return { ok: false, reason: 'member_working' };

    // 3. worktree resolves, clean, base reachable.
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

    // 4. merge; pass a failure through verbatim.
    const result = await mergeTeamBranch(bin, workspace.repoPath, team.branch, team.baseBranch);
    if (!result.ok) return { ok: false, reason: result.reason };

    this.teamManager.setStatus(teamId, 'merged');
    // Satisfy the `merge` gate on the (now status-updated) record.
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

  // --- T10: reconcile ----------------------------------------------------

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
   * - `plan`: vacuously `satisfied` this etapa, no members.
   * - `build`: one `waiting` slot per non-reviewer member; `open`, or vacuous
   *   `satisfied` when there are no build members.
   * - `review`: one `waiting` slot per reviewer; `open`, or vacuous `satisfied`
   *   when there is no reviewer.
   * - `merge`: no members, `open` (only the merge action satisfies it).
   * Member slots are keyed by `slugMember(name)` so they round-trip with the
   * marker filenames `parseMarker` yields.
   */
  private buildInitialGates(team: TeamInfo): GateInfo[] {
    const buildMembers: Record<string, GateMemberState> = {};
    const reviewMembers: Record<string, GateMemberState> = {};
    for (const member of team.members) {
      const key = slugMember(member.name);
      if (member.role === 'reviewer') reviewMembers[key] = 'waiting';
      else buildMembers[key] = 'waiting';
    }
    return [
      { kind: 'plan', state: 'satisfied', members: {}, stuck: false, timeoutMs: 0 },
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
    } catch {
      // best-effort: ENOENT (already gone) and races are non-fatal.
    }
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

  /**
   * The pt-BR reviewer-release instruction. Lists every non-reviewer member as
   * a front (`<name>: <front or "(sem front)">`) and tells the reviewer to diff
   * against the base branch per front, then approve or bounce via marker files.
   * Per-path diffs are future work (once etapa 5 fills each member's ownedPaths).
   */
  private buildReviewerMessage(team: TeamInfo): string {
    const fronts = team.members
      .filter((m) => m.role !== 'reviewer')
      .map((m) => {
        const front = m.front?.trim() ? m.front.trim() : '(sem front)';
        return `- ${m.name}: ${front}\n    bounce: echo > .moide/gates/reject-${slugMember(m.name)}`;
      })
      .join('\n');
    return [
      '[moIDE] Build verde — todos os builds passaram. Hora do review.',
      '',
      `Revise o \`git diff\` contra a branch base "${team.baseBranch}", um front por membro:`,
      fronts,
      '',
      'Aprovar tudo: echo ok > .moide/gates/review.done',
      'Rejeitar um membro (reabre o build dele): use o comando bounce acima.',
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

/** A member slot is "fulfilled" when it's `satisfied` or `forced` (T8 bypass);
 * `waiting`/`failed` are outstanding. */
function allFulfilled(members: Record<string, GateMemberState>): boolean {
  return Object.values(members).every((s) => s === 'satisfied' || s === 'forced');
}
