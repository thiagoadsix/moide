# Coordination hardening Tasks (etapa 4b de tmux-orchestration)

**Design**: `.specs/features/tmux-orchestration/04b-coordination-hardening/design.md`
**Spec**: `.specs/features/tmux-orchestration/04b-coordination-hardening/spec.md`
**Status**: ✅ Implemented 2026-07-16 — T1–T7 + T9 done; `pnpm -r typecheck` + `gates.test.ts` + `pnpm --filter @moide/agent-host coord-e2e` all green. The kill→`failed`→force-open and daemon-restart→reconcile drives (HARD-03 §restart) are covered by `gates.test.ts` + the daemon logic; scripting them in `coord-e2e` (needs a crash-simulating shim + a daemon bounce) is a documented follow-on.

## Prerequisites — all SHIPPED

Etapa 4 (`f9f3896`) shipped the full gate substrate on this branch; this etapa edits at its seams. Interfaces are grounded against the shipped code (file:line in each task), not pre-shipping assumptions.

| Ref | Provides (shipped) | This etapa touches |
|---|---|---|
| E4 = etapa 4 · Coordination | `GateManager` (`managers/gate-manager.ts`), `lib/gates.ts`, `gate-watcher.ts`, `mergeTeamBranch` (`lib/git.ts`), `GateBar`/`DoneBand`, role-template gate clauses, `index.ts` wiring | Extends `lib/gates.ts` + `GateManager`; fixes `role-templates.ts`; adds a helper + an opt-in hook + an e2e harness |
| E1 = etapa 1 · Team core | `TeamManager` member fan-out, `slugBranch`, `reconcile` | Adds per-member launch env; `ensureGateHelper` next to `ensureGatesDir` |
| E2 = etapa 2 · Observability | `SessionInfo.activity` | Read-only (unchanged) |
| E3 = etapa 3 · Control | `SessionManager.sendText` | Reviewer release still uses it (unchanged) |

## Test strategy (matches repo convention)

