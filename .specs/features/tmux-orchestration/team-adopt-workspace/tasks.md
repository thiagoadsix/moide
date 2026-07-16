# Team on an existing workspace (adopt-workspace) — Tasks

**Spec**: `.specs/features/tmux-orchestration/team-adopt-workspace/spec.md`
**Design**: `.specs/features/tmux-orchestration/team-adopt-workspace/design.md`
**Status**: Shipped 2026-07-16 — T1–T6 landed (see git log). T2 folded into T3 (`list().find`, no `WorkspaceManager.get`); `missing_worktree_source` dropped (baseBranch optional). Validated: 12/12 adopt e2e on real tmux + full typecheck.

## Testing posture (inherited)

No unit-test framework for managers/UI (per CLAUDE.md): gates are `pnpm -r typecheck`, the daemon
`smoke`, and a headless WS e2e (isolated `MOIDE_DIR_NAME` daemon + `PATH=/opt/homebrew/bin:$PATH`
for real tmux, the etapa-3 recipe). No pure lib is added here, so no vitest additions.

| Gate | Command | When |
|---|---|---|
| quick | `pnpm -r typecheck` | every task |
| smoke | `pnpm --filter @moide/agent-host smoke` (daemon running) | daemon-touching tasks |
| e2e/manual | spec Independent Tests (real tmux; a workspace pre-created with a marker file) | T6 |

## Execution rules for ALL tasks (COMMON)

- Comments rule (hook-enforced, `.claude/rules/best-practices/comments.md`): SHORT JSDoc (1–3
  lines, English) above declarations only; never inline `//`; clean legacy comments in touched files.
- **Additive, opt-in**: the new-worktree path (`baseBranch` → `createCore` → `team/<slug>`) must be
  **byte-for-byte unchanged** in behavior. Adopt is a NEW branch in the code, never a rewrite of the
  existing one. Zero behavior change when `workspaceId` is absent.
- **Never delete an adopted worktree**: `team.remove` already leaves worktrees intact — keep it that
  way; the adopted worktree is the user's (spec TAW-05).
- Teams stay tmux-only (`teams_require_tmux` unchanged). UI copy via `translations.ts` (pt-BR + en).
- Typed errors ride the existing team-route error path (same shape as `exactly_one_lead` etc.).

## Decisions inherited from design (do not re-litigate)

`team.create` carries `workspaceId` XOR `baseBranch`; `workspaceId` wins if both, `missing_worktree_source`
if neither. Adopt skips `createCore` + setup scripts, uses the workspace's branch (no `team/<slug>`).
Existing sessions coexist (no session→member conversion). One active team per workspace. Guardrails
(`workspace_not_found`/`workspace_has_team`/`workspace_rebasing`) fire before any member spawns.

---

## Execution Plan

### Phase 1 — Contracts & lookup (parallel)
```
T1 [P]   T2 [P]        (protocol · workspace lookup — disjoint packages/files)
```
### Phase 2 — Manager adopt path
```
(T1,T2) ──→ T3
```
### Phase 3 — Wiring & UI (parallel — disjoint files)
```
(T1,T3) ──→ T4 [server]
(T1)    ──→ T5 [wizard]      (T4 ∥ T5)
```
### Phase 4 — Validation
```
all ──→ T6
```

---

## Task Breakdown

### T1: Protocol — `team.create` gains `workspaceId` [P]

**What**: in `team.create`, make `baseBranch` optional and add `workspaceId: z.string().optional()`.
Doc that exactly one source is expected (`workspaceId` = adopt an existing workspace, exclusive with
`baseBranch`). No new server message; success stays `team.created`.
**Where**: `packages/protocol/src/messages/client.ts`
**Depends on**: None · **Reuses**: the existing `team.create` shape + typed-error split
**Requirement**: TAW-02

**Done when**: union parses both shapes; `pnpm -r typecheck` green (consumers still compile —
`baseBranch` now optional means the daemon must handle absence, done in T3/T4).
**Tests**: none · **Gate**: quick
**Commit**: `feat(protocol): team.create accepts workspaceId (adopt existing worktree)`

---

### T2: WorkspaceManager — `get(id)` lookup [P]

**What**: add `get(id: string): WorkspaceInfo | undefined` (or confirm a lookup exists and reuse it)
returning the full record (needs `worktreePath`, `branch`, `baseBranch`, `rebasing`) so T3 can adopt
+ read guardrail state. No behavior change to `list()`/`createCore`.
**Where**: `packages/agent-host/src/managers/workspace-manager.ts`
**Depends on**: None · **Reuses**: the manager's in-memory workspace map / `list()`
**Requirement**: TAW-03 (support)

**Done when**: `get()` returns a known workspace and `undefined` for an unknown id; typecheck green.
**Tests**: none · **Gate**: quick
**Commit**: `feat(agent-host): WorkspaceManager.get(id) lookup`

---

### T3: TeamManager — adopt an existing workspace

