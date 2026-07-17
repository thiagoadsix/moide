# Auto-composition Tasks (etapa 5 de tmux-orchestration)

**Design**: `./design.md` · **Spec**: `./spec.md`
**Status**: ✅ Implemented 2026-07-16 — T1–T11 done; `pnpm -r typecheck` (4 pkgs) + 52 unit tests + `compose-e2e` + `coord-e2e` all green. Built in parallel subagent waves (per-task commits `bcb2ed5`…`e68f34f`). The SECONDARY e2e assertion (capturing the reviewer-release message to assert the scoped `git diff -- <paths>`) is deferred: the `compose-e2e` member-`ownedPaths` assertion already proves the producer→record thread, and `buildReviewerMessage` consuming it is 4b-unit-tested (`gates.test.ts`) — capturing reviewer-pane text would need new harness machinery.

## Prerequisites — what's SHIPPED (edit at its seams)

Interfaces grounded against shipped code (file:line per task), not pre-shipping assumptions.

| Ref | Provides (shipped) | This etapa touches |
|---|---|---|
| E5-planner | `suggestTeam`/`runStreaming`/`parseSuggestion`/`buildPrompt` (`team-suggest.ts`), `team.suggest`/`team.suggestion`/`team.suggest.progress`, wizard apply | Adds the deterministic tier + router; extends the plan shape additively; keeps the 10 `parseSuggestion` tests green |
| E1 = Team core | `TeamManager.create` fan-out (`team-manager.ts:106-308`), `renderInstruction` call (`:224-234`), member records (`:260-285`), tags map (`:246`) | Threads `ownedPaths` into the render call + both records; optional `@owns` tag |
| E4/4b = Coordination | `buildReviewerMessage` reads `m.ownedPaths?.trim()` → per-front `git diff -- <paths>` (HARD-05); `{{ownedPaths}}` template var; `TeamMemberInfo.ownedPaths` | **Consumer only — UNCHANGED.** Starts receiving non-empty paths |

## Test strategy (matches CLAUDE.md)

- Pure daemon libs get vitest: **T1** new `compose-tasks.ts` → `compose-tasks.test.ts`; **T2** extends `team-suggest.test.ts` (keep the 10 green + prove `ownedPaths` passthrough).
- Daemon wiring / protocol / UI → `Tests: none`; verified by `pnpm -r typecheck` + smoke + manual.
- Etapa acceptance = **T9**'s e2e (tasks.md → team → scoped reviewer diff — proves COMP-02's payoff).

**Gate commands:** `quick`=`pnpm -r typecheck` · `unit`=`quick` + `pnpm --filter @moide/agent-host test` · `full`=`quick` + `pnpm --filter @moide/agent-host smoke` (daemon up) · `e2e`=`pnpm --filter @moide/agent-host coord-e2e` · `manual`=drive per the Verify block.

## Tools

Native (Read/Edit/Write/Bash) — typed TS monorepo edited in place. ⚠️ **Comment hook** (`.claude/hooks/check-comments.mjs`) blocks any non-JSDoc comment in the whole edited `.ts`/`.tsx` file: add none; convert any legacy comment you touch to short JSDoc (`.claude/rules/best-practices/comments.md`). `.mjs` (coord-e2e) is out of scope.

---

## Execution Plan

### Phase 1 · Producers (new tier + additive shape + setting)

```
T1  [P] (lib/compose-tasks.ts + test — deterministic parser, pure)
T2  [P] (team-suggest.ts — TeamPlan shape + ownedPaths in prompt/parse + maxWorkers param)
T4  [P] (entities AppSettings.teamComposition + server read)
```

### Phase 2 · Router + wire

```
T1,T2 ──→ T3  (suggestTeam router: deterministic-first, fallback)
T2 ─────→ T5  (protocol: team.suggestion + team.create ownedPaths/source)
```

### Phase 3 · Consumers (the thread)

```
T5 ──┬──→ T6  (team-manager: thread ownedPaths → record + renderInstruction)
     └──→ T7  (TeamWizard: MemberDraft.ownedPaths, apply, instructionFor, provenance UI)
T4 ─────→ T8  [P] (SettingsPanel + translations: maxWorkers field)
```

