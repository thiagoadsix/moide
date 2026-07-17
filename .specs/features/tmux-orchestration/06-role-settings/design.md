# Etapa 6 · Role settings — design

Companion to [`spec.md`](./spec.md). Grounded in the current code (line refs are from this pass;
treat as "near here", re-confirm at edit time).

> Diagrams below are inline mermaid/ASCII. If you have the `mermaid-studio` skill installed,
> render §1 there for a richer SVG; otherwise the fenced block reads fine as-is. *(Recommendation
> shown once.)*

## 1. Where this sits

```
                       ┌──────────────── Settings (desktop) ────────────────┐
 AppSettings           │  RoleTemplatesSection  ── value/onChange ──►        │
 .roleInstructions ◄───┤     RoleTemplatesEditor (3 Textareas + reset)       │  onUpdateSettings
   {lead?,worker?,     └─────────────────────────────────────────────────────┘   → settings.json
    reviewer?}                                   ▲ shared presentational component
        │                                        │
        │                ┌──────────────── TeamWizard (desktop) ─────────────┐
        │  (global)      │  Collapsible "role templates for this team"        │
        │                │     RoleTemplatesEditor  ── teamOverrideDraft ──►  │  team.create
        │                │  instructionFor(m) = renderInstruction(            │   .roleInstructions
        │                │     resolveRoleTemplate(role, draft, global), vars)│        │
        │                └─────────────────────────────────────────────────────┘      │
        │                                                                              │
        ▼  (server reads settings)                                                     ▼ (per-team)
  server.ts  team.create handler ──►  TeamManager.create({ …, roleInstructions, globalRoleInstructions })
                                             │
                                             ▼  per member, ONCE:
        base = resolveRoleTemplate(role, opts.roleInstructions, opts.globalRoleInstructions)
        renderedInstruction = member.roleInstruction?.trim()          // per-member verbatim (highest)
                              ? member.roleInstruction
                              : renderInstruction(base, vars)          // per-team > global > built-in
                                             │
                                             ▼  FROZEN on TeamMemberInfo.renderedInstruction
                                   sessionManager.create({ roleInstruction }) ─► adapter --append-system-prompt
```

Everything above the freeze line is new plumbing; **the injection path below it is untouched**.

## 2. The precedence resolver (ROLE-03)

One pure function, next to `renderInstruction` in `packages/protocol/src/role-templates.ts`.
It resolves the **base template** (still full of `{{placeholders}}`) — rendering happens after, by
the existing `renderInstruction`.

```ts
import type { TeamRole, RoleInstructionTemplates } from './entities.js';

/** Resolve the base role template by precedence: a non-blank per-team override
 * wins over a non-blank global (Settings) template, which wins over the built-in.
 * Blank/whitespace at a tier falls through — it never blanks the instruction.
 * The chosen string is returned VERBATIM (untrimmed) to preserve template fidelity;
 * variable substitution is a separate step (`renderInstruction`). */
export function resolveRoleTemplate(
  role: TeamRole,
  perTeam?: RoleInstructionTemplates,
  global?: RoleInstructionTemplates,
): string {
  const teamVal = perTeam?.[role];
  if (teamVal && teamVal.trim()) return teamVal;
  const globalVal = global?.[role];
  if (globalVal && globalVal.trim()) return globalVal;
  return builtinRoleTemplates[role];
}
```

Full precedence, once the team-manager seam wraps it:

| Priority | Source | Rendered with `{{vars}}`? | Origin |
|---|---|---|---|
| 1 (highest) | `member.roleInstruction` (per-member verbatim) | **No** — used as-is | wizard per-member editor (exists) |
| 2 | `perTeam[role]` | Yes | `team.create.roleInstructions` (ROLE-02) |
| 3 | `global[role]` | Yes | `AppSettings.roleInstructions` (ROLE-01) |
| 4 (fallback) | `builtinRoleTemplates[role]` | Yes | `role-templates.ts` (exists) |

