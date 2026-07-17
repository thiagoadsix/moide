# Feature: Coordination hardening & real-agent validation (etapa 4b de tmux-orchestration)

**Parent**: `.specs/features/tmux-orchestration/proposal.md` (source of truth — update its Roadmap table when this etapa changes status)
**Predecessor**: `.specs/features/tmux-orchestration/04-coordination/` (spec · design · tasks) — etapa 4 shipped the gate substrate as **boot-green scaffolding** (`f9f3896`); this etapa closes the gap between "typecheck+unit+build+boot green" and "works with real agents end-to-end".
**Prototype**: `prototypes/mockups/tmux-agent-teams/0-journey.html` (gate bar + done band / merge step — the surface etapa 4 already renders and this etapa makes trustworthy)
**Depends on**: etapa 4 · Coordination (shipped scaffold) + etapa 1/2/3 (shipped). No new etapa dependency; etapa 5 (auto-composition) is referenced only as the owner of `ownedPaths` (see HARD-05).
**Status**: ✅ Implemented 2026-07-16 — typecheck + unit + `coord-e2e` green (see `tasks.md`)

## Why this etapa exists

Etapa 4 landed the entire coordination spine — `GateManager`, the marker substrate (`lib/gates.ts`), `gate-watcher`, `mergeTeamBranch`, the gate bar + done band, role-instruction gate clauses — and it is wired into the daemon (`index.ts` constructs the manager, registers on team-create, reconciles on boot, ticks the stuck-timer every 5 s, routes `team.merge`/`team.gate.force`). `pnpm -r typecheck`, the `gates.test.ts` unit test, the Vite build, and daemon boot are all green.

**But it has never been driven by a real agent.** A code audit for this etapa found the scaffold contains a correctness bug that hangs the happy path, a durability hole in failure state, and a reviewer flow that promises information it never delivers — none of which a typecheck or a `touch`-the-marker manual test surfaces, but all of which the first real team run will hit. This etapa fixes those, folds in fresh tmux(1) research (a `pane-died` accelerator + a provider-blind marker for failure), and ships the reproducible real-agent e2e drive that etapa 4 explicitly deferred.

## Problem Statement

Five concrete gaps between the etapa-4 scaffold and a coordination system a user can trust — **gap 0 is the most severe: it stalls the happy path even with perfectly slug-clean member names**, and hides gap 1 behind it:

0. **The lead deadlocks the build gate forever.** `buildInitialGates` puts every non-reviewer member — **including the lead** — into the `build` gate as a `waiting` slot (`gate-manager.ts:418-421`, `else buildMembers[key]='waiting'`). But the **lead role template never instructs the lead to signal build-done** — it mentions only `plan.done` (`role-templates.ts:17-22`), while the worker template carries the `build-…done` line (`:28`). Since `allFulfilled` requires *every* slot `satisfied`/`forced` (`gate-manager.ts:547-549`), the build gate can never flip `satisfied` while the lead's slot stays `waiting` → the **reviewer is never released** (`gate-manager.ts:215-217`) → **merge never unblocks**. Every team has exactly one lead (proposal invariant), so this fires on *every* run, regardless of names. The model is fixable and coherent once named: worker `build-done` = "my front is built"; **lead `build-done` = "I've committed/integrated all fronts"** — so build-satisfied means all fronts built *and* committed, exactly what the reviewer needs to diff. The scaffold just never gave the lead that instruction (or, alternatively, never excluded it from the gate — a decision, see Open decisions §6). Note this also invalidates the etapa-4 spec's "lead-only team → build vacuously satisfied" edge case: a lead-only team has `buildMembers = {lead}`, which is `open`, not vacuous.