### Phase 4 · Prove + document

```
T1,T6,T7 ──→ T9  (coord-e2e: tasks.md → team → scoped reviewer diff)
T6 ────────→ T10 [P] (optional @owns user-option)
T11 [P] (docs — proposal truthing, independent)
```

---

## Task Breakdown

### T1: Deterministic parser `lib/compose-tasks.ts` (+ unit tests) [P]
**What**: New pure lib `composeFromTasks(text: string, maxWorkers: number): TeamPlan | null` (design §2): parse tlc tasks (`### T<n>:` headings, `[P]`, `**Where**:` backtick paths, `**Depends on**: T\d+`), `ownerKey(path)` coarse grouping, connected-ownership components = fronts, lead-root extraction, cap-merge, confidence gate → `null`. No fs/spawn (caller passes text). Produces `{ workers:[{name,front,ownedPaths,rationale,taskRefs}], lead, reviewer, source:'deterministic' }`.
**Where**: `packages/agent-host/src/lib/compose-tasks.ts` (new), `packages/agent-host/src/lib/__tests__/compose-tasks.test.ts` (new)
**Depends on**: none (pure)
**Reuses**: `slugBranch` (`@moide/protocol`); `TeamPlan` type (define here or import from T2 — coordinate: put `TeamPlan` in `team-suggest.ts`, import it, so T2 owns the type)
**Requirement**: COMP-01, COMP-07 (unit)
**Done when**:
- [ ] A clean 2–3-front `tasks.md` → the expected fronts with union `ownedPaths` + `taskRefs` + a rationale each; zero spawn.
- [ ] A task shared across ≥2 components → lead-owned, dropped from worker fronts (COMP-01 AC3).
- [ ] `< 2` parseable-`Where` tasks OR one indivisible blob → `null` (COMP-01 AC4).
- [ ] `fronts > maxWorkers` → smallest merged until `=== maxWorkers`; merge noted in rationale.
- [ ] Accented/spaced owner labels slug correctly (`slugBranch`).
- [ ] Gate passes.
**Tests**: unit (`compose-tasks.test.ts`, fixtures per COMP-07 AC1) · **Gate**: unit
**Verify**: `pnpm --filter @moide/agent-host test` green incl. new cases; feed this repo's own `04b/tasks.md` → sane fronts or a deliberate `null`.

### T2: Additive `TeamPlan` shape + planner emits `ownedPaths` + `maxWorkers` param [P]
**What**: In `team-suggest.ts`: (a) add `TeamPlan` (rename `TeamSuggestion`, keep an alias if imported) with per-worker optional `ownedPaths`/`rationale`/`taskRefs` + `source`; upgrade `WorkerSchema` with those optionals via `.catch(undefined)` (design §3.1); (b) `buildPrompt` requests `ownedPaths` per worker + bounds `1..maxWorkers` (was `1-6`); (c) `parseSuggestion` salvage `.slice(0, maxWorkers)` (was `6`) and passes the new fields through, tagging `source:'planner'`; (d) thread a `maxWorkers` opt through `SuggestTeamOpts`.
**Where**: `packages/agent-host/src/managers/team-suggest.ts`, `packages/agent-host/src/managers/team-suggest.test.ts`
**Depends on**: none (own file)
**Reuses**: `WorkerSchema` (`:24`), `SuggestionShapeSchema` (`:28`), `buildPrompt` (`:84-102`), `parseSuggestion` (`:173-191`)
**Requirement**: COMP-03, COMP-04 (planner side)
**Done when**:
- [ ] The 10 shipped `parseSuggestion` tests stay green (additive).
- [ ] New test: a worker JSON carrying `ownedPaths` round-trips it out; a missing/mistyped `ownedPaths` → worker still parses, field absent (tolerant).
- [ ] `maxWorkers` (not `6`) bounds the prompt and the salvage cap.
- [ ] `source:'planner'` set on planner results.
- [ ] Gate passes.
**Tests**: unit (extends `team-suggest.test.ts`) · **Gate**: unit
**Verify**: `pnpm --filter @moide/agent-host test`; render `buildPrompt(ctx, locale, 3)` → prompt says workers `1..3` and requests `ownedPaths`.

