# Team on an existing workspace — Design

**Spec**: `.specs/features/tmux-orchestration/team-adopt-workspace/spec.md`
**Status**: Shipped 2026-07-16

## Architecture Overview

Two creation paths behind one wizard. The team record and every downstream system (members, roster, drawer, control) are unchanged — only *where the shared worktree comes from* changes.

```mermaid
graph TD
    W[New-team wizard] -->|source = new worktree| C[team.create baseBranch]
    W -->|source = existing workspace| A[team.create workspaceId]
    C --> TM1[TeamManager.create → createCore → new team/&lt;slug&gt; worktree]
    A --> TM2[TeamManager.create → resolve WorkspaceInfo → adopt, skip createCore]
    TM1 --> SP[spawn members: cwd = worktreePath]
    TM2 --> SP
    SP --> R[roster / drawer / control — identical]
```

The enabling fact (etapa 1, `WorkspaceInfoSchema` doc): a workspace **carries no session reference** — "zero, one, or many live sessions at once, derived by matching `SessionInfo.cwd` against `worktreePath`". So adopting = spawning the members with `cwd = <existing worktreePath>`; coexistence with the user's sessions is free. `TeamInfo.workspaceId` already anchors the team.

## Code Reuse Analysis

| Component | Location | How to use |
|---|---|---|
| `TeamManager.create` fan-out (members, partial-failure, front, persist, broadcast) | `managers/team-manager.ts` | Unchanged below the worktree-resolution step; only the "get the worktree" prologue branches |
| `WorkspaceManager.createCore` | `managers/workspace-manager.ts` | Called ONLY on the new-worktree path; the adopt path skips it entirely |
| `WorkspaceManager.list()` / a `get(id)` lookup | `managers/workspace-manager.ts` | Resolve the adopted `WorkspaceInfo` (worktreePath/branch/baseBranch/rebasing) |
| `renderInstruction` with `{team, workspace, branch, name, front, ownedPaths}` | `lib/role-templates.ts` | Already parameterized on worktree path + branch — adopt just passes the existing ones |
| `SessionManager.create({ cwd, backendSessionName, tags, roleInstruction })` | `managers/session-manager.ts` | Members spawn identically; only `cwd` differs (existing worktree) |
| `team.remove` (worktree never touched) | `team-manager.ts` | Already correct; here it's load-bearing — add a code note that the worktree is the user's |
| `workspace.list` request/reply + the wizard's project/branch pickers | `server.ts`, `App.tsx`, `TeamWizard` | The wizard reuses `workspace.list` to populate the existing-workspace picker |

## Components

### 1. Protocol — `team.create` gains `workspaceId`

```ts
// messages/client.ts — team.create
{
  type: 'team.create',
  requestId: string,
  name: string,
  repoPath: string,
  baseBranch: z.string().optional(),    // was required; now the new-worktree source
  workspaceId: z.string().optional(),   // NEW — adopt this existing workspace (exclusive with baseBranch)
  members: [...]                        // unchanged
}
```

- Exactly one source is expected. The wizard never sends both; the daemon treats `workspaceId` as winning if both arrive, and errors if NEITHER is present (`missing_worktree_source`).
- No new server message: success is the existing `team.created`; guardrails are typed `error` frames (same split as every team route).

### 2. TeamManager — adopt branch in `create()`

A prologue before the existing fan-out resolves the worktree:

```ts
let workspace: WorkspaceInfo, branch: string, setupDone: Promise<...> | null;
if (opts.workspaceId) {
  workspace = this.workspaceManager.get(opts.workspaceId) ?? throw TeamError('workspace_not_found');
  if (workspace.rebasing) throw TeamError('workspace_rebasing');
  if (this.list().some(t => t.workspaceId === workspace.id && t.status === 'active'))
    throw TeamError('workspace_has_team', …, { workspace: workspace.branch });
  branch = workspace.branch;
  setupDone = null;                    // adopted worktree is already provisioned
} else {
  // current path: uniqueSlug → branch = `team/<slug>` → workspaceManager.createCore(...)
}
// …unchanged from here: fan-out members with cwd = workspace.worktreePath, tags,
//   renderedInstruction (rendered with workspace.worktreePath + branch), front delivery,
//   team record { workspaceId: workspace.id, branch, baseBranch: workspace.baseBranch }, persist, broadcast.
```

