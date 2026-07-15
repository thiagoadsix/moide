# Feature: Team Core (etapa 1 de tmux-orchestration)

**Parent**: `.specs/features/tmux-orchestration/proposal.md` (source of truth — update its Roadmap table when this etapa changes status)
**Prototype**: `prototypes/mockups/tmux-agent-teams/0-journey.html` (wizard → provisioning → roster = the spine this etapa ships)
**Status**: Shipped — 2026-07-15 (validated e2e: WS + tmux asserts + browser UAT; see `tasks.md` T17)

## Problem Statement

moIDE runs one agent per session well. Running a *team* (lead + workers + reviewer on one goal)
today means hand-creating N sessions, hand-typing each agent's role rules, and losing any notion
that they belong together. The tmux backend already gives us everything needed (private server,
persistence, reconcile) — there is just no Team concept on top of it.

Etapa 1 ships the spine only: create a team anchored to a workspace, spawn N claude-code members
with role instructions, see them as a group. Live observability (waiting/working), control
(broadcast/interrupt), gates, auto-composition and Settings customization are etapas 2–6.

## Goals

- [x] A team is created in one wizard action: one tmux session PER member (see rationale below), ONE workspace worktree.
- [x] Each member launches with its role instruction (built-in templates) + optional front text as first message.
- [x] Teams appear as a group in the sidebar (Times tab) and as a roster grid; members reuse the whole existing session pipeline.
- [x] Teams survive daemon restart exactly like sessions do today (reconcile).

## Out of Scope

| Feature | Goes to |
|---|---|
| waiting/working/silence states, transcript timeline, capture-pane thumbnails, drawer | etapa 2 |
| broadcast, send-to-one from roster, interrupt, respawn | etapa 3 |
| `wait-for` gates, gate bar, reviewer blocking, done band / merge action | etapa 4 |
| context sources → proposed composition (deterministic parse / planner) | etapa 5 |
| Settings → Times global templates, per-team instruction override editor | etapa 6 |
| Editable execution plan (markdown editor in wizard) | Deferred — executing user-edited plans = arbitrary command execution; wizard shows a read-only plan preview in this etapa |
| Windows / pty-backend teams | Not planned — teams require the tmux backend; UI explains why |

## User Stories

### P1: Create a team ⭐ MVP

**User Story**: As a user, I want to create a named team of agents on a branch, so that N
claude-code instances start together in one workspace without me wiring anything by hand.

**Acceptance Criteria**:
1. WHEN the user opens "Novo time" THEN the wizard SHALL offer: team name, base branch (picker fed
   by real `git branch` list), and a members list (add/remove/rename; roles lead/worker/reviewer;
   exactly one lead). (TEAM-05)
2. WHEN the user confirms THEN the daemon SHALL: create the workspace (worktree `wt/<team>` +
   branch `team/<team>` off the base, via existing workspace-manager/git.ts) and spawn each member
   as a normal moIDE session — its OWN tmux session named `<team>--<member>` on the private
   server — with `cwd = <workspace worktree>` and `@team`/`@role`/`@member` user options set.
   The team is a daemon-level grouping (team record), never a tmux construct. Spawn SHALL capture
   the immutable `#{session_id}` (`new-session -PF '#{session_id}'`) and use it as the canonical
   tmux target; the name exists for humans and `attachCommand` only (tmux wiki: IDs are
   unambiguous, names are not). (TEAM-02)
3. WHEN any member spawns THEN it SHALL flow through the existing SessionManager pipeline
   (scrollback ring, attach/replay, title/usage/exit watchers) — a member IS a session with team
   metadata, not a parallel machinery. (TEAM-01, TEAM-02)
4. WHEN the fan-out topology is shown THEN it SHALL be the only topology (lead → workers → reviewer). (TEAM-05)
5. WHEN the wizard shows the plan preview THEN it SHALL be a read-only, formatted rendering of the
   real commands that will run (transparency), not editable. (TEAM-05)
6. WHEN member spawn fails mid-creation THEN already-spawned members SHALL remain (marked in the
   team as failed-to-start), the team record SHALL persist, and the error SHALL surface as a typed
   `error` message — no silent partial state. (TEAM-02)

