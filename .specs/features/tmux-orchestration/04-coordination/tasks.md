# Coordination Tasks (etapa 4 de tmux-orchestration)

**Design**: `.specs/features/tmux-orchestration/04-coordination/design.md`
**Spec**: `.specs/features/tmux-orchestration/04-coordination/spec.md`
**Status**: ✅ Implemented (all 15 tasks) — typecheck + unit (`gates.test.ts`) + Vite build + daemon boot green. Pending: real-agent e2e drive (macOS + tmux + `claude`: create team → touch markers → bar advances → land merge).

## Prerequisites — all SHIPPED (was "blocked-on", now resolved)

E1/E2/E3 landed on `feat/tmux-orchestration-01-team-core` and were merged into this branch before implementation. Interfaces were grounded against the real shipped code (see the reconciliation notes below), not the pre-shipping assumptions in the spec/design.

| Ref | Provides | Reconciliation applied |
|---|---|---|
| **E1** = etapa 1 · Team core | `TeamManager`, `TeamInfo`, roster, `reconcile()`, role templates | `TeamInfo.status` was `active\|ended` → added `merged`; members have no `ownedPaths` (always `''`); gate slots key by `slugBranch(member.name)` |
| **E2** = etapa 2 · Observability | activity signal | It's `SessionInfo.activity: 'working'\|'idle'\|'attention'` (transcript-growth derived), joined by `member.sessionId`. Merge "nobody working" + the silence hint (UI-side, T13/GateBar) read it. |
| **E3** = etapa 3 · Control | send-to-one | Real API is `SessionManager.sendText(sessionId, text)` — reviewer release uses it (T7). |

Key design reconciliation: gate state rides the **existing `team.updated {team}`** broadcast (gates live on `TeamInfo.gates`); only `team.merge`/`team.merge.result`/`team.gate.force` were added. `wait-for` is not used — markers + `fs.watch` are truth and live path.

## Test strategy (no TESTING.md — greenfield)

Repo has **no unit/e2e framework** (per CLAUDE.md): the only automated gates are `pnpm -r typecheck`
and the daemon smoke test (`pnpm --filter @moide/agent-host smoke`, needs a running daemon). So every
task is `Tests: none`; verification is **typecheck + smoke + manual marker-file drive** (touch a marker,
observe gate state over WS / in the bar). This matches how etapa 1's spec defines its Independent Tests.

**Gate check commands:**
- `quick` → `pnpm -r typecheck`
- `full`  → `pnpm -r typecheck` **and** `pnpm --filter @moide/agent-host smoke` (daemon up)
- `manual` → drive markers per the task's Verify block and observe

## Tools (per skill step 6)

Default for all tasks: **native tools** (Read/Edit/Write/Bash) — no MCP or Skill required; this is a
typed TS monorepo edited in place. Override at execution if you want a specific agent/skill. Diagram
updates (if any) → check `mermaid-studio` first.

---

## Execution Plan

### Phase 1 · Protocol + substrate foundation

```
T1 ──→ T2
T3 (independent)
```

### Phase 2 · Daemon core

```
        ┌→ T4 ─┐
T3 ─────┤      │
T1,T2 ──┴──────┴→ T6 ──┬──→ T7
T5 (independent) ──────┤
                       ├──→ T8
                       ├──→ T9   (also needs T5)
                       └──→ T10
```

### Phase 3 · Wiring + role instructions

```
T2,T6,T9 ──→ T11
T3 ──→ T12   (independent of daemon core)
```

### Phase 4 · UI

```
        ┌→ T13 ─┐
T1,T11 ─┤       ├──→ T15
        └→ T14 ─┘
```

---

## Task Breakdown

