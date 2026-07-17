# Role Templates Editor Specification

**Feature:** Settings → Role templates (Lead / Worker / Reviewer instruction editor)
**Worktree/branch:** `~/Development/saas/moIDE` @ `feat/tmux-orchestration-01-team-core`
**Touches:** `apps/desktop/src/components/SettingsPanel/RoleTemplatesEditor.tsx`, `RoleTemplatesSection.tsx`, `packages/protocol/src/role-templates.ts`, `apps/desktop/src/i18n/translations.ts`

## Problem Statement

The Role templates section is three tall raw textareas with a single flat line of `{{var}}` names and a per-role reset button. Editing the long pt-BR built-ins is blind (no preview of the rendered instruction), the available variables are undiscoverable (no meaning, no per-role applicability, no insert), and there is no at-a-glance signal of which roles use a custom override vs the built-in. The result: users can't confidently author overrides.

## Goals

- [ ] Author a template and **see it rendered** with realistic sample values as they type, including a warning for unknown `{{vars}}`.
- [ ] **Discover and insert** each variable — name, meaning (pt-BR), which roles support it — via click-to-insert chips.
- [ ] Edit in a **focused, one-role-at-a-time** surface (tabs) with an "overridden" badge and per-role + global reset.
- [ ] Zero change to the launch/render contract: `resolveRoleTemplate` / `renderInstruction` precedence and output stay byte-identical.

## Out of Scope

| Feature | Reason |
| ------- | ------ |
| Per-team override editor (TeamWizard) | Separate surface; this feature is the global Settings editor only. |
| Adding/removing template variables at runtime | Variable set is fixed by the daemon's spawn-time vars. |
| Rich-text / markdown WYSIWYG editing | Templates are plain text echoed verbatim to the agent. |
| Persisting sample preview values | Sample vars are static illustrative constants, not user data. |
| New `RoleInstructionTemplates` persisted shape | Storage schema (`{lead?, worker?, reviewer?}`) is unchanged. |

---

## User Stories

### P1: Live rendered preview ⭐ MVP

**User Story:** As a team operator authoring a role template, I want to see the instruction with `{{vars}}` substituted by sample values as I type, so I know exactly what the agent will receive.

**Why P1:** Editing blind is the top reported pain; preview is the core of "improved".

**Acceptance Criteria:**

1. WHEN the user edits a role's template THEN the preview SHALL re-render within the same tick using `renderInstruction` with the static sample var set.
2. WHEN a role has no override (field empty) THEN the preview SHALL render the built-in template for that role (matching launch behavior).
3. WHEN a template contains a `{{token}}` whose key is not in the sample/known var set THEN the preview SHALL flag it as unknown (visible warning) while leaving the token untouched in the output (never blanks it).
4. WHEN the template is empty and no built-in applies THEN the preview SHALL render empty without error.

**Independent Test:** Type `Olá {{name}} — {{bogus}}` into Lead, see `Olá Ana — {{bogus}}` rendered and a "unknown variable: bogus" warning.

---

### P1: Variable palette with meaning + insert ⭐ MVP

**User Story:** As an author, I want each variable shown as a chip with its meaning and applicable roles, and clicking it inserts `{{var}}` at my cursor, so I don't have to memorize the syntax.

**Why P1:** Discoverability is the second pain; drives correct authoring.

**Acceptance Criteria:**

1. WHEN the editor renders THEN it SHALL show one chip per variable in `ROLE_TEMPLATE_VARIABLES` with a tooltip/label describing its meaning (pt-BR).
2. WHEN a variable does not apply to the active role THEN its chip SHALL be visually de-emphasized (e.g. dimmed) but still insertable.
3. WHEN the user clicks a chip THEN `{{var}}` SHALL be inserted at the textarea caret (or appended if unfocused) and the change SHALL propagate through `onChange`.
4. WHEN the caret is inside the textarea and a chip is clicked THEN focus and caret position SHALL be restored just after the inserted token.

**Independent Test:** Focus Worker textarea mid-text, click the `{{ownedPaths}}` chip → token appears at caret; chips for lead-only vars appear dimmed on the Worker tab.

---

### P2: Tabbed per-role layout with override state

**User Story:** As an author, I want to focus one role at a time and see which roles are overridden, so the panel isn't an overwhelming wall of textareas.

**Why P2:** Strong UX gain but the editor is usable per-role without it; layered on top of P1.

**Acceptance Criteria:**

1. WHEN the section renders THEN it SHALL present Lead / Worker / Reviewer as a segmented tab control, one editor visible at a time.
2. WHEN a role has a non-empty override THEN its tab SHALL show an "overridden" badge/dot; roles on the built-in SHALL not.
3. WHEN the user clicks a role's reset THEN that role SHALL revert to the built-in (field set to `undefined`) and its badge SHALL clear.
4. WHEN at least one role is overridden THEN a "reset all" affordance SHALL be available; clicking it SHALL clear every override after confirm.
5. WHEN switching tabs THEN unsaved-in-flight edits to the previous role SHALL already be committed via `onChange` (no data loss).

**Independent Test:** Override Lead only → Lead tab shows badge, Worker/Reviewer don't; "reset all" appears and clears Lead.

---

### P3: Expand template for full-height editing

**User Story:** As an author of the long built-ins, I want to expand the active textarea to a taller/focused view, so editing long pt-BR blocks isn't cramped.

**Why P3:** Comfort improvement; the fixed `min-h-40` box is workable.

**Acceptance Criteria:**

1. WHEN the user toggles expand THEN the active editor SHALL grow to a larger height (and preview reflow) without leaving Settings.

---

## Edge Cases

- WHEN a template has repeated `{{name}}` THEN every occurrence SHALL be substituted in preview.
- WHEN a template is whitespace-only THEN it SHALL be treated as "no override" (matches existing `text.trim() ? text : undefined`).
- WHEN an override exactly equals the built-in THEN the badge logic MAY still show "overridden" (stored value is non-empty) — acceptable; do not diff against built-in for P2.
- WHEN a chip is clicked with no prior focus THEN the token SHALL append at end and focus the textarea.
- WHEN the unknown-var set is large THEN the warning SHALL summarize the distinct unknown keys, not one line per occurrence.

---

## Requirement Traceability

| Requirement ID | Story | Phase | Status |
| -------------- | ----- | ----- | ------ |
| RTE-01 | P1: Live preview | Design | Pending |
| RTE-02 | P1: Preview uses built-in when empty | Design | Pending |
| RTE-03 | P1: Unknown-var detection + warning | Design | Pending |
| RTE-04 | P1: Variable metadata registry | Design | Pending |
| RTE-05 | P1: Click-to-insert at caret | Design | Pending |
| RTE-06 | P1: Per-role chip applicability (dim) | Design | Pending |
| RTE-07 | P2: Segmented tab layout | Design | Pending |
| RTE-08 | P2: Overridden badge per tab | Design | Pending |
| RTE-09 | P2: Per-role + reset-all | Design | Pending |
| RTE-10 | P3: Expand editor | - | Pending |

**Coverage:** 10 total, mapping to tasks in tasks.md.

---

## Success Criteria

- [ ] User can author a Worker override, insert `{{ownedPaths}}` via chip, and see the rendered result — without typing `{{ }}` by hand or leaving Settings.
- [ ] Unknown variables are surfaced before spawn time, not discovered at runtime.
- [ ] `pnpm typecheck` green and `resolve-role-template` / `renderInstruction` tests still pass unchanged (contract preserved).
- [ ] New pure helpers (`extractTemplateVars`, unknown-var detection) covered by unit tests.
