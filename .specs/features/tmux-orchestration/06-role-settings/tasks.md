# Etapa 6 · Role settings — tasks

**Status**: ✅ Implemented 2026-07-17 — T1–T12 done (T1+T4 bundled → 11 commits). 4/4 typecheck + 60 unit + role-templates-e2e + compose-e2e + coord-e2e green. See [`spec.md`](./spec.md) · [`design.md`](./design.md).
**Depends on**: etapa 1 (templates + per-member override shipped).

## How to execute (parallel-wave protocol)

Same protocol etapas 4b/5 used successfully:

- Tasks are grouped into **file-exclusive waves** — no two tasks in a wave touch the same file.
- Each wave's tasks run as **parallel subagents**. A subagent **edits + self-reviews + REPORTS** its
  diff; it does **not** commit and does **not** run repo-wide gates (avoids index/typecheck races).
- After each wave the **orchestrator** runs the authoritative gate (`pnpm -r typecheck`, plus
  `pnpm --filter @moide/agent-host test` once T10 lands) and **commits per task** (conventional
  commits, explicit paths, no Claude trailer — the Orca hook appends `Co-authored-by`).
- Comment hook (`.claude/hooks/check-comments.mjs`) blocks non-JSDoc comments in `.ts/.tsx` under
  `apps/`|`packages/`. Keep JSDoc-only; `.mjs` scripts are out of scope.

**Reminder — three `AppSettings` sync points** (a new field must land in all three or typecheck
fails): the schema (T1), `settings-manager.ts` `DEFAULT_SETTINGS` (T4), `App.tsx` `useState`
literal (T4). Etapa 5 hit exactly this twice.

## Parallel wave map

| Wave | Parallel | Tasks | Rationale |
|---|---|---|---|
| 1 | ∥2 | **T1** entities · **T9** i18n | T1 is the type gate for almost everything; T9 is standalone copy |
| 2 | ∥3 | **T2** resolver · **T3** client msg · **T4** defaults sync | all need only T1's schema/type; disjoint files |
| 3 | ∥3 | **T5** daemon seam · **T7** settings UI · **T10** unit test | need T2's `resolveRoleTemplate`; disjoint (agent-host / SettingsPanel / test) |
| 4 | ∥2 | **T6** server wiring · **T8** wizard | T6 needs T5's create-opts shape; T8 needs T2 + T7's editor; disjoint (server.ts / TeamWizard+App) |
| 5 | ∥2 | **T11** e2e · **T12** proposal docs | need the daemon thread (T6) live |

---

## T1 — `RoleInstructionTemplates` schema + AppSettings/TeamInfo fields
- **What**: Define the reusable 3-template schema; add it to `AppSettings` (global tier) and
  `TeamInfo` (per-team override, persisted).
- **Where**: `packages/protocol/src/entities.ts` — new `RoleInstructionTemplatesSchema` right after
  `TeamRoleSchema` (before `TeamMemberInfoSchema` ~L154); `roleInstructions: …default({})` in
  `AppSettingsSchema` (~L421, beside `teamComposition`); `roleInstructions: …optional()` in
  `TeamInfoSchema` (~L255, after `gates`).
- **Depends on**: —
- **Reuses**: `TeamRoleSchema`; the `.default(...)`/`.optional()` back-compat pattern of every peer
  field (`teamComposition`, `gates`, `contextIndicator`).
- **Requirement**: ROLE-01, ROLE-02.
- **Done when**: `AppSettings['roleInstructions']` and `TeamInfo['roleInstructions']` typecheck;
  a `settings.json`/`teams.json` written without the field still parses (`.default({})` / optional).
