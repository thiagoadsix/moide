# Role Templates Editor Design

**Spec:** `.specs/features/role-templates-editor/spec.md`
**Context:** `.specs/features/role-templates-editor/context.md`
**Status:** Draft

---

## Architecture Overview

Two layers change; the persisted schema and daemon do not.

```mermaid
graph TD
    subgraph protocol [packages/protocol/src/role-templates.ts]
        VARS[ROLE_TEMPLATE_VARIABLES metadata]
        SAMPLE[SAMPLE_ROLE_VARS]
        EXTRACT[extractTemplateVars / findUnknownVars]
        RENDER[renderInstruction - existing, unchanged]
        BUILTIN[builtinRoleTemplates - existing]
    end
    subgraph ui [apps/desktop/src/components/SettingsPanel]
        SECTION[RoleTemplatesSection] --> EDITOR[RoleTemplatesEditor - rewritten]
        EDITOR --> TABS[role tabs + overridden badges]
        EDITOR --> AREA[textarea + insert-at-caret]
        EDITOR --> CHIPS[VarChips palette]
        EDITOR --> PREVIEW[PreviewPanel]
    end
    CHIPS -->|reads| VARS
    PREVIEW -->|renders| RENDER
    PREVIEW -->|fallback| BUILTIN
    PREVIEW -->|sample values| SAMPLE
    PREVIEW -->|warns via| EXTRACT
    EDITOR -->|onChange RoleInstructionTemplates| SECTION
```

The editor stays a controlled component: `value: RoleInstructionTemplates` in, `onChange(next)` out. All new logic (preview, unknown-var detection, variable metadata) is **pure** and lives in protocol so the daemon and any future per-team editor can reuse it, and so it is unit-testable without the DOM.

---

## Code Reuse Analysis

### Existing Components to Leverage

| Component | Location | How to Use |
| --------- | -------- | ---------- |
| `renderInstruction` | `packages/protocol/src/role-templates.ts` | Preview substitution — do not reimplement; it already leaves unknown tokens intact. |
| `builtinRoleTemplates` | same | Preview fallback when a role has no override (mirrors `resolveRoleTemplate`). |
| `Textarea`, `Button` | `apps/desktop/src/components/ui/` | Editor field + reset/expand/chip buttons. |
| `segmentedGroupClass` / `segmentedButtonClass` | `SettingsPanel/styles.ts` | Role tabs, matching the backend-preference selector. |
| `rowLabelClass` / `rowHintClass` | `SettingsPanel/styles.ts` | Labels + warning/hint text. |
| `useI18n` / `translations.ts` | `apps/desktop/src/i18n/` | All new pt-BR copy. |

### Integration Points

| System | Integration Method |
| ------ | ------------------ |
| SettingsPanel | Unchanged: still renders `RoleTemplatesSection` with `value`/`onChange`; no new props. |
| settings-manager (daemon) | No change — persisted `RoleInstructionTemplates` shape is identical. |
| resolve/render at spawn | No change — same functions, preview is a read-only reuse. |

---

## Components

### `ROLE_TEMPLATE_VARIABLES` (protocol) — RTE-04

- **Purpose:** Single source of truth for the template variables: key, pt-BR description, applicable roles.
- **Location:** `packages/protocol/src/role-templates.ts`
- **Interface:**
  ```typescript
  export interface RoleTemplateVariable {
    key: string;                 // e.g. 'ownedPaths' (no braces)
    description: string;         // pt-BR meaning
    roles: readonly TeamRole[];  // roles for which this var is populated
  }
  export const ROLE_TEMPLATE_VARIABLES: readonly RoleTemplateVariable[];
  ```
- **Content (derived from existing templates):** `team`, `workspace`, `branch`, `name`, `nameSlug` → all roles; `front`, `ownedPaths` → worker only. (Confirm against daemon spawn vars during T1.)
- **Reuses:** `TeamRole` from `entities.ts`.

### `SAMPLE_ROLE_VARS` (protocol) — RTE-01

- **Purpose:** Static illustrative values so preview renders realistically.
- **Location:** same file.
- **Interface:** `export const SAMPLE_ROLE_VARS: Record<string, string>` — one entry per known var (e.g. `name: 'Ana'`, `branch: 'feat/quiet-falcon'`, `ownedPaths: 'src/api/**'`).

### `extractTemplateVars` / `findUnknownVars` (protocol) — RTE-03