Why the per-member override is *not* re-rendered: the wizard prefills its editor with
**already-rendered** text (concrete team/branch/name), so a second `renderInstruction` pass would be
a no-op at best and would wrongly substitute any literal `{{…}}` the user typed. Keeping it verbatim
is the existing, correct behavior — this etapa does not touch it.

## 3. The shared shape (ROLE-01 / ROLE-02)

A single schema reused by settings, the team record, and the create message — defined in
`entities.ts` right after `TeamRoleSchema` (so both `AppSettingsSchema` and `TeamInfoSchema` can
reference it):

```ts
/** The three editable role templates. Each optional: absent/blank = fall through
 * to the next precedence tier (per-team → global → built-in). `.default({})` on
 * AppSettings keeps older settings.json parseable; `.optional()` on a team record
 * keeps older teams.json parseable. */
export const RoleInstructionTemplatesSchema = z.object({
  lead: z.string().optional(),
  worker: z.string().optional(),
  reviewer: z.string().optional(),
});
export type RoleInstructionTemplates = z.infer<typeof RoleInstructionTemplatesSchema>;
```

Placement of the field on each consumer:

- `AppSettingsSchema` (`entities.ts` ~L421, beside `teamComposition`): `roleInstructions: RoleInstructionTemplatesSchema.default({})`.
- `TeamInfoSchema` (`entities.ts` ~L255, after `gates`): `roleInstructions: RoleInstructionTemplatesSchema.optional()`.
- `team.create` message (`messages/client.ts` ~L187, after the `members` array): `roleInstructions: RoleInstructionTemplatesSchema.optional()`.

The barrel (`protocol/src/index.ts`) is `export *` over `entities.js` + `role-templates.js`, so the
new schema, type, and `resolveRoleTemplate` are exported **automatically** — no barrel edit.

## 4. The end-to-end thread (what carries `roleInstructions`)

| Hop | File | Change |
|---|---|---|
| Global source | `entities.ts` `AppSettingsSchema` | + `roleInstructions` (ROLE-01) |
| Global default (daemon) | `settings-manager.ts` `DEFAULT_SETTINGS` | + `roleInstructions: {}` (ROLE-07) |
| Global default (UI) | `App.tsx` `useState<AppSettings>` literal ~L277 | + `roleInstructions: {}` (ROLE-07) |
| Global editor | `SettingsPanel/RoleTemplatesSection.tsx` (new) | reads/writes `settings.roleInstructions` |
| Per-team source | `messages/client.ts` `team.create` | + `roleInstructions?` (ROLE-02) |
| Per-team editor | `TeamWizard.tsx` collapsible | drafts `teamOverride`, sends it (ROLE-06) |
| Server compose | `server.ts` `team.create` handler | passes `roleInstructions: msg.roleInstructions` **+** `globalRoleInstructions: settingsManager.get().roleInstructions` into `create` |
| Resolution + freeze | `team-manager.ts` create seam ~L224-234 | `resolveRoleTemplate(...)` as `renderInstruction` base; store override on record ~L199-210 |
| Record | `entities.ts` `TeamInfoSchema` | + `roleInstructions?` (ROLE-02), persisted in `teams.json` |
| Launch | `session-manager.ts` → adapter | **unchanged** (`renderedInstruction` still frozen text) |

Note the asymmetry: the **global** templates reach `create()` from `settingsManager` (server is the
settings-aware composition point — same pattern etapa 5 used to pass `maxWorkers` into `suggestTeam`),
while the **per-team** override rides the `team.create` message. `TeamManager` gains no
`settingsManager` dependency; both arrive as `create()` opts.

## 5. Server + daemon wiring

`server.ts` `team.create` handler (same `handle(...)` scope that already reads
`settingsManager.get()` for `teamComposition.maxWorkers`):

```ts
const team = await teamManager.create({
  …,
  members: msg.members,
  roleInstructions: msg.roleInstructions,                        // per-team (may be undefined)
  globalRoleInstructions: settingsManager.get().roleInstructions, // Settings tier
});
```