1. **Slug-mismatch bug (silent gate hang).** The worker role template instructs the agent to signal done with
   `echo done > .moide/gates/build-{{name}}.done` — using the **raw** member name (`packages/protocol/src/role-templates.ts:28`). But `GateManager` keys each build slot by the member **slug** (`slugMember(name)` = `slugBranch(name)`; `gate-manager.ts:420`, `buildInitialGates`), and `parseMarker` returns the literal text between `build-`/`.done` verbatim (`lib/gates.ts:74-78`). When a member name is not already slug-clean — spaces, uppercase, or an accent (and the templates are pt-BR, so accented member names are entirely plausible) — the written marker (`build-API Worker.done`) parses to member `"API Worker"`, which is **not** a key in `build.members` (`api-worker`), so `onMarker` hits `!(parsed.member in build.members)` and **drops the marker silently** (`gate-manager.ts:135`). The gate never satisfies; the team hangs with no error. The daemon's own reviewer-release message already emits the **slugged** bounce command (`gate-manager.ts:510`), so daemon-authored and template-authored marker names actively disagree. **Worse still**, the gate slot keys by the *raw* `slugBranch(name)` (`slugMember`), but the tmux session uses the **de-duplicated** `uniqueSlug(slugBranch(name))` (`team-manager.ts:219`) — so two members whose names slug to the same value (e.g. `Frontend`/`front-end` → `frontend`) **collide onto one build slot**, and the injected identity (HARD-02) must carry the *assigned unique* slug, not a re-derived one, or the two disagree again.

2. **Failure state is not restart-durable.** `onMemberExit` folds a non-zero member exit into a `failed` slot and persists it onto `TeamInfo.gates` (`gate-manager.ts:231-249`). But `reconcile()` rebuilds gates from a **full marker scan** — markers win over the persisted cache by design (`gate-manager.ts:371-390`, spec COORD-09 §2) — and **no marker encodes failure**. So after a daemon restart the `failed` slot silently reverts to `waiting`: a dead worker re-reads as "still working", the exact eternal-wait the gate design set out to prevent. Failure is the one gate signal that lives outside the durable substrate.

3. **Reviewer per-front review is hollow.** COORD-04 §2 promises the reviewer is "handed each front's owned paths so it can review `git diff -- <paths>` per front". But `ownedPaths` is hard-coded `''` for every member (`team-manager.ts:231`; auto-composition that fills it is etapa 5), so the reviewer-release message lists fronts with **no paths** (`gate-manager.ts:505-522`) while the reviewer template still tells the agent to run `git diff -- <paths da frente>` (`role-templates.ts:34,36`) — an instruction it cannot follow. The reviewer is set up to either review nothing or review blind.

4. **No real-agent end-to-end validation exists.** Every etapa-4 task is `Tests: none` verified by typecheck + a manual `touch`. The full loop — a real `claude` (or shim) agent that *writes its own marker*, a reviewer that *reads the diff and bounces a front*, a *daemon restart mid-run*, a *force-open*, and a *gated merge that actually lands* — has never run. The stated etapa-4 "pending" item.

Beyond fixing these, tmux(1) research for this etapa surfaced a capability etapa 4 didn't use: **`pane-died` hooks**. Our members run with `remain-on-exit on`, and tmux(1) defines `pane-died` as firing "when the program running in a pane exits, but remain-on-exit is on so the pane has not closed" — i.e. exactly our member-death moment. A `pane-died` hook running `run-shell` can drop the failure marker (with `#{pane_dead_status}`) the instant a member dies, a lower-latency accelerator over the session-exit path — while the daemon-written marker stays the provider-blind truth.

## Goals

- [ ] The **`build` gate is reachable to `satisfied` on every team** — the lead is either an instructed build participant (signals "committed/integrated") or excluded from the gate; no team deadlocks on an unsignalled lead slot. (HARD-08)
- [ ] A member's done/reject signal reaches its gate **regardless of how its name slugs** — daemon-authored and agent-authored marker names are produced by one shared helper, never hand-assembled from a raw name. (HARD-01)
- [ ] Agents signal through a **provider-blind `gate` helper** (`.moide/bin/gate done|approve|reject <front>`) that resolves the slug from an injected identity, so no agent ever hand-types a marker path. Raw `echo` stays a documented fallback. (HARD-02)
- [ ] Member **failure is durable**: a `failed-<slug>` marker on the same substrate survives daemon restart and reconcile, so a dead worker never re-reads as `waiting`. (HARD-03)
- [ ] An **opt-in tmux `pane-died` hook** writes the failure marker at death-time as a latency accelerator; truth remains the daemon-written marker; pty/Windows unaffected. (HARD-04)
- [ ] The **reviewer flow is honest**: with `ownedPaths` empty it reviews the single branch diff and says so; per-front path scoping is explicitly deferred to etapa 5, and the release message never instructs a diff it can't scope. (HARD-05)
- [ ] A **reproducible real-agent e2e drive** exercises build → review → reject → re-satisfy → merge, plus a mid-run daemon restart and a force-open, on an isolated daemon with a deterministic agent. (HARD-06)
- [ ] `proposal.md` and the etapa-4 spec are **truthed**: marker substrate reality, the `pane-died` research, and the vacuous-`plan`-gate known limitation are documented; the etapa-4 row and this 4b row reflect real status. (HARD-07)

