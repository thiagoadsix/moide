# Auto-composition Spec (etapa 5 de tmux-orchestration)

**Proposal**: `.specs/features/tmux-orchestration/proposal.md` (§"Auto-composition from context", §"Team ⇄ Workspace")
**Design**: `./design.md` · **Tasks**: `./tasks.md`
**Depends on**: etapa 1 (Team core — `TeamManager` fan-out, `team.create`), etapa 4/4b (Coordination — the reviewer's per-front `git diff -- <ownedPaths>` is the *consumer* this etapa finally feeds)
**Status**: 🚧 Spec'd — the **planner tier is already shipped** (`team-suggest.ts` + `team.suggest`/`team.suggestion` + wizard apply + 10 unit tests); this etapa closes the scaffold→vision gap: the **deterministic `tasks.md` tier**, **`ownedPaths` provenance threaded end-to-end**, an **additive plan shape** carrying that provenance, and a **worker-count cap setting**.

---

## Why this etapa (the scaffold→vision gap)

The proposal's etapa-5 vision has **two tiers**. Reading the shipped code (not assumptions):

| Vision (proposal §Auto-composition) | Shipped today | Gap this etapa closes |
|---|---|---|
| **Tier 2 · Planner** — headless one-shot (`claude -p`), zod-validated, malformed → manual | ✅ `suggestTeam()` → `spawn(claude, -p --output-format stream-json)`, provider-resolved via adapter registry, live progress (`team.suggest.progress`), tolerant `parseSuggestion` (10 tests), wizard applies draft to form | Planner must also emit **`ownedPaths`** per worker (COMP-02/03) and honor the **cap setting** (COMP-04) |
| **Tier 1 · Deterministic** — structured tlc `tasks.md` → parse dep graph → disjoint file-ownership subgraphs = fronts = worker count. **No LLM, instant, explainable** | ❌ absent — every suggest spends an LLM call even on a perfect `tasks.md` | **Build it** (COMP-01): a pure parser + router |
| Every member carries **provenance** (taskRefs + ownedPaths) so the composition is **auditable** | ❌ suggestion is `{name, front}` only; wizard hardcodes `ownedPaths: ''` (`TeamWizard.tsx:464`); `team.create` has no `ownedPaths`; `TeamMemberInfo.ownedPaths` (added in 4b) is **never populated** | Thread ownership + provenance end-to-end (COMP-02/03/06) |
| Worker count **capped by a user setting** (default = detected fronts, max 5) | ❌ hardcoded `1-6` in the prompt + `.slice(0, 6)` | `AppSettings.teamComposition.maxWorkers` (COMP-04) |

**The keystone is COMP-02.** Etapa 4b already *built the consumer*: `buildReviewerMessage` branches on `m.ownedPaths?.trim()` to emit a per-front `git diff -- <paths>` (HARD-05), and `renderInstruction` accepts an `{{ownedPaths}}` variable. Both sit inert because nothing *produces* `ownedPaths`. This etapa is the producer; wiring it lights up the per-front reviewer that 4b staged, for free.

---

## Requirements

### COMP-01 · Deterministic tier: `tasks.md` → fronts, no LLM

**Requirement.** A pure daemon lib parses a tlc-format `tasks.md` into a team plan **without spawning any agent**, deriving worker fronts from disjoint file-ownership subgraphs of the task dependency graph.

- **AC1 — grammar.** Parses the tlc task shape used in this repo (canonical example: `04b-coordination-hardening/tasks.md`): task id (`### T<n>:` / `T<n> —` / `T<n> `), the optional `[P]` marker, `**Where**:` (backtick-wrapped paths/globs = file ownership), and `**Depends on**:` (Tn refs = edges; non-`T` refs like `E4` are ignored as external).
- **AC2 — fronts.** Groups tasks into **disjoint ownership components** at the coarsest separating granularity (owning package / top-level dir, e.g. `packages/agent-host/**` ⊥ `apps/desktop/**` ⊥ `packages/protocol/**`); each component with ownership disjoint from the others = one worker front. `front.ownedPaths` = union of its tasks' paths; `front.taskRefs` = its task ids; `front.rationale` = a one-line explanation (`"owns packages/agent-host/** (T3–T7); nothing else touches it"`).
- **AC3 — shared root → lead.** A task depended on across ≥2 components, or whose paths are shared by ≥2 fronts (the common `protocol` root pattern), is assigned to the **lead**, not a worker, and its paths are removed from worker fronts (proposal: "Common dependency roots … go to the lead").
- **AC4 — honest confidence gate.** Returns `null` (→ router falls back to the planner, COMP-05) when the file is not confidently a structured tasks.md: fewer than 2 tasks carrying parseable `Where` paths, OR ownership that cannot be separated into ≥2 disjoint components AND has no lead-eligible root (i.e. one indivisible blob). No fabricated splits.
- **AC5 — no agent.** The deterministic path performs **zero** `spawn`/adapter calls; it is synchronous filesystem + text parsing. Wall-clock is parse-time, not model-time.

### COMP-02 · `ownedPaths` provenance threaded end-to-end (keystone)

**Requirement.** A member's owned paths flow unbroken from composition to the reviewer, replacing every hardcoded empty string on the path.

- **AC1.** `team.suggestion` carries `ownedPaths` per worker (COMP-03); the wizard's `MemberDraft` gains an `ownedPaths` field, populated when a suggestion is applied and **editable** before create.
- **AC2.** `team.create` `members[]` gains an optional `ownedPaths`; `TeamManager.create` writes it onto the `TeamMemberInfo.ownedPaths` record (the field 4b already added) **and** passes it to `renderInstruction({ ownedPaths })` — replacing the `ownedPaths: ''` literals at `team-manager.ts:233` and `TeamWizard.tsx:464`.
- **AC3 — the payoff.** With `ownedPaths` present on the member, etapa-4b's `buildReviewerMessage` emits `git diff -- <ownedPaths>` per front **with no further change to 4b** — verified by an integration/e2e assertion, not just typecheck.
- **AC4 — degradation preserved.** When `ownedPaths` is absent (manual team, planner that returned none, deterministic null→planner-with-none), the 4b whole-diff fallback still applies. This etapa never *requires* ownership; it *enables* it.

### COMP-03 · Additive plan shape (provenance without a rewrite)

**Requirement.** Extend the shipped lean suggestion shape additively — never replace it — so provenance rides along and the 10 existing `parseSuggestion` tests stay green.

- **AC1.** Each worker gains optional `ownedPaths: string` (space-separated, matching `TeamMemberInfo.ownedPaths`), `rationale: string`, `taskRefs: string[]`. `lead`/`reviewer` stay strings.
- **AC2.** The plan carries `source: 'deterministic' | 'planner'` so the wizard can label the draft's provenance and telemetry/tests can assert which tier ran.
- **AC3 — tolerant.** Planner-side, the new worker fields parse with `.catch()`/`.optional()` (LLM output): a missing/mistyped `ownedPaths` degrades to absent, never rejects the worker (same posture as the current `WorkerSchema`).
- **AC4 — no full `TeamPlanSchema`.** The proposal's literal `TeamPlanSchema` fields with **no consumer today** — per-member `adapter`, `maxParallelism` — are **explicitly deferred** (Non-goals); shipping them now would be unused surface. Documented divergence, not an omission.

### COMP-04 · Worker-count cap setting

**Requirement.** Replace the hardcoded `6` with a user setting; the effective worker count is `min(detectedFronts, maxWorkers)`.

- **AC1.** `AppSettings.teamComposition` = `{ maxWorkers: number }`, `.default({ maxWorkers: 5 })` (proposal: "max 5"), zod-defaulted so older `settings.json` parses.
- **AC2.** Deterministic tier: when `detectedFronts > maxWorkers`, **merge** the smallest fronts (union `ownedPaths` + `taskRefs`) until the count equals `maxWorkers` — deterministic and explainable, never silent truncation; the merge is reflected in the merged front's `rationale`.
- **AC3.** Planner tier: the prompt's worker bound and the salvage `.slice()` both read `maxWorkers` (not `6`).
- **AC4.** `maxWorkers` is clamped to a sane range (`1..8`) on read; `1` collapses to a single worker front.

### COMP-05 · Router: deterministic-first, planner fallback, manual last

**Requirement.** `suggestTeam()` becomes a router that prefers the free tier and degrades gracefully.

- **AC1.** When the context is a **single item** that is a readable `tasks.md`-shaped file and `composeFromTasks` returns non-null → use it (no spawn).
- **AC2.** Otherwise (prose spec, README, link(s), multiple/mixed items, or deterministic `null`) → run the planner (existing path).
- **AC3.** Planner unavailable/failed → the existing typed `suggest_unavailable`/`suggest_failed` → wizard manual fallback. Unchanged.
- **AC4.** The router emits one `team.suggest.progress` step naming the chosen tier (`kind: 'deterministic'` or the planner's existing `'started'`) so the live log tells the user which path ran and why it was instant.

### COMP-06 · Wizard surfaces + edits provenance

**Requirement.** The composition is auditable and editable before create (proposal: "always editable … every member carries provenance … auditable").

- **AC1.** An applied suggestion populates each worker row's `ownedPaths` (editable text) alongside its `front`.
- **AC2.** `rationale`/`taskRefs` render as read-only audit context on the worker row (e.g. a caption "owns `packages/agent-host/**` · T3–T7"); absent → nothing shown.
- **AC3.** A `source` badge distinguishes a deterministic draft ("from tasks.md") from a planner draft ("drafted by <agent>").
- **AC4.** `instructionFor` (`TeamWizard.tsx:456`) renders the member's real `ownedPaths`, so the plan-preview instruction the user reviews matches what the daemon will launch.

### COMP-07 · Deterministic parser is unit-tested (repo convention)

**Requirement.** Per CLAUDE.md ("pure daemon libs get unit tests"), the parser lib gets vitest coverage; everything else rides typecheck/smoke/e2e.

- **AC1.** Fixtures cover: a clean 2–3-front split; a shared-root task → lead (not a worker); an all-one-area file → `null` (fallback); `[P]`/`Depends on` parsing; accented/spaced task-owner names slugging correctly; a `maxWorkers` merge.
- **AC2.** The end-to-end `ownedPaths` thread (COMP-02 AC3) is asserted by extending the coordination e2e (`coord-e2e.mjs`) or a focused compose-e2e: create a team from a fixture `tasks.md`, assert members carry the expected `ownedPaths` and the reviewer release shows a scoped `git diff -- <paths>`.

### COMP-08 · (Optional) per-member provenance as tmux `@`-user-options

**Requirement (non-blocking, mirrors 4b's opt-in `pane-died`).** At member spawn, also record ownership as a tmux **session user-option** (`@owns`), so it is visible on external attach / `show-options` / `#{@owns}` formats and survives independently of `teams.json`.

- **AC1.** When the backend is tmux, the member session gets `@owns = <ownedPaths>` (arbitrary-string user-option; tmux wiki Advanced-Use §"User options" confirms no value restriction) alongside the existing `@team`/`@role`/`@member` tags.
- **AC2 — truth unchanged.** `TeamInfo.members[].ownedPaths` (teams.json) remains the source of truth; `@owns` is a visibility accelerator only (same philosophy as gate markers vs the `pane-died` accelerator). pty/Windows: no-op.
- **AC3.** Deferrable: if not built this etapa, it is a one-line addition to the existing tags map and adds no coupling.

---

## Non-goals (explicit)

- **Per-member adapter selection & `maxParallelism`** from the proposal's full `TeamPlanSchema` — no consumer exists (single adapter today, no per-member picker); deferred until one does (COMP-03 AC4).
- **Fetching link/Notion context.** Links are passed to the lead as references to consult from inside the team (shipped behavior — `renderContext` wraps them in `<link>`), never fetched daemon-side. Out of scope.
- **Auto-create.** Composition always produces an *editable draft*; creation stays the explicit `team.create` the user triggers after review. Unchanged.
- **Re-composing a live team.** Composition is a wizard-time, pre-create concern only.
- **A second planner round / self-critique.** One-shot draft, tolerant parse, manual fallback — as shipped.

## Edge cases

- **`tasks.md` with one indivisible area** → `composeFromTasks` returns `null` → planner (or, if the planner also finds one front, a single-worker/lead-only team). Honest: a monolith isn't parallelizable.
- **`detectedFronts > maxWorkers`** → deterministic merge of smallest fronts (COMP-04 AC2); the merged front's rationale records the merge.
- **`maxWorkers = 1`** → all fronts collapse to one worker; the plan still carries the union `ownedPaths`/`taskRefs`.
- **A `.md` misnamed `tasks.md` but not tlc-structured** → confidence gate (COMP-01 AC4) returns `null` → planner. No false deterministic split.
- **Deterministic split with overlapping edits across fronts** — a decomposition bug per the proposal's single-worktree rules; the parser prefers `null` (planner) over emitting colliding fronts. The lead arbitrates real collisions at run time (proposal §"Rules that make it safe").
- **Empty/whitespace `ownedPaths`** anywhere on the thread → treated as absent → 4b whole-diff fallback (COMP-02 AC4). Never emit `git diff --` with no paths (already guaranteed by HARD-05).

## Independent test (acceptance)

1. **Deterministic unit** (`compose-tasks.test.ts`): the fixtures of COMP-07 AC1 pass; a perfect `tasks.md` splits into the expected fronts with correct `ownedPaths`/`taskRefs`/lead-root, and spawns nothing.
2. **End-to-end thread** (extends `coord-e2e.mjs`): a team created from a fixture `tasks.md` has members whose `ownedPaths` match the parse, and the reviewer-release message shows `git diff -- <paths>` per front (the 4b consumer, now fed). Green ⇒ COMP-02 proven, not asserted.
3. **Cap**: with `maxWorkers = 2` and a 4-front fixture, exactly 2 workers result, smallest fronts merged, rationale reflects it.
4. **Regression**: `pnpm --filter @moide/agent-host test` — the 10 shipped `parseSuggestion` tests stay green (COMP-03 additive).

## Traceability → proposal

| Proposal claim (§Auto-composition / §Team⇄Workspace / §Role instructions) | Requirement |
|---|---|
| Tier 1 deterministic tasks.md parse, disjoint file-ownership subgraphs = fronts, no LLM, explainable | COMP-01 |
| Every member carries provenance (taskRefs + ownedPaths); disjoint file ownership is the isolation | COMP-02, COMP-03, COMP-06 |
| Zod-validated plan; malformed → manual fallback | COMP-03, COMP-05 |
| Worker count capped by a user setting (default = detected fronts, max 5) | COMP-04 |
| Common dependency roots → lead, not a worker | COMP-01 AC3 |
| Proposal always editable before create; auditable | COMP-06 |
| `{{ownedPaths}}` role-template variable; per-front reviewer diff (4b HARD-05) finally fed | COMP-02 AC3 |
| `@user-options` store role/task/adapter per session (capability map) | COMP-08 |