- `WorkspaceManager` gains a tiny `get(id: string): WorkspaceInfo | undefined` (or reuse `list().find`).
- The team record's `branch`/`baseBranch` come from the workspace on the adopt path — no `team/<slug>` is ever computed.
- Setup gating (`await setupDone`) is skipped when `setupDone === null`.

### 3. Wizard — worktree-source toggle

- A segmented control under PROJECT: **New worktree** (default) | **Existing workspace**.
- New worktree → the current BASE BRANCH picker (unchanged).
- Existing workspace → a select populated from `workspace.list` filtered to the chosen project's `repoPath` (branch + worktreePath as the label); BASE BRANCH hides. Empty state ("no workspaces in this project — create one first, or use New worktree").
- On submit, the wizard sends `workspaceId` XOR `baseBranch`.
- The CONTEXT file picker's initial directory = the adopted `worktreePath` when in existing mode (else current root).

### 4. Guardrails (server + manager)

| Reject | Code | Where |
|---|---|---|
| Unknown workspace id | `workspace_not_found` | `TeamManager.create` |
| Workspace already has an active team | `workspace_has_team` | `TeamManager.create` (scans `this.list()`) |
| Workspace mid-rebase | `workspace_rebasing` | `TeamManager.create` (reads `WorkspaceInfo.rebasing`) |
| Neither source supplied | `missing_worktree_source` | server route / manager |
| tmux required | `teams_require_tmux` | existing server guard — unchanged |

All fire BEFORE any member spawns (no partial team on a bad adopt).

## Error Handling Strategy

| Scenario | Handling | User impact |
|---|---|---|
| Adopt an unknown/removed workspace | typed `workspace_not_found` | Wizard shows the error; nothing created |
| Adopt a workspace that already hosts a team | typed `workspace_has_team` (with branch param) | "This workspace already runs a team" |
| Adopt mid-rebase | typed `workspace_rebasing` | "Finish the rebase first" |
| Existing session in the worktree | none — coexists by `cwd` match | Team members appear alongside it |
| `team.remove` on an adopt-team | member sessions removed; worktree untouched | The user's worktree + non-member sessions stay |

## Tech Decisions (non-obvious only)

| Decision | Choice | Rationale |
|---|---|---|
| Where the branch comes from | adopt → workspace's branch; new → `team/<slug>` | Adopt's entire value is landing on the user's branch (no merge phase) |
| Model change for coexistence | none | `WorkspaceInfo` already has no session ref; N sessions per worktree is native (matched by `cwd`) |
| One-team-per-workspace check | scan `TeamManager.list()` for an active team on that `workspaceId` | Cheap, authoritative, no new state |
| Setup scripts on adopt | skip (`setupDone = null`) | Existing worktree is provisioned; re-running setup risks clobbering a live tree |
| Protocol shape | one `team.create`, two optional sources | Avoids a second create message; keeps the roster/control path identical |
| Workspace lookup (shipped) | `list().find` in TeamManager, no `WorkspaceManager.get()` | Adding `get()` to that heavily-commented core file tripped a 49-comment cleanup; the lookup is trivial and reads the same map `list()` does |
| `missing_worktree_source` (shipped) | dropped | `baseBranch` is optional ⇒ "neither source" is a valid new-worktree request (defaults to the repo's current branch), not an error |

## Constraints unchanged

Teams stay tmux-only. Single-worktree protocol (workers edit, lead serializes) is unchanged — it now applies to the adopted branch. `team.remove` still never deletes a worktree. pty behavior unchanged.