## Out of Scope

| Feature | Goes to |
|---|---|
| Deriving `ownedPaths` / front→path map (context sources → composition) | etapa 5 · Auto-composition — this etapa consumes `ownedPaths` when present and degrades honestly when empty; it never computes it |
| A real `plan` → `build` hold (lead plans, then releases workers) | etapa 5 — the `plan` gate stays vacuously `satisfied`; this etapa only documents that as a known limitation, not a bug |
| Settings → Times templates / per-team instruction editor | etapa 6 |
| New gate kinds, multi-branch merges, conflict-resolution UI | Not planned — single-worktree, one diff, one merge (proposal invariant) |
| Control-mode `-CC` event bus | Proposal-level spike; `pane-died` hook (HARD-04) is the only tmux primitive this etapa adds, and it stays optional |
| Rewriting etapa-4's shipped GateManager/gate-watcher/merge/UI | Out — they stand; this etapa adds/fixes at the seams, it does not re-implement |

## User Stories

### P1: The lead can actually close the build gate ⭐ MVP (blocks everything)

**User Story**: As a user, I want the build gate to be able to reach `satisfied` on every team, so the lifecycle can advance to review and merge at all — today the lead's own build slot is never signalled and the team deadlocks.

**Why P1**: This fires on **every** team (there is always exactly one lead) regardless of member names, and it blocks the reviewer release and the merge — nothing downstream of `build` can run. It is the single most important fix in this etapa.