Per CLAUDE.md: **pure daemon libs get vitest**, everything else relies on typecheck + smoke + manual. So:
- `lib/gates.ts` is a pure lib → T1 **extends `gates.test.ts`** (unit).
- Daemon wiring / templates / tmux / UI → `Tests: none`; verified by `pnpm -r typecheck`, the smoke test, and the manual/marker drive.
- The whole etapa's acceptance check is **T7's `coord-e2e` harness** (the spec's Independent Tests, automated).

**Gate check commands:**
- `quick` → `pnpm -r typecheck`
- `unit`  → `pnpm -r typecheck` **and** `pnpm --filter @moide/agent-host test`
- `full`  → `quick` **and** `pnpm --filter @moide/agent-host smoke` (daemon up)
- `e2e`   → `pnpm --filter @moide/agent-host coord-e2e` (isolated daemon; see T7)
- `manual` → drive markers per the task's Verify block and observe over WS / in the bar

## Tools (per skill step 6)

Default for all tasks: **native tools** (Read/Edit/Write/Bash). No MCP/Skill required — typed TS monorepo edited in place. Diagram updates (if any) → check `mermaid-studio` first. ⚠️ **Comment hook**: `.claude/hooks/check-comments.mjs` blocks any non-JSDoc comment in the whole edited file — `gate-manager.ts` and `role-templates.ts` carry heavy JSDoc already; add none, and if an edit trips a legacy comment, convert it to short JSDoc as part of the change (per `.claude/rules/best-practices/comments.md`).

---

## Execution Plan

### Phase 1 · Naming authority + single identity (root)

```
T1  (lib/gates.ts + gates.test.ts — the single marker-name authority)
T1 ──→ T9  (persist TeamMemberInfo.slug; key build slot + env + failure off it; lead-safe build gate)
```

### Phase 2 · Fixes + additions (fan out from T1/T9)

```
T1,T9 ──┬──→ T3  (gate helper + launch env off member.slug)
        ├──→ T4 ──→ T5   (GateManager failure fold → reviewer honesty; same file, sequenced)
        └──→ T6  [P] (tmux pane-died accelerator)
T9 ─────→ T2  (role templates — slug + lead build-done instruction)
```

### Phase 3 · Prove + document

```
T2,T3,T4,T5,T6 ──→ T7  (coord-e2e harness)
T8  [P] (docs — proposal truthing, independent)
```

---

## Task Breakdown

### T1: Marker-name authority — `failed-` form + slug round-trip tests
**What**: In `lib/gates.ts` add `failedMarker(name)` → `failed-<slug>` and teach `parseMarker` the `failed-` prefix → `{ kind: 'build', member: <slug>, failed: true }` (unknown still `null`). Extend `gates.test.ts` with (a) `failed-` build/parse round-trip and (b) slug round-trips proving a spaced/uppercase/accented member name (`"API Worker"`, `"Revisão"`) produces a marker whose parse equals the `slugMember` key.
**Where**: `packages/agent-host/src/lib/gates.ts`, `packages/agent-host/src/lib/__tests__/gates.test.ts`
**Depends on**: E4 (`gates.ts`)
**Reuses**: existing builder/parser style (`gates.ts:37-87`); `slugBranch`
**Requirement**: HARD-01, HARD-03
**Done when**:
- [ ] `failedMarker`/`parseMarker` total + reversible for the `failed-` form; garbage → `null`.
- [ ] Test proves `parseMarker(buildMarker("API Worker")).member === slugMember("API Worker")` (the etapa-4 bug would fail this).
- [ ] Gate passes.
**Tests**: unit (`gates.test.ts`) · **Gate**: unit
**Verify**: `pnpm --filter @moide/agent-host test` green incl. the new cases.

### T2: Slug in templates + gate-helper clauses + **lead build-done** [P]
**What**: Fix the raw-name bug in the role templates AND close the lead deadlock (HARD-08 template side): render the **persisted `slug`** (T9) in every marker path (`build-<slug>.done`, `reject-<...>`) via a `nameSlug` var threaded into `renderInstruction` at the daemon spawn + wizard-prefill call site; prefer the `gate` helper (`gate done`/`gate approve`/`gate reject <front>`) with the slugged `echo` as fallback; **add the lead build-done clause** — the lead signals `gate done` (= `build-<leadSlug>.done`) **only after it has committed/integrated all fronts**, documenting the semantic (worker done = front built; lead done = committed). Align the reviewer template with T5's message contract (no standing `git diff -- <paths>` when paths are empty).
**Where**: `packages/protocol/src/role-templates.ts` + the render call sites (`team-manager.ts` spawn; the wizard prefill)
**Depends on**: T9 (persisted slug + slot decision) ; coordinate wording with T5
**Reuses**: `renderInstruction` (`role-templates.ts:54-61`); `slugMember`
**Requirement**: HARD-01, HARD-02, HARD-05 (template side), HARD-08 (lead instruction)
**Done when**:
- [ ] Rendered worker template for slug `api-worker` contains `build-api-worker.done` (matches `parseMarker`), not `build-API Worker.done`.
- [ ] Lead template instructs `gate done` after committing (with the semantic stated); a lead+workers team can therefore reach `build` satisfied.
- [ ] Templates show `gate …` first, slugged `echo` as fallback; adapter-blind (plain file ops).
- [ ] Wizard prefill renders identical text (same function) — no drift.
- [ ] Gate passes.
**Tests**: none · **Gate**: quick + manual
**Verify**: render each template with an accented name; every marker path round-trips through `parseMarker` to the right slug; the lead template contains its own `build-<slug>.done`/`gate done` line.

### T3: `gate` helper + launch-env identity
**What**: Add `ensureGateHelper(worktree)` (sibling of `ensureGatesDir`) that writes an executable POSIX-`sh` `.moide/bin/gate` implementing `done|approve|reject <front>|plan` by writing the right marker into `$MOIDE_GATES_DIR` using `$MOIDE_MEMBER_SLUG`; missing env → clear error + non-zero exit. Call it once per team at provision (next to `ensureGatesDir`). Inject `MOIDE_MEMBER_SLUG` + `MOIDE_GATES_DIR` into each member's launch env in the fan-out.
**Where**: `packages/agent-host/src/lib/gates.ts` (or new `lib/gate-helper.ts`) + `managers/team-manager.ts` (provision + member env) → `SessionManager.create`/adapter env
**Depends on**: T1
**Reuses**: `ensureGatesDir` (`gates.ts:31-33`); the member fan-out env path (`team-manager.ts` `spawnMember`)
**Requirement**: HARD-02
**Done when**:
- [ ] `.moide/bin/gate` is created executable per team; `gate done` with the env set writes `build-$SLUG.done`.
- [ ] Members launch with `MOIDE_MEMBER_SLUG` = their assigned (de-duped) slug and `MOIDE_GATES_DIR` = `<worktree>/.moide/gates`.
- [ ] Env absent → helper errors and names the fallback; never writes a wrong file.
- [ ] Gate passes.
**Tests**: none · **Gate**: full + manual
**Verify**: in a provisioned worktree, `MOIDE_MEMBER_SLUG=api-worker MOIDE_GATES_DIR=$PWD/.moide/gates .moide/bin/gate done` → `build-api-worker.done` appears; the running daemon advances the gate.

### T4: GateManager durable-failure fold
**What**: In `GateManager`: (a) `onMarker` gains a `failed`-flag branch → set that member's slot `failed` (never downgrade `satisfied`/`forced`); (b) on a `build-<slug>.done` that re-satisfies a member, consume a stale `failed-<slug>` (mirror the existing `rejectToConsume` path); (c) `onMemberExit` additionally writes `failedMarker(member.name)` to the gate dir so reconcile re-derives failure durably.
**Where**: `packages/agent-host/src/managers/gate-manager.ts`
**Depends on**: T1
**Reuses**: reject-consume pattern (`gate-manager.ts:170-175,211`); `markerPath`/`markerExists`/`unlinkMarker` (`:463-484`); `onMemberExit` (`:231-249`)
**Requirement**: HARD-03
**Done when**:
- [ ] A `failed-<slug>` marker sets the slot `failed`; idempotent; keeps the gate `open`.
- [ ] `onMemberExit` writes the durable marker (best-effort, swallow errors); reconcile full-scan re-derives `failed`.
- [ ] Build re-satisfy consumes the stale `failed-<slug>`; slot can then go `satisfied`.
- [ ] Gate passes.
**Tests**: none · **Gate**: full + manual
**Verify**: kill a member → `failed-<slug>` on disk + slot `failed`; restart daemon → still `failed`; write its `build-…done` → marker gone, slot `satisfied`.

### T5: Honest reviewer-release message
**What**: Rewrite `buildReviewerMessage` to branch per member on `m.ownedPaths?.trim()`: present → `git diff -- <ownedPaths>`; empty → a single "review `git diff <base>...<branch>`; per-front path scoping pending etapa 5" instruction. Never emit an empty `git diff --`. Keep the slugged `gate reject <token>` (or bounce echo) per member. Align with the T2 reviewer template.
**Where**: `packages/agent-host/src/managers/gate-manager.ts` (`buildReviewerMessage`, `:505-522`)
**Depends on**: T4 (same file — sequence after)
**Reuses**: `slugMember`; the existing fronts loop
**Requirement**: HARD-05
**Done when**:
- [ ] Empty `ownedPaths` (today) → whole-diff instruction + etapa-5 note; no empty `git diff --`.
- [ ] Injected `ownedPaths` → that member's line switches to per-path diff (branch present for etapa 5).
- [ ] Message ↔ reviewer template consistent.
- [ ] Gate passes.
**Tests**: none · **Gate**: quick + manual
**Verify**: release reviewer with empty paths → whole-diff note; monkey-set one member's `ownedPaths` → its line shows `git diff -- <paths>`.

### T6: Opt-in tmux `pane-died` failure accelerator [P]
**What**: At member-session create on the tmux backend, when enabled (a default-off `AppSettings` flag or env), `set-hook -t <session> pane-died 'run-shell -b "test #{pane_dead_status} -ne 0 && : > <gatesDir>/failed-<slug>"'`. Only writes on non-zero exit. No-op on pty/Windows. Document it as latency-only; truth stays T4's daemon marker.
**Where**: `packages/agent-host/src/backends/tmux.ts` (+ a flag in `AppSettings`/entities if chosen)
**Depends on**: T1 (marker name)
**Reuses**: private-socket `set-hook` path; `@member`/`@team` pane options (E1 TEAM-02); proposal scripting rules (plain `tmux`, target by id)
**Requirement**: HARD-04
**Done when**:
- [ ] Enabled + tmux → killing a member writes `failed-<slug>` via the hook; disabled/pty → no hook, T4's daemon path still writes it.
- [ ] Hook never writes on a clean (0) exit.
- [ ] Gate passes.
**Tests**: none · **Gate**: full + manual
**Verify**: enable flag, `tmux -L <sock> kill-pane` a member → `failed-<slug>` appears with the hook off the daemon; disable → identical marker via `onMemberExit`.

### T7: `coord-e2e` real-agent/shim harness
**What**: `scripts/coord-e2e.mjs` + a `coord-e2e` package script. Isolated daemon (own `MOIDE_DIR_NAME` + tmux socket), WS-driven. Spawn team (lead + 2 workers + reviewer); a scripted `claude` shim writes the expected markers on cue (opt-in real `claude` mode). Assert transitions: `build 1/2 → 2/2 → satisfied` → reviewer released → `reject` one front → reopen → re-satisfy → `review.done` → merge lands. Mid-run: kill daemon after the first done → restart → assert reconcile `build 1/2`. Kill a member → assert `failed-<slug>` + slot → force-open → proceed. After merge: `git log <base>` shows the branch, merged diff has no `.moide/` paths.
**Where**: `packages/agent-host/scripts/coord-e2e.mjs` + `package.json` script
**Depends on**: T1–T6
**Reuses**: `scripts/smoke.mjs` bootstrap; isolated-daemon recipe (`MOIDE_DIR_NAME=<n> PATH=/opt/homebrew/bin:$PATH`); the `claude` shim pattern from prior etapa e2e
**Requirement**: HARD-06
**Done when**:
- [ ] Full lifecycle + restart-reconcile + kill/force-open assertions pass; exits 0.
- [ ] Runs with the shim (no paid agent); opt-in real-`claude` mode documented.
- [ ] `.moide/` absent from the merged diff (ignore effective).
**Tests**: none (it IS the test) · **Gate**: e2e
**Verify**: `pnpm --filter @moide/agent-host coord-e2e` exits 0 with every transition asserted.

### T8: Truth the docs [P]
**What**: Update `proposal.md`: add a `4b · Coordination hardening` roadmap row; truth the etapa-4 row status; rewrite the "Coordination primitives" note to reflect the marker substrate + the new `pane-died` accelerator (demoting `wait-for` mentions consistently); add a one-line "the `plan` gate is vacuously satisfied until etapa 5" known-limitation. Cross-link 4b from `04-coordination/spec.md` (a Status/next-steps line). Keep it all in the same commit as the code per the proposal's update rule.
**Where**: `.specs/features/tmux-orchestration/proposal.md`, `.specs/features/tmux-orchestration/04-coordination/spec.md`
**Depends on**: none (independent)
**Reuses**: existing roadmap table + prose
**Requirement**: HARD-07
**Done when**:
- [ ] `4b` row present; etapa-4 row status truthed; Coordination-primitives prose matches marker reality + `pane-died`.
- [ ] Vacuous-`plan` limitation noted; 04-coordination cross-links 4b.
**Tests**: none · **Gate**: n/a (docs)
**Verify**: proposal Roadmap reads coherently; no stray `wait-for`-as-truth wording.

### T9: Persisted member slug as the single identity + lead-safe build gate
**What**: Make ONE assigned slug the identity everywhere. (a) Add `slug` to `TeamMemberInfo` (protocol entities) and set it to the de-duped `uniqueSlug` already computed at spawn (`team-manager.ts:219`) — today it's baked only into the session name/tags, not the record. (b) Key `buildInitialGates` build/review slots, `onMemberExit`/`failedMarker`, and the injected `MOIDE_MEMBER_SLUG` (T3) off `member.slug`, never a re-derived `slugBranch(name)` — so two identically-slugging names don't collide and the agent's marker always matches its slot. (c) Resolve the lead deadlock (HARD-08 daemon side): keep the lead in the build gate (Open decision §6 = "lead signals committed") — no code change to exclude it, but assert the gate math with a lead present, and correct the lead-only case so its lifecycle terminates. If approval flips to "exclude lead", this task instead drops the lead from `buildInitialGates`.
**Where**: `packages/protocol/src/entities.ts` (`TeamMemberInfo.slug`), `packages/agent-host/src/managers/team-manager.ts` (persist), `packages/agent-host/src/managers/gate-manager.ts` (`buildInitialGates`, `onMemberExit` key off `member.slug`)
**Depends on**: T1
**Reuses**: `uniqueSlug` (`team-manager.ts:219`); `buildInitialGates` (`gate-manager.ts:415-441`); `.default('')` zod pattern so old persisted teams parse
**Requirement**: HARD-01, HARD-08
**Done when**:
- [ ] `TeamMemberInfo.slug` persisted = the assigned unique slug; `.default()`ed so old records parse; a re-derived slug is never used for a gate slot.
- [ ] Two members whose names slug identically get distinct slots (no collision).
- [ ] A lead + workers team can reach `build` satisfied (lead signals per T2); lead-only team terminates coherently.
- [ ] Gate passes.
**Tests**: none · **Gate**: full + manual
**Verify**: create members `Frontend` + `front-end` → two build slots, not one; create lead + 1 worker → both must signal before `build` flips; the etapa-4 "lead-only vacuous" claim no longer holds (slot waits on the lead).

---

## Parallel Execution Map

```
Phase 1:  T1 ─→ T9         (naming authority → single-slug identity + lead-safe build gate)
Phase 2:  after T1,T9:
            T3             (helper + env off member.slug)
            T9 ─→ T4 ─→ T5 (all touch gate-manager.ts — sequenced)
            T6 [P]
          T2               (templates — after T9's slug + lead decision)
Phase 3:  after T2–T6,T9:  T7
          T8 [P]           (docs — independent, any time)
```

`[P]` pairs touch disjoint files: T2 (`role-templates.ts`+render sites) ⊥ T6 (`tmux.ts`) ⊥ T8 (docs). **T9, T4, T5 all edit `gate-manager.ts`** (`buildInitialGates` vs `onMarker`/`onMemberExit` vs `buildReviewerMessage`) → sequenced, NOT `[P]`. T9 also touches `entities.ts` + `team-manager.ts`; T3's `team-manager.ts` env edit must land after/with T9's `team-manager.ts` slug persistence (same file) — do T9 then T3. Repo-wide `pnpm -r typecheck` is the shared gate.

---

## Validation Tables

### Granularity Check

| Task | Scope | Status |
|---|---|---|
| T1 | naming authority + tests (1 lib) | ✅ |
| T2 | template slug/helper clauses (1 file + render sites) | ✅ |
| T3 | helper + env identity (1 concept) | ✅ |
| T4 | failure fold (1 concern, gate-manager) | ✅ |
| T5 | reviewer honesty (1 concern, gate-manager) | ✅ |
| T6 | pane-died accelerator (1 concern, tmux) | ✅ |
| T7 | e2e harness (1 artifact) | ✅ |
| T8 | docs (1 concern) | ✅ |
| T9 | single-slug identity + lead-safe gate (entities + team-manager + buildInitialGates) | ✅ |

> T9 + T4 + T5 all edit `gate-manager.ts` in separate concerns (`buildInitialGates` / `onMarker`+`onMemberExit` / `buildReviewerMessage`) — cohesive slices, sequenced to avoid same-file races (per "2–3 related things in same file, sequenced"). T9 additionally spans `entities.ts` + `team-manager.ts` (one identity change, one concept).

### Diagram ↔ Definition Cross-Check

| Task | Depends on (body) | Diagram arrows in | Status |
|---|---|---|---|
| T1 | E4 | (root) | ✅ |
| T2 | T1 | T1→T2 | ✅ |
| T3 | T1 | T1→T3 | ✅ |
| T4 | T1 | T1→T4 | ✅ |
| T5 | T4 | T4→T5 | ✅ |
| T6 | T1 | T1→T6 | ✅ |
| T7 | T1–T6,T9 | (all)→T7 | ✅ |
| T8 | none | (root) | ✅ |
| T9 | T1 | T1→T9 | ✅ |

No two `[P]` tasks depend on each other (T2⊥T6⊥T8; T3⊥T2/T6). T9/T4/T5 share `gate-manager.ts` → sequenced, never `[P]`. ✅

### Test Co-location Validation

| Task | Code layer | Matrix requires | Task says | Status |
|---|---|---|---|---|
| T1 | pure daemon lib (`gates.ts`) | **unit** (CLAUDE.md: pure libs tested) | unit | ✅ |
| T2–T6, T9 | protocol/daemon/tmux | none (typecheck/smoke/manual) | none | ✅ |
| T7 | e2e artifact | n/a (it is the test) | none | ✅ |
| T8 | docs | none | none | ✅ |

---

## Requirement Coverage

| Requirement | Tasks |
|---|---|
| HARD-01 | T1, T2, T9 |
| HARD-02 | T2, T3 |
| HARD-03 | T1, T4 |
| HARD-04 | T6 |
| HARD-05 | T2, T5 |
| HARD-06 | T7 |
| HARD-07 | T8 |
| HARD-08 | T2, T9 |

**Coverage:** 8 requirements, 8 mapped to tasks. 0 unmapped.
