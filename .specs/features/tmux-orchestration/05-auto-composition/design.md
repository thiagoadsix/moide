# Auto-composition Design (etapa 5 de tmux-orchestration)

**Spec**: `./spec.md` · **Tasks**: `./tasks.md`
**Grounded against shipped code** (file:line verified this pass, not pre-shipping guesses):
`team-suggest.ts`, `team-manager.ts:106-308`, `entities.ts` (`TeamMemberInfo`, `AppSettings`), `messages/{client,server}.ts`, `TeamWizard.tsx:308-465`, `gate-manager.ts` (`buildReviewerMessage`, 4b), `role-templates.ts` (`{{ownedPaths}}`).

---

## 1. Shape of the change

Etapa 5 is a **producer** bolted onto a shipped **planner**, plus one **thread** pulled end-to-end.

```
                         ┌───────────────────────── team.suggest (wire, unchanged name) ────────────────────────┐
                         │                                                                                       │
   context[] ──▶ suggestTeam()  ── ROUTER ──┬── single tasks.md, parses? ──▶ composeFromTasks()  [NEW, pure lib] │
   (COMP-05)                                │                                    │ no spawn, instant             │
                                            │                                    ▼                              │
                                            └── else / null ──────▶ runStreaming()  [SHIPPED planner]            │
                                                                        (now also emits ownedPaths)             │
                         └──────────────▶ TeamPlan { workers:[{name,front,ownedPaths?,rationale?,taskRefs?}],    │
                                                      lead, reviewer, source, notes? }   [additive, COMP-03]     │
                                                                        │
   team.suggestion ◀────────────────────────────────────────────────────┘
        │
   Wizard applies → MemberDraft.ownedPaths (editable) ──▶ team.create members[].ownedPaths  [COMP-02]
        │                                                              │
        ▼                                                              ▼
   instructionFor(ownedPaths)                        TeamManager.create → TeamMemberInfo.ownedPaths
   (COMP-06 AC4)                                          + renderInstruction({ ownedPaths })
                                                                       │
                                                                       ▼
                                              gate-manager buildReviewerMessage  [4b HARD-05, UNCHANGED]
                                                   m.ownedPaths?.trim() ? `git diff -- <paths>` : whole-diff
                                                                       ▲
                                                       ── the seam 4b staged, now fed (COMP-02 AC3) ──
```

**Design stance:** additive everywhere. No wire type is replaced, no shipped test is rewritten, and 4b's reviewer code is not touched — it simply starts receiving non-empty `ownedPaths`.

---

## 2. The deterministic tier — `lib/compose-tasks.ts` (COMP-01)

A pure, synchronous lib: `string (tasks.md contents) → TeamPlan | null`. No fs, no spawn (the caller reads the file; the lib parses text — keeps it trivially unit-testable).

### 2.1 Grammar (tolerant, line-oriented)

Parses the tlc shape this repo actually uses (canonical: `04b/tasks.md`). One pass, regex-per-line, resilient to prose:

```
### T3: <title>  [P]?        →  task id "T3", parallel = /\[P\]/ on the heading line
**Where**: `a/b.ts`, `c/**`  →  ownedPaths = every backtick-wrapped token on the line
**Depends on**: T1, T9       →  deps = /T\d+/g   (E4, "none", "—" ignored)
```

- Task boundary = a heading matching `/^#{1,4}\s*(T\d+)\b[:\s—-]/`. Everything until the next task heading is that task's block.
- `Where` / `Depends on` matched case-insensitively as `**<label>**:` lines within the block. Missing `Where` ⇒ the task owns nothing (counts toward the confidence gate, never invents a path).
- Paths are normalized to a **coarsest owning key** for grouping (below), but the *raw* paths are preserved for `ownedPaths` output.

### 2.2 Ownership granularity — `ownerKey(path)`

The proposal splits by **area**, not exact file ("owns `agent-host/**` because nothing else touches it") — because real tlc tasks routinely share a file (04b: T4/T5/T9 all edit `gate-manager.ts`). So group by the coarsest prefix that still separates:

```
ownerKey('packages/agent-host/src/lib/gates.ts')  → 'packages/agent-host'
ownerKey('apps/desktop/src/components/X.tsx')      → 'apps/desktop'
ownerKey('packages/protocol/src/entities.ts')      → 'packages/protocol'
```

Rule: first two path segments for `packages/*` and `apps/*`; else the first segment. A future refinement can deepen the key when two fronts share a top area but disjoint subtrees — start coarse (fewer false splits), the confidence gate + planner fallback catch the rest.

### 2.3 Fronts = disjoint ownership components

1. For each task, `keys = { ownerKey(p) for p in Where }`.
2. Build a graph over tasks: edge if they **share any ownerKey**. Connected components = candidate fronts.
3. **Lead-root extraction (COMP-01 AC3):** a task whose ownerKey appears in ≥2 *other* components' tasks, OR a task that ≥2 components transitively `Depends on`, is pulled out as **lead-owned**. Its keys are removed from worker fronts; remaining fronts recomputed. (The shared `protocol` root pattern.)
4. Each surviving component → a worker front:
   - `ownedPaths` = space-joined union of the component's raw `Where` paths (dedup, stable order).
   - `taskRefs` = sorted task ids.
   - `name` = `slugBranch` of a label derived from the dominant ownerKey (`agent-host`, `desktop`) or the first task id.
   - `rationale` = `` `owns ${dominantKey} (${taskRefs.join('–')}); disjoint from other fronts` ``.
5. **Confidence gate (COMP-01 AC4):** return `null` if `< 2` tasks carry parseable `Where`, OR the result is a single indivisible component with no lead-root. Never emit `< 2` fronts as a "deterministic win" — a monolith is the planner's problem (or a lead-only team).

### 2.4 Cap application (COMP-04 AC2)

If `fronts.length > maxWorkers`: repeatedly merge the two smallest fronts (by `taskRefs` count) — union `ownedPaths`/`taskRefs`, rationale becomes `` `merged: ${a.rationale} + ${b.rationale}` `` — until `length === maxWorkers`. Deterministic, order-stable, explainable.

### 2.5 Output

Returns the same `TeamPlan` the planner returns (§3), with `source: 'deterministic'`, `lead` = a briefing naming the fronts + any lead-owned root, `reviewer` = a checklist naming each front's `taskRefs`/paths. Because both tiers return the same shape, the router, wire, and wizard are tier-blind.

---

## 3. Additive plan shape (COMP-03)

### 3.1 Daemon-internal (`team-suggest.ts`)

```ts
/** One worker front. `ownedPaths` (space-separated, matching TeamMemberInfo)
 * + provenance are optional so the planner's tolerant parse can drop them. */
const WorkerSchema = z.object({
  name: z.string().min(1),
  front: z.string().min(1),
  ownedPaths: z.string().optional().catch(undefined),
  rationale: z.string().optional().catch(undefined),
  taskRefs: z.array(z.string()).optional().catch(undefined),
});

