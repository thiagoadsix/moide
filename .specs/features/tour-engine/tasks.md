# Tour Engine Tasks

**Design**: `.specs/features/tour-engine/design.md`
**Status**: Done — all 15 tasks implemented, typecheck + 15 unit tests green, verified end-to-end via Playwright (2026-07-13).

---

## Test Coverage Matrix (defined here — no `.specs/codebase/TESTING.md` exists)

Repo baseline: no test framework; only `pnpm typecheck` + daemon WS smoke test. User decision (2026-07-13): add **vitest** scoped to `apps/desktop` for tour-engine pure logic. UI verified manually + final Playwright visual pass.

| Code Layer | Test Type | Parallel-Safe |
| ---------- | --------- | ------------- |
| Protocol schemas (`packages/protocol`) | none (typecheck) | Yes |
| Daemon settings (`packages/agent-host`) | none (typecheck; existing smoke test covers daemon boot) | Yes |
| Tour engine pure logic (`tours/engine.ts`) | unit (vitest) | Yes |
| React providers/components (`tours/*.tsx`, SettingsPanel) | none (manual + T15 Playwright pass) | Yes |
| Content (definitions, i18n strings, `data-tour` anchors) | none | Yes |

**Gate Check Commands**

| Gate | Command |
| ---- | ------- |
| build | `pnpm typecheck` |
| quick | `pnpm --filter @moide/desktop test` (vitest run) |
| full | `pnpm typecheck && pnpm --filter @moide/desktop test` |

---

## Execution Plan

```
Phase 1 (parallel):        T1 ──→ T2
                           T3 [P]
                           T4 [P]

Phase 2:                   T3,T4 ──→ T5 ──→ T6 ──→ T7
                           T4 ──→ T8 [P] ──→ T9

Phase 3 (parallel):        T9 ──→ T10 [P]
                           T2,T6,T7 (+T1) ──→ T11 [P]

Phase 4 (parallel):        T9,T11 ──→ T12 [P]
                           T9,T11 ──→ T13 [P]
                           T9,T11 ──→ T14 [P]

Phase 5:                   T10,T12,T13,T14 ──→ T15
```

---

## Task Breakdown

### T1: Extend AppSettings schema with onboarding field

**What**: Add `OnboardingSettingsSchema` (`completedTours: z.record(z.string(), z.number())`) and the `onboarding` field to `AppSettingsSchema`; export types.
**Where**: `packages/protocol/src/index.ts`
**Depends on**: None
**Reuses**: Existing zod schema patterns in same file
**Requirement**: TOUR-02
**Tools**: none
**Done when**:
- [ ] Schema + exported type match design.md Data Models
- [ ] Gate check passes: `pnpm typecheck`
**Tests**: none | **Gate**: build
**Commit**: `feat(protocol): add onboarding tour completion to AppSettings`

### T2: Daemon default for onboarding settings

**What**: Add `onboarding: { completedTours: {} }` to `DEFAULT_SETTINGS` so old `settings.json` files merge cleanly.
**Where**: `packages/agent-host/src/settings-manager.ts`
**Depends on**: T1
**Reuses**: Existing shallow-merge load in `SettingsManager`
**Requirement**: TOUR-02
**Tools**: none
**Done when**:
- [ ] Default present; daemon starts and serves settings including `onboarding`
- [ ] Gate check passes: `pnpm typecheck`
**Tests**: none | **Gate**: build
**Commit**: `feat(agent-host): default onboarding settings`

### T3: vitest setup in apps/desktop [P]

**What**: Add vitest devDependency + `vitest.config.ts` + `"test": "vitest run"` script; one trivial passing sanity test to prove wiring.
**Where**: `apps/desktop/package.json`, `apps/desktop/vitest.config.ts`, `apps/desktop/src/tours/__tests__/sanity.test.ts`
**Depends on**: None
**Reuses**: Existing vite config conventions
**Requirement**: TOUR-01 (enables gates)
**Tools**: none
**Done when**:
- [ ] `pnpm --filter @moide/desktop test` runs and passes (1 test)
- [ ] `pnpm typecheck` still passes repo-wide
**Tests**: none (infra) | **Gate**: full
**Commit**: `chore(desktop): add vitest for tour engine tests`

### T4: Tour type contracts [P]

**What**: `TourStep`, `TourDefinition`, `TourActions` interfaces per design.md.
**Where**: `apps/desktop/src/tours/types.ts`
**Depends on**: None
**Reuses**: —
**Requirement**: TOUR-01
**Tools**: none
**Done when**:
- [ ] Interfaces match design.md exactly; exported
- [ ] Gate check passes: `pnpm typecheck`
**Tests**: none | **Gate**: build
**Commit**: `feat(desktop): tour definition type contracts`