### T3: Router — deterministic-first in `suggestTeam` [depends T1, T2]
**What**: Make `suggestTeam` a router (design §6): if `context.length === 1` and `looksLikeTasksFile(item)`, read the file (guarded), call `composeFromTasks(text, maxWorkers)`; non-null → `onProgress('deterministic', item)` + return it (no spawn). Else / any read-or-parse error / `null` → the existing planner path. Never throw the whole suggest on a deterministic miss.
**Where**: `packages/agent-host/src/managers/team-suggest.ts` (`suggestTeam` `:296-317`)
**Depends on**: T1 (parser), T2 (shape + `maxWorkers` opt)
**Reuses**: `renderContext`/`isLink` for the file-read + resolve style; adapter-registry binary resolution (unchanged for the planner branch)
**Requirement**: COMP-05
**Done when**:
- [ ] A single `tasks.md` that parses → deterministic plan, **no `spawn`** (assert via a no-binary run still returning a plan).
- [ ] Prose / link / multiple items / unparseable → planner path (or its typed `suggest_unavailable` when no CLI).
- [ ] `onProgress` emits a `'deterministic'` step naming the file on the fast path.
- [ ] Gate passes.
**Tests**: none (router = integration; T9 covers it) · **Gate**: quick + manual
**Verify**: point `suggestTeam` at a fixture `tasks.md` with no agent CLI on PATH → still returns a plan (proves no spawn); point at a `.txt` prose file → planner attempted.

### T4: `maxWorkers` setting — schema + daemon read [P]
**What**: Add `AppSettings.teamComposition = { maxWorkers: number }` `.default({ maxWorkers: 5 })` (design §5); read it in `server.ts`'s `team.suggest` handler and pass `maxWorkers: clamp(settings.teamComposition.maxWorkers)` into `suggestTeam`. Clamp `1..8`.
**Where**: `packages/protocol/src/entities.ts` (`AppSettingsSchema` `:375-417`), `packages/agent-host/src/server.ts` (`team.suggest` handler `:371-384`)
**Depends on**: none (schema); consumed by T2's cap logic via the opt
**Reuses**: the `.default(...)` additive pattern already pervasive in `AppSettingsSchema`; `settingsManager.get()`
**Requirement**: COMP-04
**Done when**:
- [ ] Old `settings.json` (no `teamComposition`) still parses → `maxWorkers: 5`.
- [ ] Handler passes the clamped value to `suggestTeam`.
- [ ] Gate passes.
**Tests**: none · **Gate**: quick
**Verify**: parse a settings object lacking the key → default present; log the value reaching `suggestTeam`.

### T5: Protocol wire — `team.suggestion` + `team.create` provenance [depends T2]
**What**: (a) `team.suggestion` (`messages/server.ts:177-183`) gains per-worker `ownedPaths?`/`rationale?`/`taskRefs?` + top-level `source: z.enum(['deterministic','planner']).default('planner')`; document the `'deterministic'` progress `kind`. (b) `team.create` members (`messages/client.ts:173-184`) gains `ownedPaths: z.string().optional()`. (c) `server.ts` handler forwards `suggestion.workers` (already spread) + `source`, and passes members' `ownedPaths` into `teamManager.create`.
**Where**: `packages/protocol/src/messages/server.ts`, `packages/protocol/src/messages/client.ts`, `packages/agent-host/src/server.ts`
**Depends on**: T2 (field names align with `TeamPlan`)
**Reuses**: existing message shapes; `parseClientMessage`/`parseServerMessage` (no change — zod handles new optionals)
**Requirement**: COMP-02 (wire), COMP-03 (wire)
**Done when**:
- [ ] `team.suggestion` carries the fields; older clients unaffected (all optional / defaulted).
- [ ] `team.create` accepts `members[].ownedPaths`.
- [ ] Handler forwards `source` + threads `ownedPaths` into `create`.
- [ ] Gate passes.
**Tests**: none · **Gate**: quick
**Verify**: `pnpm -r typecheck`; a `team.create` frame with `ownedPaths` parses; one without still parses.