**Acceptance Criteria**:
1. WHEN a team is created THEN the `build` gate SHALL be reachable to `satisfied` — either the lead is a build participant that IS instructed to signal build-done, or it is excluded from the build gate; a lead whose slot can never be satisfied SHALL NOT exist. (HARD-08)
2. WHEN the chosen model is "lead signals" THEN the lead role template SHALL instruct the lead to signal build-done **after it has committed/integrated all fronts**, with the semantics documented (worker build-done = "front built"; lead build-done = "committed") so the reviewer diffs a real committed branch. (HARD-08)
3. WHEN all workers have signalled build-done but the lead has not THEN the `build` gate SHALL remain `open` waiting on the lead — the "committed" step is a real, visible barrier, not skipped. (HARD-08)
4. WHEN a lead-only team (no workers, no reviewer) is created THEN its lifecycle SHALL still terminate coherently (build waits on the lead's own signal, then review is vacuous) — the etapa-4 "lead-only ⇒ build vacuously satisfied" edge case is corrected to match the code. (HARD-08)

**Independent Test**: create a lead + 2 workers (slug-clean names); both workers signal done → `build` reads `2/3` and stays `open` (waiting on the lead); the lead signals done → `build` flips `satisfied` and the reviewer is released. Before this etapa, `build` sticks at `2/3` forever.

### P1: The happy path actually completes ⭐ MVP

**User Story**: As a user, I want a worker's "done" signal and a reviewer's approve/reject to reach the gate for **any** member name — not just accidentally-slug-clean ones — so the team doesn't silently hang on a gate that will never satisfy.

**Why P1**: This is a correctness bug that breaks the core etapa-4 demo for any team whose members are named like humans name things ("Frontend", "API worker", "Revisão"). Until it's fixed, "coordination" doesn't coordinate.

**Acceptance Criteria**:
1. WHEN a member of ANY name signals done THEN the marker it is told to write SHALL parse to the exact slug key `GateManager` holds for it — verified for names with spaces, uppercase, and accents. (HARD-01)
2. WHEN the daemon emits a bounce/approve/done instruction AND a role template emits the same instruction THEN both SHALL be produced by the **same** marker-name helper — there SHALL be no path where one uses a raw name and the other a slug. (HARD-01)
3. WHEN a member runs `.moide/bin/gate done` (worker/lead) or `.moide/bin/gate approve` / `.moide/bin/gate reject <front>` (reviewer) THEN the helper SHALL resolve the member's slug from an moIDE-injected identity and write the correct marker, with no marker path typed by the agent. (HARD-02)
4. WHEN the `gate` helper is unavailable (e.g. an adapter that didn't inherit the env) THEN the raw `echo … > .moide/gates/…` form SHALL remain a documented, working fallback that the templates still show. (HARD-02)

**Independent Test**: create a team with a worker literally named `API Worker` and a reviewer named `Revisão`; have each run the `gate` helper (`gate done`, `gate approve`); the build gate reaches `1/1` then `build` satisfied, and `review` satisfies — none of the markers is dropped. Repeat with the raw `echo` fallback → identical result.

### P1: A dead worker stays dead across restart ⭐ MVP

**User Story**: As a user, I want a worker that crashed to keep reading as `failed` after I restart the daemon, so a restart mid-run doesn't quietly turn a failure back into an eternal wait.

**Why P1**: The whole point of a `failed` slot (etapa-4 COORD-08 §4) is that a dead worker reads as a failure to act on. If a restart erases that, the safety property is a lie.

**Acceptance Criteria**:
1. WHEN a member exits non-zero THEN the daemon SHALL write a durable `failed-<slug>` marker into `.moide/gates/` (provider-blind — both backends), in addition to the in-memory slot. (HARD-03)
2. WHEN the daemon restarts THEN `reconcile`'s full marker scan SHALL re-derive the `failed` slot from that marker — a dead worker never reverts to `waiting`. (HARD-03)
3. WHEN a previously-failed member later re-satisfies its build THEN the stale `failed-<slug>` marker SHALL be consumed (deleted), mirroring the reject-consume path, so the slot can go green again. (HARD-03)
4. WHEN running on tmux AND the `pane-died` accelerator is enabled THEN the failure marker MAY be written by the hook at death-time; correctness SHALL NOT depend on the hook — the daemon path is the guarantee, the hook is only lower latency. (HARD-04)

**Independent Test**: open `build` waiting on 2 members; kill one → slot reads `failed` and `failed-<slug>` exists on disk; restart the daemon → after reconcile the slot still reads `failed` (not `waiting`); re-run that member to done → `failed-<slug>` is gone and the slot goes `satisfied`.

### P2: The reviewer reviews something real

**User Story**: As a user, I want the reviewer to be told exactly what it can review given the information the team actually has, so it produces a real review instead of following an instruction (`git diff -- <paths>`) for paths that don't exist.

**Why P2**: High value, but the team is still coordinatable (build gate works, merge works) with a whole-diff reviewer; this makes the review trustworthy rather than possible.

**Acceptance Criteria**:
1. WHEN `ownedPaths` is empty for every member (today's reality pre-etapa-5) THEN the reviewer-release message SHALL instruct a review of the **single branch diff** (`git diff <base>...<branch>`) and SHALL state that per-front path scoping is pending etapa 5 — it SHALL NOT instruct `git diff -- <paths>` with no paths. (HARD-05)
2. WHEN `ownedPaths` is present for a member (etapa-5 future) THEN the message SHALL switch to per-front `git diff -- <ownedPaths>` for that member — the honest-degradation branch SHALL be keyed on presence, not removed. (HARD-05)
3. WHEN the reviewer template renders THEN it SHALL match the release-message contract — no standing instruction to diff paths the release message doesn't provide. (HARD-05)

**Independent Test**: release the reviewer on a team with empty `ownedPaths` → the message says "review `git diff <base>...<branch>`; per-front scoping pending etapa 5" and never prints an empty `git diff --`. Inject a fake `ownedPaths` for one member → that member's line switches to `git diff -- <those paths>`.

### P2: Prove it with a real agent

**User Story**: As a user, I want a reproducible script that drives a real team through the entire lifecycle so that "coordination works" is a green check I can re-run, not a claim.

**Acceptance Criteria**:
1. WHEN the e2e harness runs against an isolated daemon (own config dir + tmux socket) with a deterministic agent (real `claude` or a scripted shim) THEN it SHALL drive: spawn team (lead + 2 workers + reviewer) → each worker signals done via the `gate` helper → `build` satisfies → reviewer released → reviewer **rejects** one front → that front reopens → worker re-satisfies → reviewer approves → `review` satisfies → **merge** lands `team/<slug>` into base. (HARD-06)
2. WHEN the harness kills the daemon after the first worker's done and restarts it THEN gate state SHALL re-derive from markers (`build 1/2`), proving COORD-09 with a real run. (HARD-06)
3. WHEN a member is killed mid-run THEN the harness SHALL assert the `failed-<slug>` marker + slot, and a **force-open** SHALL let the lifecycle proceed with the recorded audit note. (HARD-06)
4. WHEN the merge lands THEN `git log <base>` SHALL show the team branch, `.moide/` markers SHALL NOT appear in the merged diff (ignore is effective), and every precondition failure path SHALL block with its named reason. (HARD-06, validates COORD-07 + the `.moide/` ignore)

**Independent Test**: this story *is* the test — `pnpm --filter @moide/agent-host coord-e2e` (or the documented runbook) exits 0 having asserted every transition above.

## Edge Cases

- Member name slugs to the same value as another member's (collision) → team creation de-dupes the slug for the tmux session (`team-manager.ts:219`, `uniqueSlug`) but **that assigned slug is not persisted on the member record** (`team-manager.ts:254-262` has no `slug` field) and `buildInitialGates` re-derives `slugBranch(name)`, dropping the de-dup → two members collide on one build slot. Fix requires persisting the assigned slug on `TeamMemberInfo` and keying the slot + the injected `MOIDE_MEMBER_SLUG` + the template off *that one* value, not a re-derivation. (HARD-01/02 — see design)
- An adapter (or a shell member) that doesn't inherit the injected `MOIDE_MEMBER_SLUG` env → the `gate` helper prints a clear error and the raw-`echo` fallback (with the correct slug, shown pre-resolved in the rendered template) still works. (HARD-02)
- `failed-<slug>` marker present AND `build-<slug>.done` present at once (a member that failed then was respawned to done) → build-done wins for that slot (re-satisfied); the stale `failed-<slug>` is consumed like a stale `reject-`. Order-independent: the reconcile scan applies both and the fold lands on `satisfied`. (HARD-03)
- `pane-died` hook fires on tmux but the daemon is down → the hook writes the marker directly to disk; reconcile picks it up (the accelerator degrades to durable-marker, which is the point). (HARD-04)
- `pane-died` vs `pane-exited`: only `pane-died` (remain-on-exit path) is used — a member killed by the user flows through the existing client-exit path, and the daemon must not double-write a failure marker for a clean/again-respawnable exit. Hook writes ONLY on non-zero `#{pane_dead_status}`. (HARD-04)
- Reviewer released with mixed `ownedPaths` (some members have paths, some empty) → per-member branch: paths-present members get `git diff -- <paths>`, empty members get the whole-diff note. No all-or-nothing. (HARD-05)
- e2e harness on a machine without `claude` → the scripted shim (writes markers on cue) stands in; the harness never requires a paid agent to prove the *coordination* mechanics. (HARD-06)

## Requirement Traceability

| ID | Story | What | Status |
|---|---|---|---|
| HARD-01 | Happy path | One shared marker-name helper for daemon + templates; templates emit the **slug**, never the raw name; parse round-trips for spaced/uppercase/accented names | Done |
| HARD-02 | Happy path | `.moide/bin/gate` provider-blind helper resolving slug from injected `MOIDE_MEMBER_SLUG`; templates instruct it; raw `echo` documented fallback | Done |
| HARD-03 | Dead worker durable | `failed-<slug>` marker written by daemon on exit≠0; parsed + folded + reconciled; consumed on re-satisfy | Done |
| HARD-04 | Dead worker durable | Opt-in tmux `pane-died` → `run-shell` failure-marker accelerator; truth stays daemon marker; pty/Windows no-op | Done |
| HARD-05 | Reviewer real | Honest reviewer degradation on empty `ownedPaths` (whole-diff + etapa-5 note); per-path branch kept for when paths arrive; template ↔ message contract match | Done |
| HARD-06 | Prove it | Reproducible real-agent/shim e2e: build→review→reject→re-satisfy→merge + restart reconcile + kill→force-open + `.moide` ignore assertion | Done |
| HARD-07 | (cross-cutting) | Truth the docs: proposal Coordination-primitives + etapa-4 row + `pane-died` research + vacuous-`plan` known-limitation; add 4b row | Done |
| HARD-08 | Lead closes build | Lead build-gate participation: lead signals "committed/integrated" (template + persisted-slug slot) OR is excluded; build reachable to `satisfied` on every team; lead-only edge corrected | Done |

**Coverage:** 8 total, 8 mapped to stories, 0 unmapped.

## Success Criteria

- [ ] A team whose members have spaced/uppercase/accented names completes build → review → merge with **zero** dropped markers (HARD-01/02 independent tests green).
- [ ] Kill a worker, restart the daemon → the slot still reads `failed` from its marker; re-satisfy → marker consumed, slot green (HARD-03 test green).
- [ ] With `pane-died` accelerator enabled the failure marker appears at death-time; disabling it (or on pty) the daemon path still produces the identical marker — proving the hook is not load-bearing (HARD-04).
- [ ] The reviewer-release message never prints an empty `git diff --`; it degrades to the whole-diff note when `ownedPaths` is empty and switches to per-path when injected (HARD-05).
- [ ] `pnpm --filter @moide/agent-host coord-e2e` (or the documented runbook) drives the full lifecycle + restart + force-open and exits 0; the merged `git log` shows the team branch and no `.moide/` paths (HARD-06).
- [ ] `pnpm -r typecheck` green; `gates.test.ts` extended for `failed-`/slug round-trips and green; existing smoke test green; etapa 1–4 behavior unchanged.
- [ ] Proposal Roadmap table shows a `4b` row and the etapa-4 row truthed; Coordination-primitives prose reflects marker substrate + `pane-died` (HARD-07) — same commit(s).

## Open decisions (surface before Design)

Deliberate defaults in this draft; flag at approval to steer otherwise:

1. **Fix the slug bug at the source (helper + slug in templates), not by making the parser lenient.** A tolerant parser that slug-normalizes `parsed.member` would also "work", but it hides the mismatch and lets two conventions drift. Chosen: one helper, slug everywhere. Alternative: normalize in `parseMarker`.
2. **Failure marker written by the daemon (provider-blind), with the tmux `pane-died` hook as an opt-in accelerator** — not the hook as the primary. Keeps pty/Windows first-class and correctness off tmux. Alternative: hook-primary on tmux, daemon-only on pty (two code paths for the truth — rejected).
3. **`gate` helper identity via an injected env var** (`MOIDE_MEMBER_SLUG`, and `MOIDE_GATES_DIR` for robustness) set at member launch — not by parsing tmux options or the pane title. Env is provider-blind and works on pty. Alternative: `tmux show-options -pv @member` (tmux-only).
4. **Reviewer degradation is honest-and-deferred, not a mini-etapa-5.** We will not attempt to derive per-front paths from git attribution here (workers don't commit, so there's nothing to attribute) — the whole-diff review + explicit etapa-5 note is the chosen stopgap. Alternative: heuristically split by top-level dir (rejected — guesses ownership the team never declared).
5. **e2e ships as a scripted-shim-capable harness**, so it runs in CI/headless without a paid agent, with an opt-in real-`claude` mode. Alternative: real-agent-only (not reproducible in CI).
6. **Lead model = "lead signals committed" (stays in the build gate, template gains the instruction)**, NOT "exclude the lead from the build gate". Rationale: the reviewer must diff a *committed* branch, and the lead is the sole committer — so its build-done is the natural "integration done" barrier the reviewer needs. Excluding the lead would release the reviewer on workers-edited-but-uncommitted state (`git diff base...branch` would be empty/partial). Alternative (exclude lead): simpler slot math, but the reviewer can review before commit — rejected. **Flag at approval if you'd rather exclude the lead** — it flips HARD-08's shape.