- **Gate**: `pnpm --filter @moide/protocol typecheck`.
- **Verify**: JSDoc explains blank = fall-through + the back-compat reason (match neighbors' voice).

## T2 — `resolveRoleTemplate` precedence resolver
- **What**: Pure resolver returning the first non-blank of per-team → global → built-in, verbatim.
- **Where**: `packages/protocol/src/role-templates.ts`, after `renderInstruction` (~L61); import
  `RoleInstructionTemplates` type from `./entities.js` (file already imports `TeamRole` from there).
- **Depends on**: T1 (the type).
- **Reuses**: `builtinRoleTemplates`.
- **Requirement**: ROLE-03.
- **Done when**: signature `resolveRoleTemplate(role, perTeam?, global?): string`; blank/whitespace at
  a tier falls through; chosen value returned untrimmed (fidelity). Exported automatically via the
  `export *` barrel — **no `index.ts` edit**.
- **Gate**: `pnpm --filter @moide/protocol typecheck`.
- **Verify**: JSDoc states the blank-fallthrough + verbatim-return contract (design §2).

## T3 — `team.create.roleInstructions` (per-team override on the message)
- **What**: Add the optional team-level override field to the create message.
- **Where**: `packages/protocol/src/messages/client.ts` — `roleInstructions:
  RoleInstructionTemplatesSchema.optional()` on the `team.create` object, after the `members` array
  (~L187).
- **Depends on**: T1.
- **Reuses**: the per-member `roleInstruction?`/`ownedPaths?` optionals right above it (same file).
- **Requirement**: ROLE-02.
- **Done when**: `parseClientMessage` accepts a `team.create` with or without `roleInstructions`.
- **Gate**: `pnpm --filter @moide/protocol typecheck`.
- **Verify**: JSDoc distinguishes this **team-level** bag from the existing **per-member** verbatim
  `roleInstruction`.

## T4 — Defaults sync (settings-manager + App.tsx literal)
- **What**: Add `roleInstructions: {}` to both explicit `AppSettings` default literals.
- **Where**: `packages/agent-host/src/managers/settings-manager.ts` `DEFAULT_SETTINGS` (~L23, after
  `teamComposition`); `apps/desktop/src/App.tsx` `useState<AppSettings>` literal (~L277, after
  `teamComposition`).
- **Depends on**: T1.
- **Reuses**: the exact spot both files already list `teamComposition`.
- **Requirement**: ROLE-07.
- **Done when**: both packages typecheck (the schema `.default({})` covers *parsing*; these literals
  are *type-checked* and must carry the field).
- **Gate**: `pnpm --filter @moide/agent-host typecheck` + `pnpm --filter @moide/desktop typecheck`.
- **Verify**: no other default-settings literal exists (grep `worktreeSetup:` → these two only).

## T5 — Daemon resolution seam + re-export
- **What**: Resolve base via precedence at create; store the per-team override on the record; expose
  `resolveRoleTemplate` through the daemon's re-export.
- **Where**: `packages/agent-host/src/lib/role-templates.ts` — add `resolveRoleTemplate` (and the
  `RoleInstructionTemplates` type) to the re-export list. `packages/agent-host/src/managers/team-manager.ts`
  — create `opts` gains `roleInstructions?` + `globalRoleInstructions?` (~L106-118); record literal
  stores `roleInstructions: opts.roleInstructions` (~L199-210); seam (~L224-234) sets
  `base = resolveRoleTemplate(member.role, opts.roleInstructions, opts.globalRoleInstructions)` and
  passes it as the `renderInstruction` base (per-member verbatim branch **unchanged**).
- **Depends on**: T1, T2.
- **Reuses**: existing `renderInstruction` call + the frozen-`renderedInstruction` write; the re-export
  file's existing `builtinRoleTemplates`/`renderInstruction` line.
- **Requirement**: ROLE-03, ROLE-04.
- **Done when**: a member with no per-member override and a matching global/per-team template launches
  with the resolved+rendered text; `renderedInstruction` is still written once and frozen; respawn
  path untouched.
- **Gate**: `pnpm --filter @moide/agent-host typecheck`.
- **Verify**: the per-member verbatim branch still wins (read the seam); import comes via the lib
  re-export, not a direct `@moide/protocol` reach in team-manager.

## T6 — Server passes per-team + global into create
- **What**: The `team.create` handler forwards the message override **and** the current global
  templates.
- **Where**: `packages/agent-host/src/server.ts` `team.create` handler — add `roleInstructions:
  msg.roleInstructions` and `globalRoleInstructions: settingsManager.get().roleInstructions` to the
  `teamManager.create({...})` call.
- **Depends on**: T3 (message field), T5 (create-opts shape).
- **Reuses**: the same `settingsManager.get()` the handler scope already uses for
  `teamComposition.maxWorkers` (etapa 5).
- **Requirement**: ROLE-01→ROLE-04 thread.
- **Done when**: create receives both tiers; a team created with no override still resolves
  global→built-in.
- **Gate**: `pnpm --filter @moide/agent-host typecheck`.
- **Verify**: templates are injected **only** here (not on any respawn/reconcile path).

## T7 — Settings UI: shared editor + Role templates section
- **What**: Build the reusable `RoleTemplatesEditor` and the `RoleTemplatesSection`; wire it into
  `SettingsPanel` as a new nav section.
- **Where**: new `apps/desktop/src/components/SettingsPanel/RoleTemplatesEditor.tsx` +
  `RoleTemplatesSection.tsx`; edit `SettingsPanel.tsx` (`BuiltinSection` L20 + `BUILTIN_SECTIONS`
  L22-27 with a `Users` lucide icon + the `{section === 'roleTemplates' ? … : null}` render ~L262).
- **Depends on**: T1 (type). (Does **not** need T2 — placeholders use `builtinRoleTemplates`.)
- **Reuses**: `ContextIndicatorSection` as the `value`/`onChange` template; `ui/textarea.tsx`;
  `builtinRoleTemplates` from `@moide/protocol`; `styles.ts` (`rowLabelClass`/`rowHintClass`); the
  per-member editor's reset-button idiom.
- **Requirement**: ROLE-05 (+ ROLE-06's shared component).
- **Done when**: three Textareas render with built-in placeholders; edits persist via
  `onUpdateSettings({ roleInstructions })`; per-role reset clears to `undefined`; a `{{var}}` hint is
  shown; new section appears in the nav.
- **Gate**: `pnpm --filter @moide/desktop typecheck`.
- **Verify**: `RoleTemplatesEditor` is presentational (`value`/`onChange`/`baseTemplates` only) so the
  wizard (T8) can reuse it; blank Textarea → `undefined` (not `''`) in the emitted bag.

## T8 — Wizard per-team override + resolved per-member default
- **What**: Add a collapsible per-team template editor; resolve the per-member default preview through
  the full precedence; send `roleInstructions` on create.
- **Where**: `apps/desktop/src/components/teams/TeamWizard.tsx` — new `teamRoleOverrides` state; a
  `Collapsible` hosting `<RoleTemplatesEditor baseTemplates={effectiveGlobal} …>`; change
  `instructionFor` base (~L477) from `builtinRoleTemplates[m.role]` to `resolveRoleTemplate(m.role,
  teamRoleOverrides, settings.roleInstructions)`; include `roleInstructions` in the submit payload
  when non-blank. `apps/desktop/src/App.tsx` — `createTeam` adds the `roleInstructions` passthrough to
  the `team.create` frame.
- **Depends on**: T2 (`resolveRoleTemplate`), T7 (`RoleTemplatesEditor`).
- **Reuses**: `Collapsible` (already imported L41); `settings` (already a prop, L1172); the existing
  `instructionFor`/submit plumbing.
- **Requirement**: ROLE-06.
- **Done when**: opening the collapsible and editing a role sets the per-team override; the per-member
  editor's default reflects team→global→built-in; created team's `TeamInfo.roleInstructions` carries
  the override; nothing sent when all blank.
- **Gate**: `pnpm --filter @moide/desktop typecheck`.
- **Verify**: `effectiveGlobal[role] = resolveRoleTemplate(role, undefined, settings.roleInstructions)`
  (placeholder shows the would-be default); App.tsx `createTeam` edit is a *different region* than the
  T4 default literal (no conflict).

## T9 — i18n keys (en + pt-BR)
- **What**: Add all new copy in both locales.
- **Where**: `apps/desktop/src/i18n/translations.ts` — `settings.roleTemplates.*` (section label,
  lead/worker/reviewer labels, variable hint, reset) and `teams.wizard.roleTemplates.*` (collapsible
  label/hint) in both `en` and `ptBR`.
- **Depends on**: — (missing `t()` keys don't fail typecheck; add early to avoid churn).
- **Reuses**: the flat dotted-key convention (`settings.teamComposition.maxWorkers.*`,
  `teams.wizard.member.instruction.*`) with `{{var}}` interpolation.
- **Requirement**: ROLE-08.
- **Done when**: every `t('…')` the T7/T8 UI calls has an `en` and a `pt-BR` entry; template-facing
  copy is pt-BR.
- **Gate**: `pnpm --filter @moide/desktop typecheck`.
- **Verify**: key parity — every `settings.roleTemplates.*`/`teams.wizard.roleTemplates.*` key present
  in **both** locale objects.

## T10 — Unit test: `resolveRoleTemplate`
- **What**: Cover the precedence + fall-through contract.
- **Where**: `packages/agent-host/src/lib/__tests__/resolve-role-template.test.ts` (protocol has no
  runner; import `resolveRoleTemplate`/`builtinRoleTemplates` from `@moide/protocol`).
- **Depends on**: T2.
- **Reuses**: the vitest setup + style of `compose-tasks.test.ts` in the same folder.
- **Requirement**: ROLE-09.
- **Done when**: cases — per-team wins over global wins over built-in; blank/whitespace at a tier falls
  through; absent bag → built-in; non-blank returned untrimmed; each role resolves independently.
- **Gate**: `pnpm --filter @moide/agent-host test`.
- **Verify**: all green; existing suites unaffected.

## T11 — e2e: `role-templates-e2e.mjs`
- **What**: Prove the full thread against a real daemon.
- **Where**: new `packages/agent-host/scripts/role-templates-e2e.mjs` (sibling of `compose-e2e.mjs`);
  add `"role-templates-e2e": "tsx scripts/role-templates-e2e.mjs"` to `package.json` scripts.
- **Depends on**: T6.
- **Reuses**: `compose-e2e.mjs`'s harness (daemon connect, `settings.update`, `team.create`, member
  assertions) — keep it byte-parallel where possible.
- **Requirement**: ROLE-09.
- **Done when**: (1) global `worker` template → member `renderedInstruction` contains it; (2) per-team
  `roleInstructions.worker` **wins** over global; (3) a team created before the edit re-reads
  unchanged (frozen invariant).
- **Gate**: run it; expect ALL PASS. Keep `coord-e2e`/`compose-e2e` green (unchanged).
- **Verify**: **Degradation clause** — if the settings/create round-trip proves too heavy in-wave,
  ship (1)+(2) as a team-manager unit and defer (3)'s live-restart assertion, logging the gap **here**
  in tasks.md (do not silently drop it). The T10 resolver unit + the frozen field's TEAM-08 coverage
  are the floor.

## T12 — proposal.md docs
- **What**: Flip the roadmap + reconcile the Customization note with the shipped shape.
- **Where**: `.specs/features/tmux-orchestration/proposal.md` — roadmap row 6 status →
  "✅ Implemented 2026-07-17 — …"; the "Role instructions → Customization, 3 precedence levels" note
  updated to the resolved shape (per-member verbatim above the 3 template tiers; the `nameSlug`
  variable added to the list; global lives in `AppSettings.roleInstructions`, per-team on
  `TeamInfo.roleInstructions`).
- **Depends on**: T1-T11 landed.
- **Reuses**: the etapa-5 row's phrasing as a template.
- **Requirement**: proposal is SOURCE OF TRUTH (kept current same-commit).
- **Done when**: row 6 shows implemented with the gate summary; the Customization paragraph matches
  the code (no stale six-variable claim, no "teamRoleInstructions" name — the field is
  `roleInstructions`).
- **Gate**: none (docs).
- **Verify**: variable list = `{{team}} {{workspace}} {{branch}} {{name}} {{nameSlug}} {{front}} {{ownedPaths}}`.

---

## Requirement → task traceability

| Requirement | Tasks |
|---|---|
| ROLE-01 global templates in AppSettings | T1, T4, T7 |
| ROLE-02 per-team override on record + message | T1, T3, T5, T8 |
| ROLE-03 `resolveRoleTemplate` resolver | T2, T5 |
| ROLE-04 frozen-render invariant preserved | T5, T6, T11(3) |
| ROLE-05 Settings UI section | T7, T9 |
| ROLE-06 wizard per-team override + resolved default | T8, T7, T9 |
| ROLE-07 defaults sync (3 points) | T1, T4 |
| ROLE-08 i18n en + pt-BR | T9 |
| ROLE-09 tests (unit + e2e) | T10, T11 |
| ROLE-10 optional tmux `@role-source` | *(unassigned — optional; fold into T5 if taken)* |

## Final certification checklist (orchestrator, after all waves)

- [x] `pnpm -r typecheck` — 4/4 packages green.
- [x] `pnpm --filter @moide/agent-host test` — 60 tests green (5 files), incl. the 8 resolver-unit cases.
- [x] `role-templates-e2e` ALL PASS (no degradation needed — all 3 checks incl. the frozen invariant passed on a real daemon).
- [x] `compose-e2e` + `coord-e2e` still green (no regression in the create/thread paths).
- [x] Settings → Teams section round-trips through `settings.json` — the e2e exercised `settings.update` → daemon read at `team.create`; persistence/restart rides the shared `SettingsManager` path (schema `.default({})`).
- [x] proposal.md row 6 implemented, Customization note reconciled.
- [x] Per-task commits (conventional, explicit paths, no Claude trailer): `3b063d6` `18bdc55` `7a11f1c` `6375a06` `29f7f41` `53852fe` `722eb0a` `59c7ed6` `3113f2d` `e4f33a6` `a678f90`.
