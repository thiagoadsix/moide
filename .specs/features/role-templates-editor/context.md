# Role Templates Editor Context

**Gathered:** 2026-07-17
**Spec:** `.specs/features/role-templates-editor/spec.md`
**Status:** Ready for design

---

## Feature Boundary

Rework the **global** Role templates Settings section into a discoverable, preview-driven editor for the Lead / Worker / Reviewer instruction templates. Storage shape and the daemon render/resolve contract are untouched.

---

## Implementation Decisions

### Core problems to fix (all P1, per user)

- No live preview → add one.
- Variables undiscoverable → add described, insertable chips.
- Painful editing surface → tabs + expand.
- Built-in vs custom unclear → per-tab "overridden" badge.

### Preview

- **Live rendered preview**, updating as you type, using the existing `renderInstruction`.
- Substitutes a **static illustrative sample var set** (not user data, not persisted).
- Empty override → preview renders that role's **built-in** (matches launch).
- **Unknown `{{tokens}}`** are flagged as a warning; output leaves them untouched (never blanked) — mirrors `renderInstruction`'s documented behavior.

### Variables

- **Click-to-insert chips**, each with a description (pt-BR) and the roles it applies to.
- Inserts `{{var}}` at the caret; restores focus/caret after the token.
- Chips for vars not applicable to the active role are **dimmed but still insertable**.

### Layout

- **Segmented tabs** (reuse `segmentedGroupClass` / `segmentedButtonClass` from `SettingsPanel/styles.ts`), one role editor visible at a time.
- Per-tab **overridden badge**; per-role reset + a **reset-all** (with confirm) when any override exists.

### Agent's Discretion

- Exact chip/preview placement (side-by-side vs stacked), badge glyph, expand interaction, and whether preview is collapsible on small heights.
- Whether the unknown-var warning is inline under the editor or over the preview.
- Sample values chosen for each variable (must be realistic and pt-BR-friendly).

---

## Specific References

- Reuse existing segmented control styles already used elsewhere in SettingsPanel (backend preference selector) for tab consistency.
- pt-BR for all new user-facing copy (var descriptions, badge, warnings) — same convention as the existing templates and `translations.ts`.
- Preview must be faithful to launch: same `renderInstruction`, same built-in fallback as `resolveRoleTemplate`.

---

## Deferred Ideas

- Per-team override editing surfaced in TeamWizard (separate feature).
- Diffing an override against the built-in to show only the delta.
- Import/export or sharing of role templates.