### T6: Daemon thread — `ownedPaths` → record + `renderInstruction` [depends T5]
**What**: In `TeamManager.create`: (a) opts `members[]` gains `ownedPaths?: string` (`:116`); (b) the `renderInstruction` call (`:224-234`) passes `ownedPaths: member.ownedPaths ?? ''` (replaces the `ownedPaths: ''` literal at `:233`); (c) BOTH `TeamMemberInfo` record literals (`:260-269` success, `:276-285` failed) set `ownedPaths: member.ownedPaths`. No change to `gate-manager.ts` — `buildReviewerMessage` already consumes it.
**Where**: `packages/agent-host/src/managers/team-manager.ts`
**Depends on**: T5 (client message field)
**Reuses**: the render call + record literals; `TeamMemberInfo.ownedPaths` (entities `:174`, shipped 4b)
**Requirement**: COMP-02 (daemon)
**Done when**:
- [ ] A member created with `ownedPaths` persists it on `TeamMemberInfo` and renders `{{ownedPaths}}` into its instruction.
- [ ] Absent `ownedPaths` → empty (4b whole-diff fallback intact).
- [ ] `buildReviewerMessage` unchanged; a team with per-member paths yields scoped `git diff -- <paths>`.
- [ ] Gate passes.
**Tests**: none · **Gate**: full + manual
**Verify**: create a team with one member's `ownedPaths` set → `teams.json` shows it; drive the build gate + release reviewer → that member's line is `git diff -- <paths>` (T9 automates this).

### T7: UI thread — wizard `ownedPaths` + provenance surfacing [depends T5]
**What**: In `TeamWizard.tsx`: (a) `MemberDraft` gains `ownedPaths: string` (init `''`, `:106-107`); (b) apply-suggestion (`:321-340`) sets `ownedPaths: w.ownedPaths ?? ''` per mapped worker and stashes `rationale`/`taskRefs`/`source` for display; (c) `instructionFor` (`:456-465`) passes `ownedPaths: m.ownedPaths` (replaces `''` at `:464`); (d) the create payload includes `ownedPaths: m.ownedPaths.trim() || undefined`; (e) worker rows show an editable `ownedPaths` field + read-only `rationale`/`taskRefs` caption + a `source` badge (COMP-06).
**Where**: `apps/desktop/src/components/teams/TeamWizard.tsx` (+ `i18n/translations.ts` for the new labels)
**Depends on**: T5 (wire fields on `SuggestTeamResult`/create)
**Reuses**: `MemberDraft` type, `suggest` apply (`:308-345`), `instructionFor`, the member-row editor
**Requirement**: COMP-02 (UI), COMP-06
**Done when**:
- [ ] Applying a suggestion fills each worker's `ownedPaths` (editable) + shows rationale/taskRefs/source when present.
- [ ] `instructionFor` preview reflects the real `ownedPaths`.
- [ ] Create sends `ownedPaths` per member.
- [ ] No provenance (manual team) → fields empty, nothing extra shown.
- [ ] Gate passes.
**Tests**: none · **Gate**: quick + manual
**Verify**: `pnpm -r typecheck`; in `dev:ui`, run a suggest on a `tasks.md` → worker rows show owned paths + "from tasks.md" badge; edit a path → the plan-preview instruction updates.

### T8: Settings UI — `maxWorkers` field [P] [depends T4]
**What**: Add a "Times" (teams) section control for `teamComposition.maxWorkers` (number input, 1–8) in `SettingsPanel.tsx` + pt-BR/en copy in `translations.ts`. Additive; the default 5 works without it.
**Where**: `apps/desktop/src/components/SettingsPanel.tsx`, `apps/desktop/src/i18n/translations.ts`
**Depends on**: T4 (schema)
**Reuses**: existing Settings field rendering + i18n key convention
**Requirement**: COMP-04 (UI)
**Done when**:
- [ ] The field reads/writes `teamComposition.maxWorkers`; clamped 1–8; persists via `settings.update`.
- [ ] Labeled in pt-BR + en.
- [ ] Gate passes.
**Tests**: none · **Gate**: quick + manual
**Verify**: change the value in Settings → `settings.json` updates → a subsequent suggest honors the new cap.

