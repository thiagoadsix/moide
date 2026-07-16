# Feature: Team on an existing workspace (adopt-workspace)

**Parent**: `.specs/features/tmux-orchestration/proposal.md` (source of truth — update its Roadmap when this changes status)
**Revises**: `01-team-core/` — the team-creation model (team ⇄ workspace binding). Etapa 1 is shipped; this corrects a gap found in real use.
**Prototype**: `prototypes/mockups/tmux-agent-teams/` (wizard) — the "New team" dialog gains a worktree-source toggle
**Status**: Shipped 2026-07-16

## Problem Statement

Etapa 1 baked one assumption into team creation: **a team ALWAYS mints a fresh worktree** (`team/<slug>` off a base branch — `TeamManager.create` → `WorkspaceManager.createCore`). The wire proves it: `team.create` carries only `{name, repoPath, baseBranch, members[]}` — there is no `workspaceId`, so there is no way to point a team at a worktree that already exists.

This breaks the spec-driven workflow the app is built for. The real sequence is:

1. Author specs in a worktree A (e.g. `feat/rapid-river`) — `.specs/features/<x>/{spec,design,tasks}.md`.
2. Run a team to implement those tasks.

Today step 2 forces: pick A as base → the team forks a SEPARATE branch `team/<slug>` off A → the team's output lands on `team/<slug>`, **disconnected from A**. To reconcile you must `merge team/<slug> → A` — the exact "merge phase" the proposal set out to avoid ("one branch, one diff, no merge phase"). Uncommitted specs in A never reach the team's worktree at all, and the wizard's CONTEXT file picker opens at the MAIN repo, not at A.

The fix is small because the model already allows it: `WorkspaceInfo` deliberately carries **no** session reference ("a workspace can have zero, one, or many live sessions at once … derived by matching `SessionInfo.cwd` against `worktreePath`"), and `TeamInfo.workspaceId` already anchors a team to a workspace. The gap is purely that team creation can't TARGET an existing workspace.

## Goals

- [x] In the New-team wizard, choose the team's worktree source: **New worktree** (current) OR **Existing workspace** (adopt one the user already has).
- [x] When adopting, the team runs IN that workspace's worktree, ON its existing branch — implementation lands beside the specs, one branch, **no new `team/<slug>` branch, no merge phase**.
- [x] Adopting never disturbs what's already in the worktree: the user's existing session(s) coexist (native to the workspace model), and removing the team NEVER deletes the worktree.
- [x] The CONTEXT picker, when adopting, is rooted at the adopted worktree so the specs are one click away (and can be repo-relative).

## Out of Scope

| Feature | Goes to |
|---|---|
| Converting an existing session into a team member (adopt-as-lead) | Future — v1 spawns the team's members as NEW sessions; existing sessions coexist untouched |
| Two active teams sharing one workspace | Never — one active team per workspace (guardrail below) |
| Running setup scripts on the adopted worktree | Out — an existing workspace is assumed already provisioned; new-worktree teams keep running setup |
| Auto-committing/merging the team branch | Unchanged — the whole point of adopt-workspace is there is no separate branch to merge |
| Adopting a worktree that isn't a moIDE workspace (raw git worktree) | Future — v1 lists only registered `WorkspaceInfo`s |

## User Stories

### P1: Pick "existing workspace" in the wizard ⭐

**User Story**: As a user who authored specs in a worktree, I want to point the new team at THAT workspace, so the team implements right where the specs live instead of on an orphan branch.

