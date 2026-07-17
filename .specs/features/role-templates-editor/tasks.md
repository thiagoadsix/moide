# Role Templates Editor Tasks

**Design:** `.specs/features/role-templates-editor/design.md`
**Status:** Draft

**Gate commands** (no `.specs/codebase/TESTING.md` in repo — derived from package scripts):
- **quick / unit:** `pnpm --filter @moide/agent-host test` (vitest; protocol helpers are tested here via the `@moide/protocol` re-export, alongside `resolve-role-template.test.ts`)
- **typecheck:** `pnpm typecheck` (repo-wide `tsc --noEmit`)
- **manual (UI):** run the app (`pnpm tauri dev`) — no UI unit-test framework in this repo (per CLAUDE.md)

---

## Execution Plan

### Phase 1: Foundation
```
T1 ─┐
T2 ─┘   (T1, T2 independent → parallel)
```

### Phase 2: UI building blocks (parallel)
```
        ┌→ T3 (VarChips) ─┐
T1,T2 ──┤                 ├──→ T5
        └→ T4 (Preview) ──┘
```

### Phase 3: Assemble + verify (sequential)
```
T5 (editor rewrite) ──→ T6 (verify)
```

---

## Task Breakdown

### T1: Variable metadata + sample vars + extraction helpers (protocol)

**What:** Add `RoleTemplateVariable`, `ROLE_TEMPLATE_VARIABLES`, `SAMPLE_ROLE_VARS`, `extractTemplateVars`, `findUnknownVars` — plus unit tests.
**Where:** `packages/protocol/src/role-templates.ts` (+ export via `packages/protocol/src/index.ts` if barrel is explicit); test in `packages/agent-host/src/lib/__tests__/role-template-vars.test.ts`
**Depends on:** None
**Reuses:** `TeamRole` (`entities.ts`), the `\{\{(\w+)\}\}` grammar already in `renderInstruction` (share the regex).
**Requirement:** RTE-04, RTE-01 (sample), RTE-03 (detection)

**Tools:** MCP: NONE · Skill: NONE

**Done when:**
- [ ] `ROLE_TEMPLATE_VARIABLES` lists every var the daemon populates at spawn (verify against `team-manager.ts` spawn vars): `team, workspace, branch, name, nameSlug` (all roles), `front, ownedPaths` (worker).
- [ ] `SAMPLE_ROLE_VARS` has a realistic pt-BR value for every known key.
- [ ] `extractTemplateVars` returns distinct keys in first-seen order; `findUnknownVars` returns distinct keys not in `known`.
- [ ] `renderInstruction`, `resolveRoleTemplate`, `builtinRoleTemplates` are **unchanged** in behavior.
- [ ] Unit tests cover: distinct/order, repeated var, unknown-only, empty string, mixed known+unknown.
- [ ] Gate passes: `pnpm --filter @moide/agent-host test` (existing `resolve-role-template.test.ts` still green — no silent deletions).

**Tests:** unit
**Gate:** quick
**Commit:** `feat(protocol): role template variable metadata + extraction helpers`

---

### T2: i18n strings for the new editor [P]

**What:** Add pt-BR copy: role tab labels, "overridden" badge, preview label, unknown-var warning (with interpolated keys), reset-all + confirm, expand toggle, per-var descriptions (or reference them from `ROLE_TEMPLATE_VARIABLES`).
**Where:** `apps/desktop/src/i18n/translations.ts`
**Depends on:** None
**Reuses:** existing `settings.roleTemplates.*` keys and `useI18n` interpolation pattern.
**Requirement:** RTE-03, RTE-06, RTE-08, RTE-09, RTE-10

**Tools:** MCP: NONE · Skill: NONE

**Done when:**
- [ ] All new keys added under `settings.roleTemplates.*` with pt-BR text.
- [ ] Warning key supports interpolating the list of unknown keys.
- [ ] No missing-key type errors.
- [ ] Gate passes: `pnpm typecheck`.

**Tests:** none (copy only; matrix has no UI unit requirement)
**Gate:** typecheck
**Commit:** `feat(i18n): copy for role templates editor`

---

### T3: `VarChips` palette subcomponent [P]

**What:** Component rendering one insertable chip per `ROLE_TEMPLATE_VARIABLES`, dimming chips whose `roles` exclude the active role, tooltip = description.
**Where:** `apps/desktop/src/components/SettingsPanel/RoleTemplatesEditor.tsx` (co-located) or `VarChips.tsx`
**Depends on:** T1, T2
**Reuses:** `Button` (ghost/sm), `rowHintClass`, `useI18n`.
**Requirement:** RTE-06

**Tools:** MCP: NONE · Skill: NONE

**Done when:**
- [ ] Props `{ activeRole, onInsert }`; clicking a chip calls `onInsert(key)`.
- [ ] Chips not applicable to `activeRole` render dimmed but remain clickable.
- [ ] Each chip exposes its pt-BR description (title/tooltip).
- [ ] Gate passes: `pnpm typecheck`.

**Tests:** none
**Gate:** typecheck
**Commit:** `feat(desktop): variable chips palette for role templates`

---

### T4: `PreviewPanel` subcomponent [P]