### T9: e2e — `tasks.md` → team → scoped reviewer diff [depends T1, T6, T7]
**What**: Extend `scripts/coord-e2e.mjs` (or a sibling `compose-e2e.mjs`): write a fixture `tasks.md` with 2 disjoint fronts; drive `team.suggest` (deterministic path, no agent CLI needed) → assert the returned workers carry the expected `ownedPaths`/`taskRefs`; `team.create` from it → assert each `TeamMemberInfo.ownedPaths`; drive the build gate to satisfied; release the reviewer → assert the release message contains `git diff -- <paths>` scoped per front (the 4b consumer, now fed). Proves COMP-02 AC3.
**Where**: `packages/agent-host/scripts/coord-e2e.mjs` (+ maybe `package.json` if a new script)
**Depends on**: T1 (deterministic plan), T6 (daemon thread), T7 not strictly required for the WS-level e2e (UI-free) — assert at the protocol layer
**Reuses**: the isolated-daemon recipe + `claude` shim from the shipped `coord-e2e`; the gate-drive helpers
**Requirement**: COMP-07 AC2
**Done when**:
- [ ] Deterministic suggest over the fixture returns fronts with the expected `ownedPaths` (no spawn).
- [ ] Created members carry those `ownedPaths`; reviewer release shows per-front `git diff -- <paths>`.
- [ ] Exits 0 with every assertion.
**Tests**: none (it IS the test) · **Gate**: e2e
**Verify**: `pnpm --filter @moide/agent-host coord-e2e` exits 0 incl. the new compose assertions.

### T10: (Optional) `@owns` tmux user-option [P] [depends T6]
**What**: In `TeamManager.create`'s tags map (`:246`), add `owns: (member.ownedPaths ?? '').trim()` (skip when empty) so the tmux driver records it as an `@owns` session user-option (design §7). Visibility only; `TeamInfo` stays truth. No-op on pty/Windows.
**Where**: `packages/agent-host/src/managers/team-manager.ts` (tags map)
**Depends on**: T6 (member.ownedPaths available; same file — sequence after T6)
**Reuses**: the existing `tags: { team, role, member }` → driver user-option write
**Requirement**: COMP-08 (optional)
**Done when**:
- [ ] tmux member session exposes `@owns` = its paths (`show-options -v @owns`); empty paths → no option.
- [ ] pty/Windows unaffected; truth still `teams.json`.
- [ ] Gate passes.
**Tests**: none · **Gate**: full + manual
**Verify**: create a team on tmux with owned paths → `tmux -L <sock> show-options -v @owns` on the member session prints the paths.