**Acceptance Criteria**:
1. WHEN the New-team wizard renders THEN it SHALL offer a worktree-source choice: **New worktree** (base-branch picker, current behavior) or **Existing workspace** (a picker of the selected project's workspaces, from `workspace.list`). New worktree stays the default. (TAW-01)
2. WHEN "Existing workspace" is chosen THEN `team.create` SHALL carry `workspaceId` (and omit `baseBranch`); the two sources are mutually exclusive on the wire. (TAW-02)
3. WHEN the daemon receives `team.create` with `workspaceId` THEN `TeamManager.create` SHALL resolve that `WorkspaceInfo`, spawn every member with `cwd = worktreePath`, and set `TeamInfo.workspaceId/branch/baseBranch` from the workspace — WITHOUT calling `createCore` (no worktree creation, no setup scripts, no new branch). (TAW-03)
4. WHEN `workspaceId` is unknown, or the workspace already has an active team, or the workspace is mid-rebase THEN the daemon SHALL reject with a typed error (`workspace_not_found` / `workspace_has_team` / `workspace_rebasing`) before spawning any member. (TAW-07)

**Independent Test**: create a workspace on `feat/x`, drop a `.specs/…/tasks.md` in it; open New team → Existing workspace → pick `feat/x` → create → the members' sessions run with `cwd` = that worktree, on branch `feat/x`, and NO `team/<slug>` branch is created (`git worktree list` shows no new entry).

### P1: One branch, no merge phase ⭐

**User Story**: As a user, I want the adopted team's work to land on the same branch as my specs, so there's a single diff to review and nothing to merge.

**Acceptance Criteria**:
1. WHEN a team adopts a workspace THEN its members work on the workspace's EXISTING branch; no `team/<slug>` branch is created and `TeamInfo.branch` is the workspace's branch. (TAW-04)
2. The single-worktree protocol is unchanged (workers edit but don't commit; lead serializes) — it now applies to the adopted branch. Role instructions render with the adopted worktree path + branch. (TAW-04)

**Independent Test**: after the team runs, `git -C <worktree> branch --show-current` is the workspace's branch; the team's edits appear in that branch's working tree, not on any `team/*` branch.

### P1: Adopting is non-destructive ⭐

**User Story**: As a user with a live session in the worktree, I want the team to slot in beside it, so adopting never clobbers my work or my session.

**Acceptance Criteria**:
1. WHEN a team adopts a workspace that already has session(s) THEN those sessions are untouched — the team's members are NEW sessions in the same worktree; the workspace model already supports N sessions per worktree (matched by `cwd`). (TAW-05)
2. WHEN an adopt-workspace team is removed (`team.remove`, ended) THEN its member sessions are best-effort removed but the **worktree is never deleted** (already true for all teams; here it's load-bearing — the worktree is the user's). Non-member sessions in the worktree stay. (TAW-05)

**Independent Test**: with a running session S in worktree W, create an adopt-team on W → S stays running and listed; remove the team → W still exists on disk and S is still there.

### P2: Context rooted at the adopted worktree

**User Story**: As a user, I want the CONTEXT picker to open in the worktree I'm adopting, so pointing at the specs is one click, not a hunt through the main repo.

**Acceptance Criteria**:
1. WHEN "Existing workspace" is selected THEN the CONTEXT file picker SHALL default its root to the adopted `worktreePath` (new-worktree mode keeps the current root). (TAW-06)

**Independent Test**: adopt a workspace → click the CONTEXT attach button → the native picker opens at the adopted worktree.

## Key Decisions

| Decision | Choice | Why |
|---|---|---|
| Existing session in the worktree | Coexist — team members are new sessions | The workspace model already carries no session ref (N sessions per worktree by `cwd`); converting a session to a member is a separate, harder feature |
| Two teams per workspace | Forbidden (`workspace_has_team`) | Two teams' disjoint-ownership contracts can't both own the same tree; ambiguous ground truth |
| Setup scripts on adopt | Skipped | An existing workspace is already provisioned; re-running setup could clobber node_modules mid-session |
| Team branch on adopt | The workspace's existing branch (no `team/<slug>`) | This IS the fix — one branch, no merge phase |
| Default wizard mode | New worktree (unchanged) | Zero behavior change for the existing flow; adopt is opt-in |
| Cleanup on remove | Never delete the adopted worktree | It's the user's; only member session records are cleared |

## Edge Cases

- **Workspace mid-rebase** (`rebasing: true`): reject with `workspace_rebasing` — spawning a team into a paused-conflict tree is unsafe.
- **Workspace already owns an active team**: reject with `workspace_has_team` (one active team per workspace).
- **Adopted workspace has uncommitted work**: allowed and intended — members see it on the shared fs (the coordination channel).
- **`baseBranch` AND `workspaceId` both sent**: `workspaceId` wins and `baseBranch` is ignored (documented); the wizard never sends both.
- **The adopted workspace is removed while the team is active**: `workspace.remove` already kills linked sessions then removes the worktree — for an adopted team it must first surface that a team owns it (or the team ends as its members die). Reconcile marks the team `ended` on next boot (existing behavior).
- **pty backend**: unchanged — teams remain tmux-only (`teams_require_tmux`), independent of worktree source.

## Requirement Traceability

| ID | Story | What | Status |
|---|---|---|---|
| TAW-01 | Pick existing | Wizard worktree-source toggle + workspace picker (from `workspace.list`) | Done |
| TAW-02 | Pick existing | `team.create` gains optional `workspaceId` (mutually exclusive with `baseBranch`) | Done |
| TAW-03 | Pick existing | `TeamManager.create` adopt path — resolve workspace, spawn members in it, skip `createCore` | Done |
| TAW-04 | One branch | Members work the workspace's branch; no `team/<slug>`; role instructions render adopted path | Done |
| TAW-05 | Non-destructive | Coexisting sessions untouched; `team.remove` never deletes the adopted worktree | Done |
| TAW-06 | Context root | CONTEXT picker rooted at the adopted worktree | Done |
| TAW-07 | Guardrails | Typed rejects: `workspace_not_found` / `workspace_has_team` / `workspace_rebasing` | Done |

**Coverage:** 7 total, 7 mapped, 0 unmapped.

## Success Criteria

- [x] Adopt runs the team on the workspace's existing branch with NO new `team/*` branch (e2e: `git worktree list` shows only the adopted branch, before AND after) and NO merge phase — validated on real tmux (12/12 checks) with a `claude` shim for deterministic members; the lead member's `cwd` is the adopted worktree.
- [x] A live session in the adopted worktree survives create (e2e); the worktree is never deleted by the team (`team.remove` never touches worktrees — unchanged path).
- [x] Guardrails fire as typed errors before any member spawns: `workspace_not_found` + `workspace_has_team` e2e-verified; `workspace_rebasing` by inspection.
- [x] `pnpm -r typecheck` green (4 pkgs); the new-worktree path is unchanged (the classic logic is wrapped verbatim in an `else`) — validated by inspection + typecheck.
- [x] Proposal Roadmap row `1b` → Shipped in this commit.

**Deviations from the draft** (folded into design): (1) `WorkspaceManager.get()` was NOT added — the lookup uses `list().find` in `TeamManager`, avoiding a 49-comment cleanup on that core file (the spec's stated alternative). (2) `missing_worktree_source` was dropped — `baseBranch` is optional (new-worktree defaults to the repo's current branch), so "neither source" is a valid new-worktree request, not an error.