**What:** Given an already-resolved effective template, render `renderInstruction(template, SAMPLE_ROLE_VARS)` and a warning listing distinct unknown vars.
**Where:** `apps/desktop/src/components/SettingsPanel/RoleTemplatesEditor.tsx` (co-located)
**Depends on:** T1, T2
**Reuses:** `renderInstruction`, `SAMPLE_ROLE_VARS`, `findUnknownVars` (all from T1), `rowHintClass`, `useMemo`.
**Requirement:** RTE-01, RTE-02, RTE-03

**Tools:** MCP: NONE · Skill: NONE

**Done when:**
- [ ] Props `{ template }`; renders substituted output in a mono, read-only panel.
- [ ] Unknown vars → visible warning listing distinct keys; output leaves tokens intact.
- [ ] Empty template renders empty panel, no crash.
- [ ] Gate passes: `pnpm typecheck`.

**Tests:** none
**Gate:** typecheck
**Commit:** `feat(desktop): live preview panel for role templates`

---

### T5: Rewrite `RoleTemplatesEditor` — tabs, badges, caret insert, reset-all, expand

**What:** Replace the stacked-textarea editor with a segmented per-role tab layout wiring in T3/T4; add overridden badge, insert-at-caret, per-role + reset-all (confirm), and expand toggle. Public props unchanged.
**Where:** `apps/desktop/src/components/SettingsPanel/RoleTemplatesEditor.tsx` (+ no change to `RoleTemplatesSection.tsx` props)
**Depends on:** T1, T2, T3, T4
**Reuses:** `segmentedGroupClass`/`segmentedButtonClass`, `Textarea`, `Button`, `styles.ts` classes, existing reset logic (`onChange({...value,[role]:undefined})`).
**Requirement:** RTE-05, RTE-07, RTE-08, RTE-09, RTE-10, RTE-02

**Tools:** MCP: NONE · Skill: NONE

**Done when:**
- [ ] Lead/Worker/Reviewer as segmented tabs; one editor visible at a time.
- [ ] Tab shows "overridden" badge when `value[role]` is a non-empty string.
- [ ] Textarea ref + `insertAtCaret` splices `{{key}}` at caret, calls `onChange`, restores caret after token (append + focus when unfocused).
- [ ] Per-role reset and reset-all (confirm) work; reset-all only shown when ≥1 override exists.
- [ ] Preview uses effective template (`value[role]?.trim() ? value[role] : baseTemplates[role]`).
- [ ] Expand toggle grows the active editor height.
- [ ] `RoleInstructionTemplates` out shape unchanged; whitespace-only → `undefined`.
- [ ] Gate passes: `pnpm typecheck`.

**Tests:** none (UI; no unit framework)
**Gate:** typecheck
**Commit:** `feat(desktop): tabbed, preview-driven role templates editor`

---

### T6: End-to-end verification in the app

**What:** Drive the real Settings → Role templates flow and confirm the acceptance criteria.
**Where:** running app (`pnpm tauri dev`)
**Depends on:** T5
**Reuses:** `verify` / `run` skill if available.
**Requirement:** RTE-01..RTE-10 (success criteria)

**Tools:** MCP: NONE · Skill: `verify` (or `run`)

**Done when:**
- [ ] Type `Olá {{name}} — {{bogus}}` in Lead → preview shows `Olá Ana — {{bogus}}` + unknown-var warning naming `bogus`.
- [ ] Worker tab: `{{ownedPaths}}` chip inserts at caret; lead-only chips render dimmed.
- [ ] Override Lead only → Lead tab badged, others not; reset-all clears it.
- [ ] Empty role → preview shows built-in text.
- [ ] `pnpm typecheck` green; `pnpm --filter @moide/agent-host test` green.

**Tests:** manual
**Gate:** full
**Commit:** — (verification only; no code change)

---

## Task Granularity Check

| Task | Scope | Status |
| ---- | ----- | ------ |
| T1 | 1 module: metadata + 2 helpers + tests (cohesive, same file) | ✅ Granular |
| T2 | 1 file: i18n copy | ✅ Granular |
| T3 | 1 component | ✅ Granular |
| T4 | 1 component | ✅ Granular |
| T5 | 1 component rewrite | ✅ Granular |
| T6 | verification | ✅ Granular |

## Diagram-Definition Cross-Check

| Task | Depends On (body) | Diagram | Status |
| ---- | ----------------- | ------- | ------ |
| T1 | None | none | ✅ |
| T2 | None | none | ✅ |
| T3 | T1, T2 | T1,T2→T3 | ✅ |
| T4 | T1, T2 | T1,T2→T4 | ✅ |
| T5 | T1,T2,T3,T4 | T3,T4→T5 | ✅ |
| T6 | T5 | T5→T6 | ✅ |

T3 and T4 share no mutable state and don't depend on each other → `[P]` valid. T1/T2 independent → `[P]` valid.

## Test Co-location Validation

| Task | Code Layer | Matrix Requires | Task Says | Status |
| ---- | ---------- | --------------- | --------- | ------ |
| T1 | protocol pure logic (vitest exists) | unit | unit | ✅ OK |
| T2 | i18n copy | none | none | ✅ OK |
| T3 | React component (no UI test framework) | none | none | ✅ OK |
| T4 | React component | none | none | ✅ OK |
| T5 | React component | none | none | ✅ OK |
| T6 | verification | manual | manual | ✅ OK |

No repo UI unit-test framework (CLAUDE.md: "no unit test framework… only `pnpm typecheck` and the daemon smoke test") → UI tasks gate on typecheck + T6 manual verification. Only T1 introduces testable pure logic → unit tests co-located there.