**Independent Test**: create team "golden-reef" with lead + 2 workers → `tmux -L <socket> ls` shows
3 sessions (`moide-golden-reef--orchestrator`, `moide-golden-reef--worker-1`,
`moide-golden-reef--worker-2` — the driver's `moide-` prefix namespaces our sessions, tasks.md D1),
each tagged with `@team golden-reef`; all with cwd = the team worktree; `git worktree list` shows
the new worktree on branch `team/golden-reef`. ✅ PASSED 2026-07-15 (real daemon + tmux 3.6a +
real `claude` spawns; front text delivered via send-keys — landed in the TUI input; the early
Enter is the documented D4 best-effort limit, readiness detection is etapa 2).

> **Why not one tmux session with a window per member**: our private tmux config sets
> `prefix None` (so `Ctrl+B` reaches the agent), which makes windows non-navigable on external
> attach — the main benefit of a shared session doesn't survive our own config. Per-member
> sessions also reuse the existing driver unchanged (targets, `.exit` files, replay and
> reconcile are all per-session today). Etapa-1 tmux delta is therefore tiny: `@team/@role/@member`
> user options + a `sendKeys()` driver method (works detached) + the `<team>--<member>` naming
> convention. Everything else is daemon/UI.

### P1: Role instructions (built-in) ⭐ MVP

**User Story**: As a user, I want each member to know its role rules (worker edits but never
commits; lead is the only committer; reviewer reviews the branch diff), so that the team protocol
holds without me pasting instructions into every terminal.

**Acceptance Criteria**:
1. WHEN a member launches THEN its rendered role template (built-in defaults for lead/worker/reviewer,
   variables `{{team}} {{workspace}} {{branch}} {{name}} {{front}} {{ownedPaths}}`) SHALL be injected
   via the adapter mechanism — claude-code: `--append-system-prompt`. (TEAM-03)
2. WHEN `AgentAdapter.launch()` is called THEN it SHALL accept an optional `roleInstruction` input;
   adapters that don't support it SHALL ignore it (shell). The core stays adapter-generic. (TEAM-03)
3. WHEN the wizard defines a front text for a member THEN it SHALL be delivered as the member's
   first message after spawn via `send-keys -l` + separate `Enter` (paste-buffer if > 500 chars). (TEAM-04)
4. Built-in templates SHALL encode the single-worktree protocol: workers stay in owned paths and
   never run git add/commit; lead serializes commits; reviewer reviews `team/<team>` vs base. (TEAM-03)
5. Templates that invoke tmux (e.g. future `wait-for` signals) SHALL use plain `tmux` — inside a
   pane, `$TMUX` resolves the private socket automatically; never hardcode `-L moide`. (TEAM-03)

**Independent Test**: create a team, ask a worker "what are your standing instructions?" → answer
reflects the worker template with this team's variables filled. ✅ PASSED 2026-07-15 (verified
structurally without spending a prompt: member `renderedInstruction` has all variables filled —
no `{{` residue — and the live session's command line carries `--append-system-prompt` with it).

### P2: Teams in the UI

**User Story**: As a user, I want teams grouped in the sidebar and a roster view, so that a team
reads as one thing, not N loose sessions.

**Acceptance Criteria**:
1. WHEN teams exist THEN the sidebar SHALL show a Times tab (Sessões | Times) with team → members
   tree; the Times tab SHALL carry a badge: member count, red when any member exited non-zero. (TEAM-06)
2. WHEN a team is selected THEN the main area SHALL show the roster grid: one card per member with
   role icon (lead/worker/reviewer), name, adapter, status from EXISTING signals only (running /
   exited + code, context-% via usage-watcher, title via title-watcher), and the copy-attach
   affordance already shipped. (TEAM-07)
3. WHEN a member card is clicked THEN it SHALL open that member as a normal terminal session
   (existing Terminal.tsx attach/replay). (TEAM-07)
4. WHEN the backend is pty (tmux unavailable or opted out) THEN team creation SHALL be disabled
   with a visible reason; existing teams from a previous tmux run SHALL still list. (TEAM-09)

### P2: Teams survive restarts

**Acceptance Criteria**:
1. WHEN the daemon restarts THEN teams SHALL be persisted (team record: name, workspace, branch,
   members with role + rendered instruction + front) and members reattached by the existing
   `reconcile()` path; the team regroups in the UI. (TEAM-08)
2. WHEN a member is respawned after reconcile THEN it SHALL receive the SAME persisted rendered
   instruction it had at spawn (not a re-render from current defaults). (TEAM-08)
3. WHEN the tmux server died (reboot/logout) THEN the team SHALL resolve like sessions do today
   (members dropped cleanly), and the team record SHALL mark itself ended — no zombie teams. (TEAM-08)

## Edge Cases

- Team name collides with an existing tmux session / worktree → slug + suffix (reuse `slugBranch` pattern), never overwrite.
- Base branch has uncommitted state in main checkout → worktree add is unaffected (git handles it); document.
- Exactly-one-lead invariant enforced in wizard AND daemon-side validation (typed error if violated).
- Removing the last worker in the wizard → allowed (lead-only team is valid).
- `settings.backendPreference='pty'` → TEAM-09 path.
- Daemon killed between workspace creation and first spawn → on boot, reconcile finds team record with zero live members → team marked ended, worktree left intact (user's code is sacred).

## Requirement Traceability

| ID | Story | What | Status |
|---|---|---|---|
| TEAM-01 | Create a team | Protocol: `TeamInfo`/`TeamMemberInfo` zod entities + `team.*` client/server messages; member = session + team metadata | Done |
| TEAM-02 | Create a team | Daemon `TeamManager`: workspace anchor + per-member tmux sessions (`<team>--<member>`, `@team/@role`) via SessionManager; partial-failure semantics | Done |
| TEAM-03 | Role instructions | `AgentAdapter.launch({roleInstruction?})`; claude-code → `--append-system-prompt`; built-in templates + variable render | Done |
| TEAM-04 | Role instructions | Front text as first message (`send-keys -l` + Enter; paste-buffer for large) | Done (best-effort timing, D4) |
| TEAM-05 | Create a team | Wizard UI: name, real-branch picker, members list (fan-out only), read-only plan preview | Done |
| TEAM-06 | Teams in UI | Sidebar Times tab + attention badge (count / red on exit≠0) | Done |
| TEAM-07 | Teams in UI | Roster grid from existing signals; card click = open terminal | Done |
| TEAM-08 | Restarts | Team persistence + reconcile regroup + persisted rendered instructions | Done |
| TEAM-09 | Teams in UI | tmux-backend-only gating with visible reason on pty | Done |

**Coverage:** 9 total, 9 mapped to stories, 0 unmapped.

## Success Criteria

- [x] Independent tests of both P1 stories pass on macOS with brew tmux (real `claude` binary) — 2026-07-15, tmux 3.6a.
- [x] Daemon restart with a live 3-member team → `reconcile` regroups it (`1 regrouped, 0 ended`); roster intact; pty boot marks it `ended` and `team.create` returns `teams_require_tmux`.
- [x] `pnpm -r typecheck` green; existing smoke test green (PASS); teams add zero behavior change for non-team sessions.
- [x] Proposal Roadmap table updated in the same commit. Browser UAT also passed (wizard → provisioning → roster → member terminal, via `dev:ui` + Playwright).