### T1: Gate protocol entities
**What**: Add `GateKind`, `GateMemberState`, `GateInfo` zod entities; extend `TeamInfo` with `gates: GateInfo[]` and a `'merged'` team status.
**Where**: `packages/protocol/src/entities.ts`
**Depends on**: E1 (`TeamInfo` must exist)
**Reuses**: existing zod entity style in `entities.ts` (`SessionInfo`, `WorkspaceInfo`)
**Requirement**: COORD-01
**Tools**: native
**Done when**:
- [ ] `GateKind` = `plan|build|review|merge`; `GateMemberState` = `waiting|satisfied|failed|forced`; `GateInfo` per design data model (state, members record, stuck, forced, timeoutMs).
- [ ] `TeamInfo` gains `gates` + `'merged'` status; `.default()`s so older persisted teams parse.
- [ ] Gate check passes: `pnpm -r typecheck`
**Tests**: none · **Gate**: quick
**Verify**: `pnpm -r typecheck` green; a hand-written `GateInfo.parse({...})` round-trips.

### T2: Gate protocol messages + parse
**What**: Add server messages `team.gate`, `team.merge.result`; client messages `team.merge`, `team.gate.force`; ensure `parseClientMessage`/`parseServerMessage` cover them.
**Where**: `packages/protocol/src/messages/server.ts`, `messages/client.ts`, `parse.ts`
**Depends on**: T1
**Reuses**: existing discriminated-union + `parse.ts` pattern
**Requirement**: COORD-01
**Tools**: native
**Done when**:
- [ ] Four messages added to the correct unions with zod payloads from design.
- [ ] Round-trips through `parse*`; malformed frame → typed error/drop (existing behavior), not throw.
- [ ] Gate check passes: `pnpm -r typecheck`
**Tests**: none · **Gate**: quick
**Verify**: parse a sample `team.gate` and a malformed variant; former validates, latter is rejected cleanly.

### T3: Marker convention helpers + `.moide/` ignore [P]
**What**: Shared marker-name builders/parsers (`buildMarker`, `reviewMarker`, `rejectMarker`, `planMarker`, `parseMarker`) + a `.moide/gates/` dir ensurer + ensure `.moide/` is git-ignored inside a worktree so markers never dirty the team diff.
**Where**: `packages/agent-host/src/lib/gates.ts` (new) + extend `lib/git.ts` (`ensureWorktreesIgnored` sibling, e.g. `ensureMoideIgnored`)
**Depends on**: none (pure; independent of E1)
**Reuses**: `lib/git.ts` `ensureWorktreesIgnored` pattern; `node:fs`/`node:path`
**Requirement**: COORD-03
**Tools**: native
**Done when**:
- [ ] Marker builders/parsers are total + reversible for known kinds; unknown name → `null` (never throws).
- [ ] `ensureMoideIgnored(worktree)` adds `.moide/` to the worktree's ignore without duplicating.
- [ ] Gate check passes: `pnpm -r typecheck`
**Tests**: none · **Gate**: quick
**Verify**: `parseMarker(buildMarker('worker-1'))` → `{kind:'build', member:'worker-1'}`; `parseMarker('garbage')` → `null`.

### T4: gate-watcher (clone of exit-watcher) [P]
**What**: `startGateWatcher(gatesDir, onMarker)` — fs.watch a single team's `.moide/gates/`, debounce, emit `onMarker(markerName)` for `*.done` and `reject-*`, swallow partial reads, return a disposer.
**Where**: `packages/agent-host/src/watchers/gate-watcher.ts` (new)
**Depends on**: T3 (marker matching)
**Reuses**: `watchers/exit-watcher.ts` **verbatim structure** (fs.watch, `DEBOUNCE_MS`, disposer)
**Requirement**: COORD-03
**Tools**: native
**Done when**:
- [ ] Watches per-team dir (not global); matches only known marker patterns; keys by full marker name.
- [ ] Missing dir doesn't crash; disposer clears timers + closes watcher.
- [ ] Gate check passes: `pnpm -r typecheck`
**Tests**: none · **Gate**: quick + manual
**Verify**: start watcher on a tmp dir; `touch build-x.done` → callback fires once (post-debounce); `touch reject-front` → fires; `touch note.txt` → no fire.

