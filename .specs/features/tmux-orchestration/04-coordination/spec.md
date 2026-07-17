# Feature: Coordination (etapa 4 de tmux-orchestration)

**Parent**: `.specs/features/tmux-orchestration/proposal.md` (source of truth — update its Roadmap table when this etapa changes status)
**Prototype**: `prototypes/mockups/tmux-agent-teams/0-journey.html` (gate bar + done band / merge step = the coordination surface this etapa ships)
**Depends on**: etapa 1 · Team core (shipped/spec'd) + etapa 2 · Observability (transcript watcher + silence state) — **⚠️ etapa 2 is not yet spec'd**; COORD-03/COORD-08/COORD-09 lean on the pipe-pane transcript + silence signal from etapa 2. If etapa 2 slips, the durable marker-file path (COORD-03) still stands alone; transcript re-derivation degrades to marker-file re-derivation.
**Status**: ✅ Implemented (`f9f3896` scaffold) + hardened in [`04b-coordination-hardening`](../04b-coordination-hardening/spec.md) — the slug/lead/durability gaps found on audit are fixed there and `coord-e2e` is green. Read 4b before extending this etapa.

## Problem Statement

Etapa 1 spawns a team; etapa 2 shows what each member is doing; etapa 3 lets the user push input
to them. Nothing yet lets the *team coordinate with itself*: workers have no way to signal "my front
is built and typecheck-green", the reviewer has no way to know it may start, and the user has no
single place to see "who is the team waiting on" or to land the finished branch.

Today that handoff is manual and lossy — the user watches N terminals, guesses when everyone is done,
and merges by hand outside moIDE. Etapa 4 ships the coordination spine: **typed lifecycle gates**
(plan → build → review → merge) owned by the daemon, a **gate bar** that shows exactly which gate the
team is blocked on and who it is waiting for, a **reviewer flow** that unblocks on a green build and
can bounce a front back, and a gated **merge step** that lands the one branch safely.

tmux's `wait-for` is the live-notify transport for this, but it is **not** the source of truth: a
`wait-for -S` signal is ephemeral (dropped if no client is currently waiting — confirmed against the
tmux(1) manual), so the daemon owns durable gate state and treats `wait-for` as an optimization, not
the record. That inversion is the core correctness decision of this etapa.

## Goals

- [ ] The team runs against typed lifecycle **gates** (`plan`, `build`, `review`, `merge`) the daemon owns, persists, and broadcasts — not ad-hoc `wait-for` channels.
- [ ] A member signals gate completion through a **provider-agnostic, restart-durable** convention (marker file + optional live `wait-for -S`), never through Claude-specific screen output.
- [ ] The **gate bar** shows, at a glance, which gate is open and which members it is waiting on (e.g. `build 2/3`).
- [ ] The **reviewer** is held until `build` is green, is handed each front's owned paths so it can review `git diff -- <paths>` per front, and can **approve** or **send a front back** (reopening that front's `build` gate).
- [ ] A **done band** appears when `review` is green, offering a single **merge step** that lands `team/<team>` into base via `lib/git.ts`, gated behind safety preconditions.
- [ ] Gates survive daemon restart: state is persisted on the team record and re-derived from durable markers on `reconcile`.

## Out of Scope