### T5: Engine pure logic + unit tests

**What**: `engine.ts` pure functions: `isCompleted(completedTours, def)` (version rule), step-advance resolution with missing-target skip, all-targets-missing → completed, one-tour-at-a-time guard helpers. Target presence injected as predicate (no DOM in tests).
**Where**: `apps/desktop/src/tours/engine.ts`, `apps/desktop/src/tours/__tests__/engine.test.ts`
**Depends on**: T3, T4
**Reuses**: types.ts
**Requirement**: TOUR-01, TOUR-02
**Tools**: none
**Done when**:
- [ ] Covers: version comparison (equal/greater/absent), skip-missing-step (TOUR-01 AC5), all-missing ends completed, complete/skip both yield completion record
- [ ] Gate check passes: `pnpm typecheck && pnpm --filter @moide/desktop test`
- [ ] Test count: ≥8 tests pass (no silent deletions)
**Tests**: unit | **Gate**: full
**Commit**: `feat(desktop): tour engine core logic`

### T6: TourProvider + useTour hook

**What**: Context provider wrapping engine.ts; props `{completedTours, onComplete, actions}`; `useTour()` throws outside provider; runs `before` actions with try/catch → treat-as-missing.
**Where**: `apps/desktop/src/tours/TourProvider.tsx`
**Depends on**: T5
**Reuses**: `theme/TerminalPrefsProvider.tsx` structure
**Requirement**: TOUR-01
**Tools**: none
**Done when**:
- [ ] API matches design.md; provider is thin — all rules live in engine.ts
- [ ] Gate check passes: `pnpm typecheck && pnpm --filter @moide/desktop test`
- [ ] Test count: prior tests still pass
**Tests**: none (logic layer already unit-tested in T5) | **Gate**: full
**Commit**: `feat(desktop): TourProvider context`

### T7: TourOverlay component

**What**: Spotlight (single div + `box-shadow` cutout) + popover (manual rect math, viewport clamp, placement) + step counter + Próximo/Anterior/Pular + Escape=skip + reposition on resize/scroll + 200ms interval fallback.
**Where**: `apps/desktop/src/tours/TourOverlay.tsx`
**Depends on**: T6
**Reuses**: `cn()`, Tailwind v4 theme tokens, i18n hook
**Requirement**: TOUR-01
**Tools**: none
**Done when**:
- [ ] Renders null with no active tour; all AC2/AC4 behaviors implemented
- [ ] Gate check passes: `pnpm typecheck`
**Tests**: none (visual — verified in T15) | **Gate**: build
**Commit**: `feat(desktop): tour spotlight overlay`

### T8: Tour i18n strings [P]

**What**: pt-BR strings for onboarding tour, settings tour, panes contextual tour, welcome dialog, overlay controls — registered in the existing I18nProvider string tables under `tour.*` keys.
**Where**: wherever I18nProvider stores strings (locate at execution; `apps/desktop/src` i18n module)
**Depends on**: T4 (key convention)
**Reuses**: Existing i18n table structure + locale conventions
**Requirement**: TOUR-01, TOUR-04, TOUR-05
**Tools**: none
**Done when**:
- [ ] All keys referenced by T9 definitions exist; pt-BR copy written
- [ ] Gate check passes: `pnpm typecheck`
**Tests**: none | **Gate**: build
**Commit**: `feat(desktop): tour copy (pt-BR)`

### T9: Tour definitions registry

**What**: `definitions.ts` with three tours: `onboarding` v1 (sidebar → new workspace → adapter picker → session list → pane area → settings gear), `settings` v1 (each SettingsPanel section, `before` opens panel), `panes` v1 contextual (split/close controls). Anchor names fixed here (dot-notation).
**Where**: `apps/desktop/src/tours/definitions.ts`
**Depends on**: T4, T8
**Reuses**: types.ts, i18n keys from T8
**Requirement**: TOUR-01, TOUR-04, TOUR-05
**Tools**: none
**Done when**:
- [ ] Three tours defined; every `titleKey`/`bodyKey` resolves; anchor list documented in file header
- [ ] Gate check passes: `pnpm typecheck`
**Tests**: none | **Gate**: build
**Commit**: `feat(desktop): onboarding, settings and panes tour definitions`

### T10: data-tour anchors [P]