export interface TeamPlan {
  workers: z.infer<typeof WorkerSchema>[];
  lead: string;
  reviewer: string;
  source: 'deterministic' | 'planner';
  notes?: string;
}
```

`TeamSuggestion` is renamed `TeamPlan` internally (the wire keeps `team.suggestion`); a type alias avoids churn in importers if any. `SuggestionShapeSchema.workers` stays `z.array(z.unknown()).catch([])` — the per-worker salvage in `parseSuggestion` upgrades to `WorkerSchema` (already the pattern) and now carries the optional fields through.

### 3.2 Wire (`messages/server.ts` — `team.suggestion`)

```ts
z.object({
  type: z.literal('team.suggestion'),
  requestId: z.string(),
  workers: z.array(z.object({
    name: z.string(),
    front: z.string(),
    ownedPaths: z.string().optional(),
    rationale: z.string().optional(),
    taskRefs: z.array(z.string()).optional(),
  })),
  lead: z.string(),
  reviewer: z.string(),
  source: z.enum(['deterministic', 'planner']).default('planner'),
}),
```

`.default('planner')` keeps any in-flight/older client parse safe. `team.suggest.progress` `kind` gains a documented `'deterministic'` value (a string already — no schema change, just the doc comment listing the new slug).

### 3.3 Planner prompt (`buildPrompt`)

Add `ownedPaths` to the requested JSON and one rule line — the model already names files in each `front`, so this asks it to also list them explicitly:

```
{"workers":[{"name":"…","front":"…","ownedPaths":"space-separated files/globs this worker owns and no other worker touches"}], "lead":"…","reviewer":"…"}
```

Bound `1..${maxWorkers}` instead of `1-6`. Rule: "ownedPaths across workers must be disjoint."

---

## 4. The end-to-end `ownedPaths` thread (COMP-02)

Each hop is a small, verified edit:

| # | File:line (shipped) | Change |
|---|---|---|
| 1 | `messages/server.ts` `team.suggestion` | + `ownedPaths?`/`rationale?`/`taskRefs?`/`source` (§3.2) |
| 2 | `server.ts:380-384` handler | forward `suggestion.workers` verbatim (already spreads) + `source` |
| 3 | `TeamWizard.tsx` `MemberDraft` type (~:100-107) | + `ownedPaths: string` (default `''`) |
| 4 | `TeamWizard.tsx:321-340` apply-suggestion | set `ownedPaths: w.ownedPaths ?? ''` on each mapped worker; stash `rationale`/`taskRefs`/`source` for display (COMP-06) |
| 5 | `TeamWizard.tsx:464` `instructionFor` | `ownedPaths: m.ownedPaths` (was `''`) |
| 6 | `TeamWizard.tsx` create payload | include `ownedPaths: m.ownedPaths.trim() || undefined` per member |
| 7 | `messages/client.ts:173-184` `team.create` members | + `ownedPaths: z.string().optional()` |
| 8 | `server.ts` `team.create` handler | pass `ownedPaths` into `teamManager.create({ members })` |
| 9 | `team-manager.ts:116` create opts members | + `ownedPaths?: string` |
| 10 | `team-manager.ts:224-234` render | `ownedPaths: member.ownedPaths ?? ''` (was `''`) |
| 11 | `team-manager.ts:260-269` + `:276-285` record | `ownedPaths: member.ownedPaths` on both `TeamMemberInfo` literals |
| 12 | — | **`gate-manager.ts` `buildReviewerMessage` UNCHANGED** — it already reads `m.ownedPaths?.trim()` (4b HARD-05). This is why the thread ends here. |

`TeamMemberInfo.ownedPaths` (entities.ts:174) and the `{{ownedPaths}}` template var (role-templates.ts) already exist from 4b — **no entity change** for the member; only the two *message* schemas (`team.create`, `team.suggestion`) and the plumbing above.

---

## 5. Worker-count cap setting (COMP-04)

`entities.ts` `AppSettingsSchema` gains:

```ts
/** Auto-composition tuning. `maxWorkers` caps the worker fronts a drafted plan
 * proposes (deterministic: merge smallest fronts; planner: prompt bound). */
teamComposition: z.object({ maxWorkers: z.number() })
  .default({ maxWorkers: 5 }),
```

Read in `suggestTeam` opts (threaded from `server.ts` via `settingsManager.get()`), clamped `Math.max(1, Math.min(8, maxWorkers))`. Both tiers honor it (§2.4, §3.3). Settings UI: a single number field under a "Times" section — additive to `SettingsPanel.tsx`; not blocking (the default is usable headless).

---

## 6. Router (`suggestTeam`, COMP-05)

```
suggestTeam(opts):
  maxWorkers = clamp(opts.maxWorkers ?? 5)
  if opts.context.length === 1 and looksLikeTasksFile(item):
     text = readFile(resolve(item))                    # caller-side fs, guarded
     plan = composeFromTasks(text, maxWorkers)          # pure
     if plan: onProgress('deterministic', item); return plan
  # fall through: planner (SHIPPED path, unchanged except ownedPaths + maxWorkers)
  binary = firstAvailableAdapterBinary()  ...
  return parsePlan(runStreaming(binary, buildPrompt(ctx, locale, maxWorkers)))