### T11: Truth the docs [P]
**What**: Update `proposal.md`: flip the etapa-5 Roadmap row to reflect this spec (link `05-auto-composition/`; status → whatever's true at execution end); rewrite the "Auto-composition from context" note to state the deterministic tier + the `ownedPaths` keystone (the 4b per-front reviewer this finally feeds) + the `maxWorkers` setting; add the `@owns` line to the capability-map/`@user-options` note. Cross-link from `04b`'s "vacuous plan / etapa-5" mentions.
**Where**: `.specs/features/tmux-orchestration/proposal.md` (+ optional cross-link in `04b-coordination-hardening/spec.md`)
**Depends on**: none (independent; do last so status is accurate)
**Reuses**: the Roadmap table + prose
**Requirement**: (docs)
**Done when**:
- [ ] Etapa-5 row truthed + folder-linked; Auto-composition prose matches the two-tier reality + keystone.
- [ ] `@owns`/`maxWorkers` mentioned; 4b↔5 cross-links coherent.
**Tests**: none · **Gate**: n/a (docs)
**Verify**: proposal Roadmap + §Auto-composition read coherently; no stale "not started" for shipped pieces.

---

## Parallel Execution Map

```
Phase 1:  T1 [P]  T2 [P]  T4 [P]        (compose-tasks.ts ⊥ team-suggest.ts ⊥ entities+server)
Phase 2:  T1,T2 ─→ T3                    (router — team-suggest.ts, after T2 same file)
          T2 ────→ T5                    (protocol messages ⊥ T3's file)
Phase 3:  T5 ─→ T6                       (team-manager.ts)
          T5 ─→ T7                       (TeamWizard.tsx)      T6 ⊥ T7 → [P]
          T4 ─→ T8 [P]                   (SettingsPanel ⊥ T6/T7)
Phase 4:  T1,T6 ─→ T9                    (coord-e2e)
          T6 ────→ T10 [P]               (same file as T6 → after T6, ⊥ T9/T11)
          T11 [P]                        (docs — independent)
```

`[P]` pairs touch disjoint files: **Phase 1** T1 (`compose-tasks.ts`) ⊥ T2 (`team-suggest.ts`) ⊥ T4 (`entities.ts`+`server.ts`). **T3 and T2 share `team-suggest.ts`** → T3 after T2, not `[P]`. **T6 (`team-manager.ts`) ⊥ T7 (`TeamWizard.tsx`)** → `[P]`; **T10 shares `team-manager.ts` with T6** → after T6, not `[P]`. T8 (`SettingsPanel`+`translations`) ⊥ Phase-3 daemon files. T11 (docs) independent. `pnpm -r typecheck` is the shared gate.

---

## Validation Tables

### Granularity Check

| Task | Scope | Status |
|---|---|---|
| T1 | deterministic parser + tests (1 new lib) | ✅ |
| T2 | plan shape + planner ownedPaths/cap (1 file) | ✅ |
| T3 | router (1 fn, same file) | ✅ |
| T4 | setting schema + read (1 concept) | ✅ |
| T5 | wire fields (2 messages + handler) | ✅ |
| T6 | daemon thread (1 concern, team-manager) | ✅ |
| T7 | UI thread + provenance (1 concern, wizard) | ✅ |
| T8 | settings field (1 control) | ✅ |
| T9 | compose e2e (1 artifact) | ✅ |
| T10 | optional @owns (1 line) | ✅ |
| T11 | docs (1 concern) | ✅ |

### Diagram ↔ Definition Cross-Check

| Task | Depends on (body) | Diagram arrows in | Status |
|---|---|---|---|
| T1 | none | (root) | ✅ |
| T2 | none | (root) | ✅ |
| T3 | T1, T2 | T1,T2→T3 | ✅ |
| T4 | none | (root) | ✅ |
| T5 | T2 | T2→T5 | ✅ |
| T6 | T5 | T5→T6 | ✅ |
| T7 | T5 | T5→T7 | ✅ |
| T8 | T4 | T4→T8 | ✅ |
| T9 | T1, T6 | T1,T6→T9 | ✅ |
| T10 | T6 | T6→T10 | ✅ |
| T11 | none | (root) | ✅ |

No two `[P]` tasks depend on each other (T1⊥T2⊥T4; T6⊥T7; T8⊥daemon; T10 after T6; T11 independent). Same-file pairs sequenced: T2→T3 (`team-suggest.ts`), T6→T10 (`team-manager.ts`). ✅

### Test Co-location Validation

| Task | Code layer | Matrix requires | Task says | Status |
|---|---|---|---|---|
| T1 | pure daemon lib (`compose-tasks.ts`) | **unit** | unit | ✅ |
| T2 | pure lib fn (`parseSuggestion`/prompt) | **unit** (extends `team-suggest.test.ts`) | unit | ✅ |
| T3, T5, T6, T7, T8 | daemon/protocol/UI | none (typecheck/smoke/manual) | none | ✅ |
| T4 | protocol schema | none | none | ✅ |
| T9 | e2e artifact | n/a (it is the test) | none | ✅ |
| T10 | tmux tag | none | none | ✅ |
| T11 | docs | none | none | ✅ |

---

## Requirement Coverage

| Requirement | Tasks |
|---|---|
| COMP-01 (deterministic tier) | T1 |
| COMP-02 (ownedPaths thread) | T5, T6, T7, (proof) T9 |
| COMP-03 (additive shape) | T2, T5 |
| COMP-04 (maxWorkers cap) | T2 (logic), T4 (setting), T8 (UI) |
| COMP-05 (router) | T3 |
| COMP-06 (wizard provenance) | T7 |
| COMP-07 (tests) | T1 (unit), T2 (unit), T9 (e2e) |
| COMP-08 (optional @owns) | T10 |

**Coverage:** 8 requirements, all mapped. COMP-08 optional/deferrable. T11 = docs (proposal update rule).