### T5: `mergeTeamBranch` + precondition helpers [P]
**What**: Add `mergeTeamBranch(bin, repoPath, teamBranch, baseBranch)` (`--no-ff`, never `--force`, returns `{ok}`/`{ok:false,reason}` instead of throwing) and assemble the precondition set (reuse `isDirty`, `fetchQuiet`+`aheadBehind`, `refExists`).
**Where**: `packages/agent-host/src/lib/git.ts`
**Depends on**: none
**Reuses**: `git.ts` `isDirty`, `aheadBehind`, `fetchQuiet`, `refExists`, `rebaseOntoBase` style
**Requirement**: COORD-07
**Tools**: native
**Done when**:
- [ ] `mergeTeamBranch` merges cleanly or returns a `reason` on conflict/git error — no throw, no partial land.
- [ ] Precondition helper reports dirty / base-moved / missing-ref distinctly.
- [ ] Gate check passes: `pnpm -r typecheck`
**Tests**: none · **Gate**: quick + manual
**Verify**: in a scratch repo, merge a clean team branch → base advances; force a conflict → `{ok:false, reason}` and base untouched.

### T6: GateManager core (state fold + idempotent apply + broadcast)
**What**: `GateManager` owning gate truth: `registerTeam` (init 4 gates, ensure dir, start watcher), `onMarker` idempotent apply (`build-<m>.done`→member satisfied; gate flips when its member set all satisfied; `review.done`→review satisfied only if no `reject-*`; `plan.done`→plan satisfied), broadcast `team.gate` on change.
**Where**: `packages/agent-host/src/managers/gate-manager.ts` (new)
**Depends on**: T1, T2, T3, T4
**Reuses**: `session-manager.ts` manager→broadcast pattern; TeamManager reference (E1)
**Requirement**: COORD-02, COORD-03
**Tools**: native
**Done when**:
- [ ] Apply is idempotent (duplicate marker events = one state change); marker presence is source of truth.
- [ ] Two-member front satisfies `build` only when both markers present (spec edge case).
- [ ] Correctness never depends on any live signal (no `wait-for`).
- [ ] Gate check passes: `pnpm -r typecheck`
**Tests**: none · **Gate**: quick + manual
**Verify**: register a 2-worker team; touch one `build-*.done` → `team.gate` shows `build 1/2`; touch second → `build` satisfied; re-touch first → no duplicate transition.

### T7: Reviewer release + reject cycle
**What**: On `build` satisfied, release the reviewer by delivering the front→ownedPaths map (via E3 `send-keys`); on `reject-<front>` reopen that front's `build` gate, clear owning members, re-park reviewer; on the front re-satisfying, delete the consumed `reject-*` marker.
**Where**: `packages/agent-host/src/managers/gate-manager.ts`
**Depends on**: T6, E3 (`send-keys`)
**Reuses**: front→member map from `TeamInfo` (E1); marker helpers (T3)
**Requirement**: COORD-04, COORD-05
**Tools**: native
**Done when**:
- [ ] Reviewer receives ownedPaths per front exactly when `build` flips satisfied.
- [ ] A reject rolls `build` backward for only the owning member(s); green fronts stay green.
- [ ] Reviewer is re-parked until the reopened front re-satisfies; cycle is idempotent.
- [ ] **E3 gap**: if `send-keys` isn't available yet, deliver via a stubbed member-message hook + TODO; state machine still correct.
- [ ] Gate check passes: `pnpm -r typecheck`
**Tests**: none · **Gate**: quick + manual
**Verify**: satisfy `build`; drop `reject-frontend` → bar rolls to `build 2/3`, reviewer waiting; re-satisfy → reviewer re-released, `reject-frontend` gone.