`TeamManager.create` opts gain two optional fields; the record literal (~L199-210) stores the
per-team override; the resolution seam (~L224-234) becomes:

```ts
const base = resolveRoleTemplate(member.role, opts.roleInstructions, opts.globalRoleInstructions);
const renderedInstruction = member.roleInstruction?.trim()
  ? member.roleInstruction
  : renderInstruction(base, { team: name, workspace: workspace.worktreePath, branch,
      name: memberName, nameSlug: memberSlug, front: member.front, ownedPaths: member.ownedPaths ?? '' });
```

`resolveRoleTemplate` is imported through the daemon's re-export barrel
(`agent-host/src/lib/role-templates.ts`, which today re-exports `builtinRoleTemplates` +
`renderInstruction` from `@moide/protocol`) — add it to that re-export list so the import site in
`team-manager.ts` doesn't reach into `@moide/protocol` directly (keeps the existing convention).

**Respawn / reconcile:** untouched. A respawn reads `member.renderedInstruction` (frozen); it never
re-resolves, so it needs neither the global nor the per-team templates. This is why editing templates
can't disturb a live team (ROLE-04) and why the server injects templates **only** at `team.create`.

## 6. Desktop UI

### 6a. Shared editor — `RoleTemplatesEditor` (new, presentational)

```ts
interface RoleTemplatesEditorProps {
  value: RoleInstructionTemplates;
  onChange(next: RoleInstructionTemplates): void;
  /** Placeholder + reset target per role — built-ins in Settings, effective-global in the wizard. */
  baseTemplates: Record<TeamRole, string>;
}
```

Three rows (lead/worker/reviewer): a label, a `Textarea` (`ui/textarea.tsx`, monospace, `min-h`),
`value={value[role] ?? ''}`, `placeholder={baseTemplates[role]}`, `onChange` → `{ ...value, [role]:
text.trim() ? text : undefined }` (blank clears the override), plus a **reset** button (clear to
`undefined`) shown only when `value[role]` is set — mirrors the per-member editor's reset. A hint
line lists the variables: `{{team}} {{workspace}} {{branch}} {{name}} {{nameSlug}} {{front}}
{{ownedPaths}}` (note `nameSlug` — the 7th variable the renderer actually injects, beyond the six the
proposal listed).

### 6b. Settings section — `RoleTemplatesSection` (ROLE-05)

Thin wrapper: `<RoleTemplatesEditor value={settings.roleInstructions} baseTemplates={builtinRoleTemplates}
onChange={onChange} />`. Wired in `SettingsPanel.tsx` exactly like `ContextIndicatorSection`:

- add `'roleTemplates'` to `type BuiltinSection` (L20) and a `{ id: 'roleTemplates', icon: Users }`
  entry to `BUILTIN_SECTIONS` (L22-27; import `Users` from lucide-react);
- render block: `{section === 'roleTemplates' ? <RoleTemplatesSection value={settings.roleInstructions}
  onChange={(roleInstructions) => onUpdateSettings({ roleInstructions })} /> : null}`.

(`maxWorkers` stays where it is in the General section — moving it is out of scope.)

### 6c. Wizard per-team override (ROLE-06)

`TeamWizard` already receives `settings` (App.tsx L1172) and imports `Collapsible` (L41). Add:

- wizard-local state `teamRoleOverrides: RoleInstructionTemplates` (default `{}`);
- a `Collapsible` "modelos de papel deste time" hosting `<RoleTemplatesEditor value={teamRoleOverrides}
  baseTemplates={effectiveGlobal} onChange={setTeamRoleOverrides} />`, where `effectiveGlobal[role] =
  resolveRoleTemplate(role, undefined, settings.roleInstructions)` (global ?? built-in) — so the
  placeholder shows what this team would otherwise get;
