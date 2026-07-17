# Etapa 6 · Role settings — spec

**Status**: ✅ Implemented 2026-07-17 (T1–T12). Part of [`tmux-orchestration`](../proposal.md) (roadmap row 6).
**Depends on**: etapa 1 (Team core — templates + per-member override already ship).
**One line**: make the built-in role templates **editable globally in Settings** and **overridable per-team on the team record**, resolved by a single precedence function — without ever mutating a running team's frozen instructions.

## Context (what already exists vs. the gap)

Role instructions are **already wired end-to-end** as of etapa 1:

- `packages/protocol/src/role-templates.ts` owns the three built-in pt-BR templates
  (`leadRoleTemplate` / `workerRoleTemplate` / `reviewerRoleTemplate`, collected in
  `builtinRoleTemplates: Record<TeamRole, string>`) **and** the pure `{{var}}` renderer
  `renderInstruction(template, vars)` (absent key → left untouched; present-but-undefined → `''`).
- `TeamManager.create` resolves, per member, `member.roleInstruction (verbatim) ?? renderInstruction(builtinRoleTemplates[role], vars)` and **freezes the result** on `TeamMemberInfo.renderedInstruction` (a respawn reuses that exact text — `entities.ts` L175-179).
- A **per-member verbatim override** already flows wizard → `team.create.roleInstruction` → daemon → `--append-system-prompt` (adapter-generic; shell ignores it).
- The wizard's `instructionFor(m)` pre-renders `builtinRoleTemplates[role]` to prefill its per-member editor.

**What is missing (= this etapa):** the built-in templates are **hard-coded constants**. There is no way to (a) edit the team-wide defaults once in Settings, or (b) override them for a single team. `teamRoleInstructions` / `roleTemplate` have **zero** matches in the repo — not scaffolded.

## Goal

Insert **two new template tiers** beneath the existing per-member override, resolved by one function:

```
per-member verbatim  >  per-team override  >  global (Settings)  >  built-in
   (exists, ROLE-04)        (ROLE-02)            (ROLE-01)         (exists)
        │                        └──────────── new template tiers ──────────┘
        └─ used as-is, no {{var}} render        all three rendered via renderInstruction
```

The proposal's "3 precedence levels" (per-team > global > built-in) is the **template tier**; the
pre-existing per-member verbatim override sits above it as the escape hatch. Injection is unchanged
(`--append-system-prompt`) — **no adapter change**.

## Requirements

| ID | Requirement |
|---|---|
| **ROLE-01** | `AppSettings` gains `roleInstructions: { lead?, worker?, reviewer? }` (all optional markdown strings), a new `RoleInstructionTemplatesSchema` with `.default({})` so every existing `settings.json` still parses. Empty/whitespace value for a role = "fall through to built-in". |
| **ROLE-02** | The per-team override is persisted on the team record: `TeamInfo.roleInstructions?: RoleInstructionTemplates` (optional), sourced from a new optional `roleInstructions` field on the `team.create` message, stored in `teams.json`. |
| **ROLE-03** | A pure precedence resolver `resolveRoleTemplate(role, perTeam?, global?)` returns the first **non-blank** of `perTeam[role]` → `global[role]` → `builtinRoleTemplates[role]`. Lives beside `renderInstruction` in `role-templates.ts`; unit-tested. |
| **ROLE-04** | **Frozen-render invariant preserved.** Resolution + `renderInstruction` happen **once, at `team.create`**; the result is persisted on `TeamMemberInfo.renderedInstruction` and reused verbatim on respawn. Editing a global or per-team template **never** rewrites a live team's instructions. The per-member verbatim override remains highest and is never re-rendered. |
| **ROLE-05** | Settings grows a **Teams / Role templates** section: three `Textarea`s (lead/worker/reviewer), each with the built-in template as `placeholder`, a per-template **reset-to-default**, and a hint listing the available `{{variables}}`. Mirrors `ContextIndicatorSection`'s `value`/`onChange` shape; persists via `onUpdateSettings({ roleInstructions })`. |
| **ROLE-06** | The wizard offers a **per-team override**: a collapsible "role templates for this team" editor (reusing the same presentational component as ROLE-05), prefilled/placeheld from the **effective global** template. Submitting sends `roleInstructions` on `team.create` (only when non-blank). The per-member default preview (`instructionFor`) now resolves through `resolveRoleTemplate(role, teamDraftOverride, settings.roleInstructions)` so it reflects what the member will actually launch with. |
| **ROLE-07** | The new `roleInstructions` default (`{}`) is added at **all three `AppSettings` sync points**: the schema (ROLE-01), `settings-manager.ts` `DEFAULT_SETTINGS`, and `App.tsx`'s `useState<AppSettings>` literal. |
| **ROLE-08** | All new user-facing copy has `en` **and** `pt-BR` keys (`settings.roleTemplates.*`, `teams.wizard.roleTemplates.*`) in `translations.ts`. Template TEXT stays pt-BR (matches the existing built-ins). |
| **ROLE-09** | Tests: (1) **unit** — `resolveRoleTemplate` precedence + blank-fallthrough (agent-host `__tests__`, importing from `@moide/protocol`); (2) **e2e** — a real-daemon thread proving a global template and a per-team override each reach `TeamMemberInfo.renderedInstruction`, and per-team wins over global. |
| **ROLE-10** *(optional)* | Mirror the resolved template **source** (`built-in` \| `global` \| `team` \| `member`) to a tmux `@role-source` user-option per member session, via the exact `set -p` path etapa 5 shipped for `@owns`. Visibility/debugging only; `TeamInfo` stays the truth. Skippable like COMP-08. |

## Non-goals (explicitly deferred)

- **No live re-render of running teams** when templates change — rejected, violates ROLE-04's frozen invariant. Template edits affect only teams created afterward.
- **No per-role adapter / maxParallelism** in the template bag (deferred, same as etapa 5's non-goals).
- **No new per-member editing** — the verbatim per-member override already ships; this etapa only changes the *default it prefills*.
- **No `{{var}}` expansion inside the per-member verbatim override** — it stays verbatim (the wizard already pre-renders it to concrete text).
- **No templating beyond `{{var}}`** — no conditionals/loops/partials.
- **No import/export or sharing** of templates.
- **No coupling with etapa 5 auto-composition** — composition produces `front`/`ownedPaths`; role templates are applied by `role`, orthogonally.

## Acceptance

- `pnpm -r typecheck` green across all four packages.
- New unit tests green; full `pnpm --filter @moide/agent-host test` stays green.
- Settings → Teams section edits persist and survive a daemon restart (round-trips through `settings.json`).
- e2e proves: global template text lands in a member's `renderedInstruction`; a per-team override for the same role wins; an existing team created before the edit is unchanged (frozen invariant).
- `proposal.md` roadmap row 6 flipped to implemented in the same commit series; the "Role instructions → Customization" note reconciled with the shipped shape (incl. the `nameSlug` variable the code actually injects).