- **Purpose:** Pure detection of `{{token}}` keys and which are unknown.
- **Location:** same file.
- **Interface:**
  ```typescript
  export function extractTemplateVars(template: string): string[]; // distinct keys, in order
  export function findUnknownVars(template: string, known: Iterable<string>): string[]; // distinct unknown keys
  ```
- **Notes:** Same `\{\{(\w+)\}\}` grammar as `renderInstruction` (keep the regex definition shared/consistent). Distinct + order-preserving.

### `RoleTemplatesEditor` (rewrite) — RTE-05..RTE-09

- **Purpose:** Tabbed, preview-driven editor.
- **Location:** `apps/desktop/src/components/SettingsPanel/RoleTemplatesEditor.tsx`
- **State:** `activeRole: TeamRole` (local `useState`); textarea `ref` for caret insertion. Template values stay owned by parent via `value`/`onChange`.
- **Interfaces (unchanged public props):** `{ value, onChange, baseTemplates }`.
- **Behavior:**
  - Tabs from `segmentedButtonClass`; badge when `value[role]` is a non-empty string.
  - `insertAtCaret(varKey)`: splice `{{key}}` at `ref.selectionStart`, call `onChange`, restore caret after token via `requestAnimationFrame`.
  - Reset (per role) = existing behavior (`onChange({...value,[role]:undefined})`); Reset-all clears all three behind a confirm.
  - Preview + warning rendered from the **effective** template: `value[role]?.trim() ? value[role] : baseTemplates[role]`.

### `VarChips` (new subcomponent) — RTE-06

- **Purpose:** Render the variable palette for the active role.
- **Location:** `RoleTemplatesEditor.tsx` (co-located) or `SettingsPanel/VarChips.tsx`.
- **Interface:** `{ activeRole: TeamRole; onInsert(key: string): void }`.
- **Behavior:** map `ROLE_TEMPLATE_VARIABLES`; dim chips whose `roles` exclude `activeRole`; `title`/tooltip = description; click → `onInsert(key)`.

### `PreviewPanel` (new subcomponent) — RTE-01/02/03

- **Purpose:** Show rendered instruction + unknown-var warning.
- **Location:** co-located in `RoleTemplatesEditor.tsx`.
- **Interface:** `{ template: string }` (already resolved to effective text by parent).
- **Behavior:** `renderInstruction(template, SAMPLE_ROLE_VARS)` in a `useMemo`; `findUnknownVars(template, knownKeys)` → warning line listing distinct unknown keys.

---

## Data Models

No new persisted model. `RoleInstructionTemplates` (`{ lead?, worker?, reviewer? }`) unchanged. New types are compile-time only (`RoleTemplateVariable`) and static constants.

---

## Error Handling Strategy

| Scenario | Handling | User Impact |
| -------- | -------- | ----------- |
| Unknown `{{token}}` in template | `findUnknownVars` → warning listing distinct keys; token left intact in preview | Sees "variáveis desconhecidas: bogus" hint, output unchanged |
| Empty / whitespace override | Treated as no override; preview falls back to built-in | Preview shows the default the agent would get |
| Chip clicked without focus | Append token at end, then focus textarea | Token added predictably |
| Caret index unavailable (older ref state) | Fallback to append | No crash, token still inserted |

---

## Tech Decisions

| Decision | Choice | Rationale |
| -------- | ------ | --------- |
| Where preview/detection logic lives | protocol (pure) | Reuse by daemon/future per-team editor; unit-testable without DOM; keeps UI thin. |
| Sample values | Static constants in protocol | Deterministic preview; no user-data plumbing; testable. |
| Badge = "value present" not "differs from built-in" | present-only | Matches storage semantics; diffing deferred (context.md Deferred Ideas). |
| Tabs vs accordion | Segmented tabs | Reuses existing SettingsPanel control; least new styling. |
| Regex source | Shared grammar with `renderInstruction` | Prevents preview/extraction drift. |

---

## Concerns / Fidelity Guards

- **Contract preservation is the hard invariant.** Do not modify `renderInstruction`, `resolveRoleTemplate`, or `builtinRoleTemplates` semantics. The existing `resolve-role-template.test.ts` must pass untouched.
- **Preview ≠ launch divergence:** preview must use the same effective-template precedence as the daemon (override-if-nonblank else built-in). Encode once, reuse.