| Feature | Goes to |
|---|---|
| waiting/working/silence state, pipe-pane transcript watcher, capture-pane thumbnails | etapa 2 (this etapa *consumes* its transcript + silence signal, doesn't build it) |
| broadcast, send-to-one, interrupt, respawn | etapa 3 (the merge/force-open actions here reuse etapa 3's `send-keys` plumbing) |
| context sources → proposed composition, deterministic `tasks.md` parse, planner one-shot | etapa 5 (front→ownedPaths map is *consumed* here as input; deriving it is etapa 5) |
| Settings → Times global templates, per-team instruction override editor | etapa 6 |
| Auto-merge / auto-land with no human confirm | Not planned — merge is the one irreversible git write; always a deliberate user action |
| Multi-branch / per-member worktree merges, conflict-resolution UI | Not planned — single-worktree by design (proposal); there is one branch and one diff, so no merge-conflict phase to build |
| Windows / pty-backend live gates | Degraded — pty/Windows get marker-file gates only (no `wait-for` live-notify); see COORD-10 |

## User Stories

### P1: Build gate + gate bar ⭐ MVP

**User Story**: As a user, I want each worker to signal when its front is built and the team to show
me which gate it is blocked on, so that I stop babysitting N terminals to guess when the team is done.

**Why P1**: The gate is the whole point of coordination — without a durable "front done" signal and a
place to read team-level blocking, everything else (reviewer, merge) has nothing to trigger on.

**Acceptance Criteria**:
1. WHEN the daemon creates a team THEN it SHALL initialize a typed gate set for the team lifecycle
   (`plan`, `build`, `review`, `merge`), each with a state of `open` (blocking) or `satisfied`, and
   per-gate the set of members it is waiting on. (COORD-01, COORD-02)
2. WHEN a member completes its front THEN it SHALL signal via a **provider-agnostic** convention — write
   a durable marker (`<worktree>/.moide/gates/build-<member>.done`) AND, when tmux is present, fire
   `tmux wait-for -S <team>:build:<member>` for low-latency notify — never via parsing the agent's
   screen output. (COORD-03)
3. WHEN a member's marker appears (fs watcher) OR its `wait-for` fires THEN the daemon SHALL mark that
   member satisfied on the `build` gate **exactly once** (idempotent — marker is source of truth,
   `wait-for` is a duplicate-safe nudge), and re-broadcast gate state. (COORD-02, COORD-03)
4. WHEN every non-reviewer member on a front is satisfied THEN the `build` gate SHALL flip to
   `satisfied` and emit a typed `team.gate` update. (COORD-02)
5. WHEN a team is selected THEN the UI SHALL render a **gate bar** — the lifecycle `plan → build →
   review → merge` with each gate's state (open/satisfied) and, for open gates, a `waiting N/M`
   count and the names of the members still outstanding. (COORD-06)
6. WHEN `wait-for` fires but no daemon waiter is live (signal would be lost) THEN correctness SHALL NOT
   depend on it — the marker file re-derives the same state on next scan/reconcile. (COORD-02, COORD-09)

**Independent Test**: create a team with lead + 2 workers; touch
`wt/<team>/.moide/gates/build-worker-1.done` → gate bar shows `build 1/2`; touch the second → `build`
flips `satisfied`. Restart the daemon between the two touches → after reconcile the bar still reads
`build 1/2` (state re-derived from the one present marker).

### P1: Reviewer flow ⭐ MVP

**User Story**: As a user, I want the reviewer to stay parked until the build is green and then review
each front's diff, and to be able to bounce a front back to its worker, so that review is a real gate,
not a member that starts reviewing half-written code.

**Why P1**: A reviewer that reviews before build-green reviews garbage; a review that can only pass
(never reject) is not a gate. The bounce-back is what makes coordination a cycle instead of a one-shot
barrier.

**Acceptance Criteria**:
1. WHEN a reviewer member spawns THEN its role instruction SHALL hold it on the `build` gate — it waits
   (live: `tmux wait-for <team>:build`; durable: it is simply not handed work) until the daemon
   releases it. (COORD-04)
2. WHEN the `build` gate flips `satisfied` THEN the daemon SHALL release the reviewer by delivering (via
   etapa 3 `send-keys`) a first message containing the front→ownedPaths map, so the reviewer runs
   `git diff -- <ownedPaths>` per front against base. (COORD-04)
3. WHEN the reviewer approves THEN it SHALL signal the `review` gate satisfied through the same marker
   convention (`.moide/gates/review.done`). (COORD-03, COORD-04)
4. WHEN the reviewer sends a front back THEN it SHALL signal a per-front reject
   (`.moide/gates/reject-<front>`), and the daemon SHALL **reopen** that front's `build` gate for the
   owning member(s), clear their satisfied mark, and re-broadcast — moving the team backward in the bar.
   (COORD-05)
5. WHEN a front is reopened THEN the reviewer SHALL be re-parked on `build` until that front re-satisfies
   — the review→build→review cycle is explicit and visible in the gate bar. (COORD-05)

**Independent Test**: with `build` satisfied, drop `.moide/gates/reject-frontend` → gate bar rolls back
to `build 2/3` (frontend member reopened), reviewer card returns to a waiting state; re-satisfy the
front → reviewer is re-released.

### P2: Done band + merge step

**User Story**: As a user, I want a clear "team is done" band with one safe merge button once review is
green, so that I land the finished branch from inside moIDE instead of dropping to a terminal.

**Why P2**: High value but strictly downstream of a green `review` gate; the team is fully usable
(coordinated + reviewed) before the in-app merge exists — until then the user merges manually.

**Acceptance Criteria**:
1. WHEN the `review` gate is `satisfied` THEN the UI SHALL show a **done band** with a single **merge**
   action and a summary (branch, front count, per-front diffstat). (COORD-07)
2. WHEN the user triggers merge THEN the daemon SHALL verify **preconditions**: `review` satisfied, no
   member still `working` (etapa 2 signal), worktree has no uncommitted changes outside committed work,
   and base is reachable; if any fails the merge SHALL be blocked with a typed `error` naming the
   failed precondition — never a partial/forced merge. (COORD-07)
3. WHEN preconditions pass THEN the daemon SHALL land `team/<team>` into the base branch via `lib/git.ts`
   (the single git write; workers never commit/merge per the proposal invariant) and broadcast the
   result. (COORD-07)
4. WHEN merge succeeds THEN the team SHALL be marked `merged` (a terminal team state); the worktree and
   members SHALL be left intact for the user to tear down deliberately (user's code is sacred — no
   auto-cleanup). (COORD-07)
5. WHEN merge fails (e.g. base moved, git error) THEN the failure SHALL surface as a typed `error`, the
   team SHALL remain in its pre-merge state, and the done band SHALL stay actionable for a retry. (COORD-07)

**Independent Test**: satisfy `review`; done band appears; click merge → `git log base` shows
`team/<team>` landed; force a precondition failure (leave a member `working`) → merge is blocked with
the precondition named, nothing lands.

### P2: Stuck-gate handling (deadlock safety)

**User Story**: As a user, I want to see when the team is stuck on a gate and be able to force it open,
so that one silent or crashed worker doesn't hang the whole team forever.

**Why P2**: Gates introduce a new failure mode the proposal doesn't address — a member that never
signals blocks the barrier indefinitely. Needed for real use, but the happy path (P1) demos without it.

**Acceptance Criteria**:
1. WHEN a gate has stayed `open` past a configurable per-gate timeout (default 0 = disabled; opt-in)
   THEN the gate bar SHALL flag it as **stuck** — surfaced, never auto-resolved. (COORD-08)
2. WHEN a member the gate is waiting on has been `silent` (etapa 2 monitor-silence signal) past the
   silence threshold THEN its name in the gate bar SHALL carry a **likely-stuck** hint — a heuristic
   read, not a state change. (COORD-08)
3. WHEN the user chooses **force-open** on a stuck gate THEN the daemon SHALL flip it `satisfied` with an
   audit note (`forcedBy: user`, outstanding members recorded), broadcast, and let the lifecycle
   proceed — the escape hatch is explicit and attributed, never silent. (COORD-08)
4. WHEN a member the gate was waiting on **exits non-zero** (etapa 1 exit-watcher) THEN the gate bar
   SHALL mark that member `failed` on the gate (distinct from `waiting`), so a dead worker reads as a
   failure to act on, not an eternal wait. (COORD-08)

**Independent Test**: open `build` waiting on 2 members; kill one member → its gate slot reads `failed`,
not `waiting`; force-open → `build` flips `satisfied` with an audit note recording the forced member.

### P2: Gates survive restart

**User Story**: As a user, I want gate progress to survive a daemon restart, so that a restart mid-run
doesn't silently drop a satisfied front and re-block the team.

**Acceptance Criteria**:
1. WHEN the daemon restarts THEN gate state SHALL be persisted on the team record AND re-derivable from
   durable markers (`.moide/gates/*`) so `reconcile` rebuilds the same gate set. (COORD-09)
2. WHEN persisted state and on-disk markers disagree (e.g. a marker written while the daemon was down)
   THEN the **markers win** — they are the durable source of truth; persisted state is a cache. (COORD-09)
3. WHEN the tmux server died (reboot/logout, per etapa 1) THEN gates SHALL resolve cleanly with the team
   (no zombie gates blocking a dead team). (COORD-09)

**Independent Test**: satisfy one of two `build` members, restart daemon → gate bar reads `build 1/2`;
write the second marker while the daemon is down, then start it → reconcile reads `build` satisfied.

## Edge Cases

- `wait-for -S` fired before any daemon waiter exists → signal dropped by tmux; marker file + next
  scan/reconcile recover the state. Correctness never rests on the live signal. (COORD-02, COORD-09)
- Marker directory `.moide/gates/` doesn't exist yet at first signal → daemon (or role instruction)
  creates it; a missing dir is `open`, not an error.
- Two members share a front and both must satisfy `build` → gate waits on the *set*; one marker is not
  enough. Disjoint-front invariant (proposal) means this is rare but must be handled.
- Reviewer approves and rejects different fronts in one pass → approve advances `review` only when **no**
  outstanding reject markers exist; any reject reopens its front and holds `review`.
- Force-open a gate whose members later *do* signal → late markers are ignored for an already-satisfied
  gate (idempotent), but recorded in the audit note.
- Merge precondition passes, then base moves between check and write → git merge fails atomically;
  COORD-07 §5 retry path applies; nothing is left half-landed.
- pty backend / Windows → no `wait-for`; gates run on marker files only (poll/fs-watch), no live nudge;
  force-open and the full UI still work. Team creation itself may already be disabled (etapa 1 TEAM-09).
- Team with lead only, no workers, no reviewer → `build`/`review` gates are vacuously satisfied; bar
  shows them green immediately; merge step gates on nothing but the preconditions.
- Marker file written with unexpected/garbage name → ignored (not matched to any known gate/member),
  logged; never crashes the watcher.

## Requirement Traceability

| ID | Story | What | Status |
|---|---|---|---|
| COORD-01 | Build gate + bar | Protocol: `GateInfo`/`GateKind`/`GateMemberState` zod entities + `team.gate` server message; gate set on `TeamInfo` | Planned |
| COORD-02 | Build gate + bar | Daemon `GateManager`: owns durable gate state, idempotent satisfy, `wait-for` as notify-only (never source of truth), broadcast on change | Planned |
| COORD-03 | Build gate + bar / Reviewer | Provider-agnostic signal convention: `.moide/gates/*` marker files (source of truth) + optional `tmux wait-for -S` live nudge; role instruction emits it; adapter-blind | Planned |
| COORD-04 | Reviewer flow | Reviewer held on `build`; released on build-green with front→ownedPaths map via etapa 3 `send-keys`; per-front `git diff` review | Planned |
| COORD-05 | Reviewer flow | Reject reopens the front's `build` gate (cyclic coordination); reviewer re-parked; bar rolls backward | Planned |
| COORD-06 | Build gate + bar | Gate bar UI: `plan → build → review → merge` lifecycle with per-gate state + `waiting N/M` + outstanding member names | Planned |
| COORD-07 | Done band + merge | Done band on review-green; gated merge via `lib/git.ts` with preconditions; `merged` terminal state; no auto-cleanup | Planned |
| COORD-08 | Stuck-gate handling | Per-gate timeout flag (opt-in), silence-based likely-stuck hint (etapa 2), attributed force-open, `failed` slot on member exit≠0 (etapa 1 exit-watcher) | Planned |
| COORD-09 | Restart safety | Gate state persisted on team record + re-derived from markers on `reconcile`; markers win on conflict | Planned |
| COORD-10 | (cross-cutting) | pty/Windows degradation: marker-file-only gates, no `wait-for`; documented, UI unaffected | Planned |

**Coverage:** 10 total, 10 mapped to stories, 0 unmapped.

## Success Criteria

- [ ] Independent tests of both P1 stories pass on macOS with brew tmux (real `claude` binary): a
      2-worker `build` gate satisfies via marker files, and a reject reopens a front.
- [ ] Killing the daemon mid-run and restarting re-derives gate state from markers (COORD-09 test green).
- [ ] `wait-for` removed entirely (e.g. `MOIDE_NO_WAITFOR=1`) → gates still reach every state via markers;
      proves `wait-for` is notify-only, not load-bearing.
- [ ] A gated merge lands `team/<team>` into base via `lib/git.ts`; every precondition failure blocks it
      with a typed, named error; no forced/partial merge path exists.
- [ ] `pnpm -r typecheck` green; existing smoke test green; non-team sessions and etapa 1–3 behavior
      unchanged.
- [ ] Proposal Roadmap table updated (etapa 4 → In progress → Shipped) in the same commits.

## Open decisions (surface before Design)

These are deliberate defaults chosen in this draft; flag at approval if you'd steer otherwise:

1. **Merge is always manual** (no auto-land) — chosen for safety (one irreversible git write). Alternative:
   auto-merge on review-green behind a per-team opt-in.
2. **Reject granularity is per-front** (reopens one member's `build`), not whole-team — keeps green fronts
   green. Alternative: any reject reopens the whole `build` gate.
3. **Gate timeout defaults to disabled** (0) — opt-in per gate, because agent work is legitimately bursty
   and a wrong default auto-flags healthy teams. Silence-hint (COORD-08 §2) covers the common "is it
   stuck?" question without a hard timeout.
4. **Marker files, not control-mode `%`-notifications**, are the source of truth this etapa — control mode
   stays a proposal-level spike (`-CC`), not a dependency here.