### T8: Stuck-gate handling (timeout + failed + silence hint)
**What**: Opt-in per-gate `timeoutMs` → flag `stuck`; member exit≠0 (E1 exit signal) → that member reads `failed` on awaited gates; E2 `silent` → `likely-stuck` hint (non-state, degrades to absent if E2 missing).
**Where**: `packages/agent-host/src/managers/gate-manager.ts`
**Depends on**: T6, E1 (exit signal); E2 optional
**Reuses**: exit-watcher → `applyBackendExit` path (E1); etapa 2 silence (optional)
**Requirement**: COORD-08
**Tools**: native
**Done when**:
- [ ] `timeoutMs` default 0 (disabled); when set + exceeded → `stuck:true`, never auto-resolve.
- [ ] Member exit≠0 → `failed` slot distinct from `waiting`.
- [ ] Silence hint is additive metadata; its absence changes nothing.
- [ ] Gate check passes: `pnpm -r typecheck`
**Tests**: none · **Gate**: quick + manual
**Verify**: open `build` waiting on 2; kill one member → its slot reads `failed`, not `waiting`.

### T9: requestMerge + forceOpen
**What**: `requestMerge(teamId)` = check preconditions (review satisfied, nobody `working` [E2, degrade to "no live member" via E1], clean worktree, base reachable) → `mergeTeamBranch` (T5) → set team `merged` or return typed `team.merge.result{ok:false,reason}`; `forceOpen(teamId, kind, by)` flips a gate satisfied with an audit note (outstanding recorded); no auto-cleanup of worktree/members.
**Where**: `packages/agent-host/src/managers/gate-manager.ts`
**Depends on**: T6, T5
**Reuses**: T5 preconditions + merge; audit note shape from `GateInfo.forced` (T1)
**Requirement**: COORD-07, COORD-08
**Tools**: native
**Done when**:
- [ ] Any failed precondition → blocked with the named reason; **no** git write.
- [ ] Success → team `merged`, worktree + members left intact.
- [ ] `forceOpen` records `{by, at, outstanding}`; late markers on a forced gate ignored but audited.
- [ ] Gate check passes: `pnpm -r typecheck`
**Tests**: none · **Gate**: quick + manual
**Verify**: satisfy `review`, leave a member "working" → merge blocked naming that precondition; clear it → merge lands; `git log base` shows the team branch.

### T10: GateManager reconcile
**What**: On boot, for each live team: full-scan `.moide/gates/`, rebuild `GateInfo` from present markers (markers win over persisted cache), restart the gate-watcher; dead tmux server → dispose gates with the team.
**Where**: `packages/agent-host/src/managers/gate-manager.ts` + hook into E1 `reconcile()`
**Depends on**: T6, E1 (`reconcile`)
**Reuses**: E1 reconcile lifecycle; T3 scan helper
**Requirement**: COORD-09
**Tools**: native
**Done when**:
- [ ] Post-restart gate state equals on-disk markers, even for markers written while daemon was down.
- [ ] Persisted/marker disagreement → markers win.
- [ ] Dead server → no zombie gates.
- [ ] Gate check passes: `pnpm -r typecheck`
**Tests**: none · **Gate**: full (smoke) + manual
**Verify**: satisfy 1 of 2 build members, restart daemon → `build 1/2`; write 2nd marker while down, start → `build` satisfied.

### T11: server.ts routing + GateManager construction
**What**: Construct `GateManager` in `index.ts`; route client `team.merge`→`requestMerge`, `team.gate.force`→`forceOpen`; broadcast `team.gate` on every change; broadcast `team.merge.result`.
**Where**: `packages/agent-host/src/server.ts`, `src/index.ts`
**Depends on**: T2, T6, T9
**Reuses**: existing `ClientMessage`→manager routing + broadcast in `server.ts`
**Requirement**: COORD-01, COORD-02
**Tools**: native
**Done when**:
- [ ] Both client messages routed; unknown/malformed → existing typed-error path.
- [ ] `team.gate` reaches a subscribed WS client on state change.
- [ ] Gate check passes: `pnpm -r typecheck` **and** smoke green.
**Tests**: none · **Gate**: full
**Verify**: over WS, touch a marker → client receives `team.gate`; send `team.merge` with a failing precondition → receives `team.merge.result{ok:false}`.