- `instructionFor(m)` base changes from `builtinRoleTemplates[m.role]` to
  `resolveRoleTemplate(m.role, teamRoleOverrides, settings.roleInstructions)`, so the per-member
  default preview reflects the full precedence;
- on submit, include `roleInstructions` in the `team.create` payload **only if any field is
  non-blank** (via App.tsx's `createTeam`, which builds the frame — add the passthrough there).

## 7. Optional: tmux `@role-source` mirror (ROLE-10)

Purely for observability, reusing etapa 5's `@owns` mechanism verbatim. The wiki (Advanced-Use →
User options, cloned this pass) confirms: user options are **arbitrary strings with no length/char
restriction**, set per-pane with `set -p @foo '<val>'` and read back via `show-options -pv @foo` or
the `#{@foo}` format. So, at member spawn, tag the session with the resolved source:

```
tmux set -p -t <pane> @role-source '<built-in|global|team|member>'
```

reusing the same `tags` bag the create seam already writes (`role`, `member`, `owns` at
`team-manager.ts` L246-251 → `session-manager.ts` L151 `Record<string,string>`). It survives respawn
+ daemon restart like `@owns`. `TeamInfo` remains the source of truth; this is a debugging aid. Skip
freely if the wave is tight — same optionality as COMP-08.

## 8. Tests (ROLE-09)

- **Unit** (`agent-host/src/lib/__tests__/resolve-role-template.test.ts`, importing from
  `@moide/protocol` — protocol has no runner, agent-host does): per-team wins over global wins over
  built-in; blank/whitespace at a tier falls through; unknown/absent bag → built-in; verbatim
  fidelity (non-blank value returned untrimmed).
- **e2e** (`agent-host/scripts/role-templates-e2e.mjs`, sibling of `compose-e2e.mjs`): against a real
  daemon — (1) `settings.update` a global `worker` template → `team.create` → assert the worker
  member's `renderedInstruction` contains the custom text; (2) `team.create` with a per-team
  `roleInstructions.worker` → assert it **wins** over the global; (3) a team created **before** the
  edit is re-read and its `renderedInstruction` is unchanged (frozen invariant, ROLE-04). Add
  `"role-templates-e2e": "tsx scripts/role-templates-e2e.mjs"` to `agent-host/package.json`.
  *Degradation clause (like etapa 5's deferred reviewer-diff capture): if the e2e's settings/create
  round-trip proves too heavy in the wave, ship (1)+(2) as a team-manager-level unit and defer (3)'s
  live-restart assertion, logging the gap in `tasks.md` — the unit resolver test + the frozen field's
  existing TEAM-08 coverage are the floor.*

## 9. Open decisions (resolved)

- **D1 — object vs record for the bag.** Object with three optional fields (not
  `z.record(TeamRoleSchema, …)`): explicit, and a user commonly customizes one role — optionals model
  "unset" cleanly.
- **D2 — blank = fall-through, not "empty instruction".** `''`/whitespace at a tier is treated as
  "unset" (mirrors `member.roleInstruction?.trim()` and the wizard's `instruction: null`). A user who
  truly wants a blank instruction is not a real case; falling through to the built-in is the safe
  default.
- **D3 — global templates reach the daemon via `create()` opts, not a `settingsManager` dep on
  `TeamManager`.** Keeps the manager settings-agnostic; the server stays the single settings-aware
  composition point (consistent with `maxWorkers`).
- **D4 — store the per-team override on the record even though members freeze their rendered text.**
  Roadmap requires it; enables auditing ("this team ran custom templates") and a future recompose,
  without ever driving a live re-render (ROLE-04).
- **D5 — reuse one `RoleTemplatesEditor` for both Settings and the wizard.** DRY; guarantees the two
  surfaces behave identically. The only difference is `baseTemplates` (built-ins vs effective-global).
- **D6 — `nameSlug` is a real 7th variable.** The renderer injects it (drives gate marker filenames);
  the variable hint and docs list it, correcting the proposal's six-variable note.