```

`looksLikeTasksFile` = basename `tasks.md` (case-insensitive) OR the first ~2KB contains ≥2 `T\d+` task headings — a cheap pre-filter before the full parse; the real gate is `composeFromTasks` returning non-null (COMP-01 AC4). Any read/parse error → fall through to planner (never throws the whole suggest).

---

## 7. Optional: tmux `@owns` user-option (COMP-08)

`team-manager.ts:246` already passes `tags: { team, role, member }` to `SessionManager.create`; the tmux driver writes each as a session user-option. Add `owns: (member.ownedPaths ?? '').trim()` to that map (skip when empty). tmux user-options accept any string (wiki Advanced-Use §"User options"), readable via `#{@owns}` / `show-options -v @owns` on external attach. **Truth stays `TeamInfo`** — this is visibility only, exactly like 4b's `pane-died` accelerator vs the daemon marker. One line; deferrable.

---

## 8. Files touched (summary)

| Layer | File | New / Edit |
|---|---|---|
| **New lib** | `packages/agent-host/src/lib/compose-tasks.ts` | deterministic parser (§2) |
| **New test** | `packages/agent-host/src/lib/__tests__/compose-tasks.test.ts` | COMP-07 fixtures |
| Daemon | `packages/agent-host/src/managers/team-suggest.ts` | router + `TeamPlan` + `ownedPaths` in prompt/parse (§3, §6) |
| Daemon | `packages/agent-host/src/managers/team-manager.ts` | thread `ownedPaths` (§4 rows 9-11); optional `@owns` (§7) |
| Daemon | `packages/agent-host/src/server.ts` | forward `source`; read `maxWorkers`; pass `ownedPaths` to create |
| Protocol | `packages/protocol/src/messages/server.ts` | `team.suggestion` + fields (§3.2) |
| Protocol | `packages/protocol/src/messages/client.ts` | `team.create` members `ownedPaths` |
| Protocol | `packages/protocol/src/entities.ts` | `AppSettings.teamComposition` (§5) |
| UI | `apps/desktop/src/components/teams/TeamWizard.tsx` | `MemberDraft.ownedPaths`, apply, `instructionFor`, provenance display (§4, COMP-06) |
| UI | `apps/desktop/src/components/SettingsPanel.tsx` + `i18n/translations.ts` | `maxWorkers` field (+ copy) |
| Test | `packages/agent-host/scripts/coord-e2e.mjs` | tasks.md→team→scoped reviewer diff assertion (COMP-07 AC2) |

**Untouched (the payoff):** `gate-manager.ts` `buildReviewerMessage`, `role-templates.ts` `{{ownedPaths}}`, `TeamMemberInfo.ownedPaths` — all 4b, all already correct.

---

## 9. Testing strategy (matches CLAUDE.md)

- **Pure lib → vitest.** `compose-tasks.ts` is the only new pure lib → `compose-tasks.test.ts` (COMP-07 AC1). `team-suggest.ts`'s `parseSuggestion` stays covered (10 tests) and must stay green (COMP-03 additive).
- **Daemon wiring / UI / protocol → typecheck + smoke + e2e.** No unit tests for the thread; `pnpm -r typecheck` catches the schema/plumbing, the extended `coord-e2e` proves the behavior.
- **Acceptance = the e2e (COMP-07 AC2).** tasks.md fixture → `team.create` → assert `TeamMemberInfo.ownedPaths` per member → drive the build gate → assert the reviewer-release message carries `git diff -- <paths>` scoped per front. This is the one test that proves COMP-02's payoff rather than asserting it.

**Gate commands** (as 4b): `quick`=`pnpm -r typecheck`; `unit`=+`pnpm --filter @moide/agent-host test`; `e2e`=`pnpm --filter @moide/agent-host coord-e2e`.

## 10. Open decisions (resolve in review, defaults noted)

1. **`TeamPlan` rename vs alias** — default: rename `TeamSuggestion`→`TeamPlan` internally, keep the wire message `team.suggestion`. (Low churn; the wire name is the contract, the type name isn't.)
2. **`ownerKey` depth** — default: coarse (2 segments). Deepen only if fixtures show two real fronts collapsing. Coarse errs toward the planner, which is safe.
3. **`maxWorkers` Settings UI this etapa or defer** — default: ship the schema + honor it now (COMP-04), add the Settings field in the same etapa (small); the default 5 works headless regardless.
4. **COMP-08 `@owns`** — default: include (one line) since the tags map already exists; drop if it complicates the tmux tags write.