### T12: Role-instruction gate clauses [P]
**What**: Extend etapa 1 built-in lead/worker/reviewer templates with the provider-agnostic marker-write convention (worker: `echo done > .moide/gates/build-{{name}}.done`, don't commit; reviewer: review `git diff -- {{ownedPaths}}` then `review.done` or `reject-<front>`; lead: `plan.done`).
**Where**: etapa 1 template source (extend, not new)
**Depends on**: E1 (templates), T3 (marker names)
**Reuses**: TEAM-03 variable render (`{{name}} {{ownedPaths}}` …)
**Requirement**: COORD-03, COORD-04
**Tools**: native
**Done when**:
- [ ] Each rendered template emits the exact marker paths T3 parses.
- [ ] Instructions are adapter-blind (plain shell/file ops; no Claude-specific verbs).
- [ ] Gate check passes: `pnpm -r typecheck`
**Tests**: none · **Gate**: quick + manual
**Verify**: render worker template for `{name:'worker-1'}` → contains `build-worker-1.done` matching `parseMarker`.

### T13: GateBar UI [P]
**What**: `GateBar.tsx` — render `plan → build → review → merge` with per-gate state (open/satisfied), `waiting N/M`, outstanding member names, and `stuck`/`failed`/`forced` styling.
**Where**: `apps/desktop/src/components/GateBar.tsx` (new)
**Depends on**: T1 (types), T11 (broadcast)
**Reuses**: existing roster/card styling; `TeamInfo.gates` via `App.tsx` state
**Requirement**: COORD-06, COORD-08
**Tools**: native
**Done when**:
- [ ] Reflects `team.gate` payload; open gate shows count + outstanding names; failed/forced visually distinct.
- [ ] Gate check passes: `pnpm -r typecheck`
**Tests**: none · **Gate**: quick + manual
**Verify**: feed a mock `TeamInfo.gates` → bar renders `build 1/2` with the outstanding member named; forced gate shows the audit affordance.

### T14: DoneBand + merge/force actions UI [P]
**What**: `DoneBand.tsx` — appears on `review` satisfied, shows branch + per-front diffstat + a merge button (→ `team.merge`); a force-open affordance on stuck gates (→ `team.gate.force`); handle `team.merge.result` (success/blocked-with-reason).
**Where**: `apps/desktop/src/components/DoneBand.tsx` (new) + `lib/daemon.ts` senders
**Depends on**: T1, T11
**Reuses**: `DaemonClient` typed send; existing button/affordance patterns
**Requirement**: COORD-07, COORD-08
**Tools**: native
**Done when**:
- [ ] Merge button disabled/hidden until `review` satisfied; blocked result surfaces the named reason.
- [ ] Force-open sends `team.gate.force`; no client-side gate mutation (daemon is authority).
- [ ] Gate check passes: `pnpm -r typecheck`
**Tests**: none · **Gate**: quick + manual
**Verify**: mock `review` satisfied → band appears; click merge → `team.merge` sent; mock `{ok:false,reason}` → reason shown, band stays actionable.

### T15: Roster integration
**What**: Mount `GateBar` + `DoneBand` in the etapa 1 team roster view; consume `TeamInfo.gates` in `App.tsx` state driven by `team.gate`.
**Where**: `apps/desktop/src/App.tsx` + etapa 1 roster component
**Depends on**: T13, T14, E1 (roster)
**Reuses**: E1 roster grid; `App.tsx` ServerMessage-driven state machine
**Requirement**: COORD-06, COORD-07
**Tools**: native
**Done when**:
- [ ] Selecting a team shows the gate bar above the roster and the done band on review-green.
- [ ] `team.gate` updates re-render both without a full refetch.
- [ ] Gate check passes: `pnpm -r typecheck`
**Tests**: none · **Gate**: full + manual
**Verify**: end-to-end on macOS + brew tmux — create team, drive markers, watch bar advance `build → review → merge`, land the merge.

---

## Parallel Execution Map

```
Phase 1:  T1 ─→ T2         T3 [P, independent]
Phase 2:  after T1,T2,T3:
            T4 [P] ─┐
            T5 [P] ─┤
                    └─→ T6 ─┬─→ T7
                            ├─→ T8
                            ├─→ T9 (+T5)
                            └─→ T10
Phase 3:  T6,T9 done → T11        T3 done → T12 [P]
Phase 4:  after T1,T11:
            T13 [P] ─┐
            T14 [P] ─┴─→ T15
```

`[P]` pairs touch disjoint files (T4 watcher vs T5 git; T13 vs T14 separate components; T12 templates
vs everything). Repo-wide `pnpm -r typecheck` is the only shared gate — safe to run per task.

---

## Validation Tables

### Granularity Check

| Task | Scope | Status |
|---|---|---|
| T1 | entities (1 file, cohesive) | ✅ |
| T2 | messages+parse (1 concept, 3 files, cohesive) | ✅ |
| T3 | marker helpers + ignore (1 concept) | ✅ |
| T4 | 1 watcher | ✅ |
| T5 | 1 git fn + preconditions | ✅ |
| T6 | GateManager core (1 class, 1 concern) | ✅ |
| T7 | reviewer/reject cycle (1 concern) | ✅ |
| T8 | stuck-handling (1 concern) | ✅ |
| T9 | merge/forceOpen (1 concern) | ✅ |
| T10 | reconcile (1 concern) | ✅ |
| T11 | routing/wiring (1 concern) | ✅ |
| T12 | template clauses (1 concern) | ✅ |
| T13 | 1 component | ✅ |
| T14 | 1 component + senders | ✅ |
| T15 | integration (1 concern) | ✅ |

> T6–T10 all edit `gate-manager.ts` in separate concerns — cohesive slices of one class, sequenced (not `[P]`) to avoid same-file races. Acceptable per "2–3 related things in same file, sequenced."

### Diagram ↔ Definition Cross-Check

| Task | Depends on (body) | Diagram arrows in | Status |
|---|---|---|---|
| T1 | E1 | (root) | ✅ |
| T2 | T1 | T1→T2 | ✅ |
| T3 | none | (root) | ✅ |
| T4 | T3 | T3→T4 | ✅ |
| T5 | none | (root) | ✅ |
| T6 | T1,T2,T3,T4 | T1,T2,T3,T4→T6 | ✅ |
| T7 | T6,E3 | T6→T7 | ✅ |
| T8 | T6,E1 | T6→T8 | ✅ |
| T9 | T6,T5 | T6→T9, T5→T9 | ✅ |
| T10 | T6,E1 | T6→T10 | ✅ |
| T11 | T2,T6,T9 | T2,T6,T9→T11 | ✅ |
| T12 | E1,T3 | T3→T12 | ✅ |
| T13 | T1,T11 | T1,T11→T13 | ✅ |
| T14 | T1,T11 | T1,T11→T14 | ✅ |
| T15 | T13,T14,E1 | T13,T14→T15 | ✅ |

No two `[P]` tasks depend on each other (T4⊥T5, T13⊥T14, T12⊥daemon). ✅

### Test Co-location Validation

| Task | Code layer | Matrix requires | Task says | Status |
|---|---|---|---|---|
| T1–T15 | protocol / daemon / UI | **none** (no unit/e2e framework in repo) | none | ✅ |

Matrix = "none" for every layer (greenfield, per CLAUDE.md). `Tests: none` is therefore valid, not
deferral. Verification is enforced via each task's `Gate` (typecheck/smoke) + `Verify` block, and the
spec's Independent Tests are the acceptance-level check.

---

## Requirement Coverage

| Requirement | Tasks |
|---|---|
| COORD-01 | T1, T2, T11 |
| COORD-02 | T6, T11 |
| COORD-03 | T3, T4, T6, T12 |
| COORD-04 | T7, T12 |
| COORD-05 | T7 |
| COORD-06 | T13, T15 |
| COORD-07 | T5, T9, T14, T15 |
| COORD-08 | T8, T9, T13, T14 |
| COORD-09 | T10 |
| COORD-10 | (dissolved — marker+fs.watch path is provider-blind; no task needed) |

**Coverage:** 10 requirements, 9 mapped to tasks, COORD-10 dissolved by design (documented). 0 unmapped.