**What**: Add `data-tour` attributes matching T9's anchor list to Sidebar (new-workspace ~:1051-1189, adapter picker, session list, settings gear :1207), PaneView (:127,:141,:311), SettingsPanel section nav, TitleBar sidebar toggle.
**Where**: `apps/desktop/src/components/{Sidebar,PaneView,SettingsPanel,TitleBar}.tsx`
**Depends on**: T9
**Reuses**: —
**Requirement**: TOUR-01, TOUR-04, TOUR-05
**Tools**: none
**Done when**:
- [ ] Every anchor named in T9 exists exactly once in the DOM tree source
- [ ] Gate check passes: `pnpm typecheck`
**Tests**: none | **Gate**: build
**Commit**: `feat(desktop): tour anchor attributes`

### T11: App integration + persistence [P]

**What**: `App.tsx`: add `onboarding` default to initial settings state (:97); mount TourProvider (inside provider stack ~:436) with `onComplete` → `updateSettings({onboarding: ...})` (:421); mount TourOverlay; reconcile-on-hello (local completions missing from server copy → re-send once, per design error table).
**Where**: `apps/desktop/src/App.tsx`
**Depends on**: T1, T2, T6, T7
**Reuses**: existing `updateSettings`, hello handler (:121,:198)
**Requirement**: TOUR-02
**Tools**: none
**Done when**:
- [ ] Completing a tour round-trips into `settings.json` and back via `settings.updated`
- [ ] Reconcile logic present with once-guard
- [ ] Gate check passes: `pnpm typecheck && pnpm --filter @moide/desktop test`
**Tests**: none (glue; engine rules tested in T5) | **Gate**: full
**Commit**: `feat(desktop): wire tour engine into app settings flow`

### T12: WelcomeDialog (first run) [P]

**What**: shadcn Dialog: welcome copy + [Começar tour] (starts onboarding) / [Pular] (marks completed without running). Shown when settings loaded ∧ `!isCompleted('onboarding')` ∧ no active tour; once-per-run ref guard.
**Where**: `apps/desktop/src/tours/WelcomeDialog.tsx` + mount in `App.tsx`
**Depends on**: T9, T11
**Reuses**: `components/ui/dialog.tsx`, i18n
**Requirement**: TOUR-01 (AC1 per context.md G1)
**Tools**: none
**Done when**:
- [ ] Fresh settings → dialog appears; Pular persists completion; reconnect does not reopen
- [ ] Gate check passes: `pnpm typecheck`
**Tests**: none | **Gate**: build
**Commit**: `feat(desktop): first-run welcome dialog`

### T13: SettingsPanel "Ajuda" replay section [P]

**What**: Add `'help'` to `BuiltinSection`; `HelpSection` lists registry tours (name/description) + "Rever tour" starting each via `useTour().start`.
**Where**: `apps/desktop/src/components/SettingsPanel.tsx`
**Depends on**: T9, T11
**Reuses**: existing section nav pattern (:40,:117), GitSettingsSection layout
**Requirement**: TOUR-03 (per context.md G2)
**Tools**: none
**Done when**:
- [ ] All tours listed; replay works regardless of completion state; completion persisted on end
- [ ] Gate check passes: `pnpm typecheck`
**Tests**: none | **Gate**: build
**Commit**: `feat(desktop): tour replay section in settings`

### T14: useContextualTour hook + panes wiring [P]

**What**: `useContextualTour(id)`: on mount, if tour incomplete ∧ no active tour ∧ welcome dialog not pending → start once. Wire `'panes'` tour into PaneView.
**Where**: `apps/desktop/src/tours/useContextualTour.ts`, `apps/desktop/src/components/PaneView.tsx`
**Depends on**: T9, T11
**Reuses**: `useTour()`
**Requirement**: TOUR-05
**Tools**: none
**Done when**:
- [ ] First pane-area visit triggers panes tour once; dismissal persists; onboarding wins on collision
- [ ] Gate check passes: `pnpm typecheck && pnpm --filter @moide/desktop test`
**Tests**: none (collision rule is engine logic, tested in T5) | **Gate**: full
**Commit**: `feat(desktop): contextual tours hook`

### T15: End-to-end visual verification