**What**: `create()` signature gains `workspaceId?: string`. A prologue before the fan-out:
if `workspaceId` → `workspaceManager.get(id)` (`workspace_not_found` if absent); reject
`workspace_rebasing` when `rebasing`; reject `workspace_has_team` when `this.list()` has an ACTIVE
team on that `workspaceId`; set `workspace`/`branch = workspace.branch`, `setupDone = null` (skip
setup). Else the current path (uniqueSlug → `team/<slug>` → `createCore`) UNCHANGED. Below the
prologue everything is shared: members spawn with `cwd = workspace.worktreePath`, `renderedInstruction`
rendered with that path + branch, team record `{ workspaceId, branch, baseBranch: workspace.baseBranch }`.
Skip the `await setupDone` gate when null.
**Where**: `packages/agent-host/src/managers/team-manager.ts`
**Depends on**: T1, T2 · **Reuses**: the whole existing fan-out (partial-failure, front, persist, broadcast)
**Requirement**: TAW-03, TAW-04, TAW-05, TAW-07

**Done when**: WS-less probe — adopt path spawns a member with `cwd` = the existing worktree, no
`team/<slug>` branch created; guardrails throw the typed codes; new-worktree path still works;
typecheck + smoke green.
**Tests**: none · **Gate**: quick + smoke
**Commit**: `feat(agent-host): TeamManager adopts an existing workspace (guardrails, no new branch)`

---

### T4: Server — route `workspaceId` + missing-source guard

**What**: `team.create` route passes `workspaceId: msg.workspaceId` into `teamManager.create` (it
already passes `baseBranch`); throw typed `missing_worktree_source` when NEITHER is present (guard
here or delegate to the manager — keep it one place). `teams_require_tmux` unchanged.
**Where**: `packages/agent-host/src/server.ts`
**Depends on**: T1, T3 · **Reuses**: the existing `team.create` case + outer typed-error catch
**Requirement**: TAW-02, TAW-07

**Done when**: WS probe — `team.create` with `workspaceId` adopts; with neither source → typed error;
typecheck + smoke green.
**Tests**: none · **Gate**: quick + smoke
**Commit**: `feat(agent-host): route team.create workspaceId + missing-source guard`

---

### T5: Wizard — worktree-source toggle + workspace picker [P with T4]

**What**: New-team dialog gains a segmented control **New worktree** (default, current base-branch
picker) | **Existing workspace**. When existing: a select from `workspace.list` filtered to the
project's `repoPath` (label = branch + worktreePath; empty state when none), the base-branch picker
hides, and the CONTEXT file-picker's initial dir = the adopted `worktreePath`. Submit sends
`workspaceId` XOR `baseBranch` (via App's `createTeam` helper — extend it to carry `workspaceId`).
Translations (pt-BR + en) under `teams.wizard.source.*`.
**Where**: `apps/desktop/src/components/teams/TeamWizard.tsx`, `apps/desktop/src/App.tsx`
(`createTeam`), `apps/desktop/src/i18n/translations.ts`
**Depends on**: T1 · **Reuses**: the wizard's existing project/branch pickers + `workspace.list`
(already fetched into `App` state) + the CONTEXT attach handler
**Requirement**: TAW-01, TAW-06

**Done when**: toggle switches the source control; existing mode lists the project's workspaces and
sends `workspaceId`; new mode unchanged; context picker opens at the adopted worktree; typecheck green.
**Tests**: none · **Gate**: quick
**Commit**: `feat(desktop): team wizard — worktree source toggle (new vs existing workspace)`

---

### T6: E2E validation + docs sync

**What**: run the spec Independent Tests live (real tmux, isolated daemon): pre-create a workspace on
`feat/x` with a marker file → adopt it via `team.create {workspaceId}` → assert (1) members' sessions
run with `cwd` = that worktree on branch `feat/x`, (2) NO `team/*` branch exists (`git worktree list`
/ `git branch`), (3) a pre-existing session in the worktree survives create AND `team.remove`, and the
worktree is NOT deleted, (4) guardrails: unknown id → `workspace_not_found`, second team on the same
workspace → `workspace_has_team`, neither source → `missing_worktree_source`, (5) new-worktree path
regression (unchanged). Full gates: typecheck + smoke. Docs IN THE SAME COMMIT: spec Status → Shipped
+ Goals/Success/traceability checked; proposal Roadmap row `1b` → ✅; fold any empirical finding into
design.
**Where**: manual + `spec.md`, `design.md`, `../proposal.md`
**Depends on**: T1–T5 · **Requirement**: all (TAW-01..07)

**Done when**: all spec Success Criteria boxes checked.
**Tests**: manual · **Gate**: full
**Commit**: `docs(specs): adopt-workspace shipped — roadmap + spec status`

---

## Diagram-Definition Cross-Check

| Task | Depends on (body) | Diagram | Status |
|---|---|---|---|
| T1 | None | Phase-1 root [P] | ✅ |
| T2 | None | Phase-1 root [P] | ✅ |
| T3 | T1, T2 | (T1,T2)→T3 | ✅ |
| T4 | T1, T3 | (T1,T3)→T4 | ✅ |
| T5 | T1 | (T1)→T5 ∥ T4 | ✅ |
| T6 | all | all→T6 | ✅ |

## Granularity Check

| Task | Scope | Status |
|---|---|---|
| T1 | one protocol field (+ one made optional) | ✅ |
| T2 | one lookup method | ✅ |
| T3 | one adopt prologue + guardrails, sharing the existing fan-out | ✅ |
| T4 | one route passthrough + one guard | ✅ |
| T5 | one wizard surface (toggle + picker + context root) | ✅ |
| T6 | validation + docs only | ✅ |