**What**: Full gates + live verification: run `pnpm dev:ui` (daemon + vite, browser), drive with Playwright MCP: fresh state → welcome dialog → complete onboarding → relaunch (reload) → no re-offer → replay from Ajuda → settings tour opens panel → screenshot evidence.
**Where**: no code (fixes fold back into owning tasks if found)
**Depends on**: T10, T12, T13, T14
**Reuses**: `apps/desktop dev:ui`, Playwright MCP
**Requirement**: all (TOUR-01..05)
**Tools**: MCP: `playwright`
**Done when**:
- [ ] Gate check passes: `pnpm typecheck && pnpm --filter @moide/desktop test`
- [ ] Every spec Independent Test demonstrated; screenshots captured
- [ ] Test count: all vitest tests pass (no silent deletions)
**Tests**: none (manual e2e) | **Gate**: full
**Commit**: none (verification only)

---

## Diagram-Definition Cross-Check

| Task | Depends On (task body) | Diagram Shows | Status |
| ---- | ---------------------- | ------------- | ------ |
| T1 | None | root of Phase 1 | ✅ Match |
| T2 | T1 | T1 → T2 | ✅ Match |
| T3 | None | root [P] | ✅ Match |
| T4 | None | root [P] | ✅ Match |
| T5 | T3, T4 | T3,T4 → T5 | ✅ Match |
| T6 | T5 | T5 → T6 | ✅ Match |
| T7 | T6 | T6 → T7 | ✅ Match |
| T8 | T4 | T4 → T8 | ✅ Match |
| T9 | T4, T8 | T8 → T9 (T4 transitively via T8; direct dep also satisfied in Phase 2 ordering) | ✅ Match |
| T10 | T9 | T9 → T10 | ✅ Match |
| T11 | T1, T2, T6, T7 | T2,T6,T7 (+T1) → T11 | ✅ Match |
| T12 | T9, T11 | T9,T11 → T12 | ✅ Match |
| T13 | T9, T11 | T9,T11 → T13 | ✅ Match |
| T14 | T9, T11 | T9,T11 → T14 | ✅ Match |
| T15 | T10, T12, T13, T14 | T10,T12,T13,T14 → T15 | ✅ Match |

Parallel groups verified: {T3,T4} no mutual deps; {T10,T11} disjoint files; {T12,T13,T14} disjoint files (T12/T14 both touch App.tsx/PaneView? — T12 mounts in App.tsx, T14 touches PaneView.tsx + new hook file; T12 App.tsx edit vs T11 App.tsx edit are sequential [T11 before T12]. T12 and T13/T14 share no files except none). ✅

## Task Granularity Check

| Task | Scope | Status |
| ---- | ----- | ------ |
| T1 | 1 schema addition, 1 file | ✅ Granular |
| T2 | 1 constant, 1 file | ✅ Granular |
| T3 | test infra, 3 small files, cohesive | ✅ OK (cohesive) |
| T4 | 1 types file | ✅ Granular |
| T5 | 1 module + its tests (co-located) | ✅ Granular |
| T6 | 1 component | ✅ Granular |
| T7 | 1 component | ✅ Granular |
| T8 | 1 string-table addition | ✅ Granular |
| T9 | 1 data file | ✅ Granular |
| T10 | attributes across 4 files, zero logic, one concept | ✅ OK (cohesive) |
| T11 | 1 file (App.tsx), one integration concern | ✅ Granular |
| T12 | 1 component + mount | ✅ Granular |
| T13 | 1 section in 1 file | ✅ Granular |
| T14 | 1 hook + 1 call site | ✅ Granular |
| T15 | verification only | ✅ Granular |

## Test Co-location Validation

| Task | Code Layer Created/Modified | Matrix Requires | Task Says | Status |
| ---- | --------------------------- | --------------- | --------- | ------ |
| T1 | Protocol schemas | none | none | ✅ OK |
| T2 | Daemon settings | none | none | ✅ OK |
| T3 | Test infra | none (infra) | none | ✅ OK |
| T4 | Types (compile-only) | none | none | ✅ OK |
| T5 | Engine pure logic | unit | unit (co-located) | ✅ OK |
| T6 | React provider | none | none | ✅ OK |
| T7 | React component | none | none | ✅ OK |
| T8 | Content (i18n) | none | none | ✅ OK |
| T9 | Content (definitions) | none | none | ✅ OK |
| T10 | Content (anchors) | none | none | ✅ OK |
| T11 | React glue (App) | none | none | ✅ OK |
| T12 | React component | none | none | ✅ OK |
| T13 | React component | none | none | ✅ OK |
| T14 | React hook (thin) + content | none | none | ✅ OK |
| T15 | — | — | — | ✅ OK |

No violations. All engine rules (version compare, missing-target, collision) live in `engine.ts` specifically so the unit requirement lands in T5 and UI layers stay thin.
