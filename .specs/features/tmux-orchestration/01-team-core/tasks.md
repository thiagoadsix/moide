# Team Core — Tasks (etapa 1)

**Spec**: `.specs/features/tmux-orchestration/01-team-core/spec.md` (Approved)
**Design**: inline in spec + `../proposal.md` (architecture decisions already locked there; no separate design.md)
**Status**: Done — all 17 tasks executed 2026-07-15 (T1–T16 via parallel subagent workflow, T17 validated live: WS e2e + tmux asserts + daemon-restart reconcile + pty gating + browser UAT). Notable deltas from plan: T9+T10+T11 landed as one commit (same file); T12 ran after T11 (both touch `index.ts` — the plan's "T12 parallel-safe" note was wrong); `team.create` carries no cols/rows (daemon defaults 80x24, terminal resizes on attach).

## Testing posture (no TESTING.md exists)

Repo has **no unit test framework and no lint** (CLAUDE.md). Automated gates available:

| Gate | Command | When |
|---|---|---|
| quick | `pnpm -r typecheck` | every task |
| smoke | `pnpm --filter @moide/agent-host smoke` (daemon must be running) | daemon-touching tasks |
| manual | spec "Independent Test" scripts (real tmux + `claude`) | T17 |

All tasks therefore carry `Tests: none` legitimately — the coverage matrix for this repo is
"typecheck + smoke + manual", not deferral.

## Decisions resolved at task-planning time

- **D1 — session naming keeps the prefix**: real tmux name = `<SESSION_PREFIX><team>--<member>`
  (e.g. `moide-golden-reef--orchestrator`). The prefix is the daemon's namespace for its own
  sessions (reconcile/orphan sweep key off it); dropping it for teams would break that. Spec's
  independent test reads accordingly.
- **D2 — worktree path**: teams reuse the existing worktree layout — `.worktrees/<slugBranch('team/<team>')>`
  (or `Settings.git.worktreesDir`). Spec's `wt/<team>` was prototype shorthand.
- **D3 — canonical tmux target**: spawn captures `#{session_id}` (`-PF`). It is held daemon-side
  (ManagedSession + team record) and used for `sendKeys` targeting. The existing name-keyed
  mechanics (`.exit` files, reattach, attachCommand) are untouched — the exit-watcher hook writes
  `<session_name>.exit`, and renaming that contract is out of scope.
- **D4 — front-text delivery timing**: sent right after spawn via detached `send-keys`. If the
  agent TUI isn't ready, delivery is best-effort in etapa 1; robust readiness detection is
  etapa 2 (pipe-pane). Documented limitation, not a bug.
- **D5 — template language**: role instruction templates in pt-BR (matches prototype `ROLE_INSTR`
  and the app's user-facing-strings convention).

---

## Execution Plan

### Phase 1 — Contracts & primitives

```
T1 ──→ T2
T3 [P]   T4 ──→ T5   T6 [P]
```

### Phase 2 — Daemon core

```
T3, T4 ──→ T7 ─┐
T8 [P] ────────┼──→ T9 ──→ T10 ──→ T11
T1, T6 ────────┘         (T2, T9) ──→ T12
```

### Phase 3 — UI (sequential — shared App.tsx / translations.ts)

```
T2 ──→ T13 ──→ T14 ──→ T15 ──→ T16
```

### Phase 4 — Validation

```
all ──→ T17
```

---

## Task Breakdown

### T1: Team entities in protocol

**What**: `TeamRoleSchema` (`'lead' | 'worker' | 'reviewer'`), `TeamMemberInfoSchema`
(id, name, role, sessionId, front `.optional()`, renderedInstruction, spawnStatus
`'running' | 'failed-to-start'`), `TeamInfoSchema` (id, name, workspaceId, branch, baseBranch,
members array, status `'active' | 'ended'`, createdAt) + inferred types.
**Where**: `packages/protocol/src/entities.ts`
**Depends on**: None
**Reuses**: schema style of `SessionInfoSchema` / `WorkspaceInfoSchema` (doc comments explaining
nullable/optional semantics); `slugBranch` stays the slug authority.
**Requirement**: TEAM-01

**Tools**: MCP: NONE · Skill: NONE

**Done when**:
- [ ] Schemas exported from `entities.ts` (barrel re-exports them automatically via `index.ts`)
- [ ] `renderedInstruction` persisted per member (TEAM-08 AC2 needs it verbatim at respawn)
- [ ] Gate: `pnpm -r typecheck`

**Tests**: none · **Gate**: quick
**Commit**: `feat(protocol): team entities (TeamInfo/TeamMemberInfo)`

---

### T2: Team wire messages

**What**: client messages `team.create` (requestId, name, repoPath, baseBranch, members
`{name, role, front?}[]`) and `team.list` (requestId); server messages `team.created`
(requestId, team), `team.list.result` (requestId, teams), `team.updated` (team). Errors reuse the
existing typed `error` message.
**Where**: `packages/protocol/src/messages/client.ts`, `packages/protocol/src/messages/server.ts`
**Depends on**: T1
**Reuses**: discriminated-union style of `workspace.create`/`workspace.created` (requestId pairing).
**Requirement**: TEAM-01

**Tools**: MCP: NONE · Skill: NONE

**Done when**:
- [ ] Both unions extended; `parseClientMessage`/`parseServerMessage` accept the new frames
- [ ] No `team.remove` / `team.broadcast` etc. — out of scope (etapas 3+)
- [ ] Gate: `pnpm -r typecheck`

**Tests**: none · **Gate**: quick
**Commit**: `feat(protocol): team.* client/server messages`

---

### T3: `roleInstruction` through the adapter seam [P]

**What**: `AgentAdapter.launch()` opts gain optional `roleInstruction?: string`; claude-code maps
it to `--append-system-prompt <rendered>`; shell adapter ignores it (no change needed beyond the
type being optional).
**Where**: `packages/adapters/src/types.ts`, `packages/adapters/src/claude-code.ts`
**Depends on**: None
**Reuses**: existing `launch` opts pattern (`captureUsage` is the precedent for an optional,
adapter-ignorable input).
**Requirement**: TEAM-03 (AC1, AC2)

**Tools**: MCP: NONE · Skill: NONE

**Done when**:
- [ ] claude-code appends `--append-system-prompt` only when `roleInstruction` is non-empty
- [ ] Core stays adapter-generic: no team/role vocabulary in `types.ts` beyond the one opt
- [ ] Gate: `pnpm -r typecheck`

**Tests**: none · **Gate**: quick
**Commit**: `feat(adapters): optional roleInstruction launch input`

---

### T4: tmux driver — named spawn, `@` tags, `#{session_id}` capture

**What**: `SpawnOptions` gains `sessionName?: string` and `tags?: Record<string, string>`;
`tmuxDriver.spawn` uses `sessionName` (still prefixed, D1) instead of a UUID when provided,
switches to `new-session -PF '#{session_id}'` to capture the immutable id, sets each tag as a
session user option (`set-option -t <$id> @<key> <value>`), and exposes the captured id as
`BackendSession.nativeId?: string`.
**Where**: `packages/agent-host/src/backends/types.ts`, `packages/agent-host/src/backends/tmux.ts`
**Depends on**: None
**Reuses**: `serverFlags()`/`run()` helpers; `execFileSync` stdout already available for `-P` output.
**Requirement**: TEAM-02 (AC2)

**Tools**: MCP: NONE · Skill: NONE

**Done when**:
- [ ] Non-team spawns behave byte-identically (no `sessionName`/`tags` → UUID name, no `set-option`)
- [ ] `nativeId` is the `$n` id, `backendSessionId` remains the name (D3 — exit files/reattach intact)
- [ ] pty driver: both fields ignored; `nativeId` undefined
- [ ] Gate: `pnpm -r typecheck` + smoke (non-team session round-trips)

**Tests**: none · **Gate**: quick + smoke
**Commit**: `feat(agent-host): tmux spawn with name, @tags, session_id capture`

---

### T5: tmux driver — `sendKeys()`

**What**: optional driver method `sendKeys(target: string, text: string): Promise<void>` —
`send-keys -t <target> -l <text>` then a separate `send-keys -t <target> Enter`; for text > 500
chars, `load-buffer -` (stdin) + `paste-buffer -dpr -t <target>` + Enter. Works fully detached
(no client attached).
**Where**: `packages/agent-host/src/backends/types.ts`, `packages/agent-host/src/backends/tmux.ts`
**Depends on**: T4 (same files — sequential to avoid conflicts; targets take the `$n` id from T4)
**Reuses**: `run()` helper; spec TEAM-03 AC5 note (never hardcode `-L` outside `serverFlags()`).
**Requirement**: TEAM-04

**Tools**: MCP: NONE · Skill: NONE

**Done when**:
- [ ] Literal flag `-l` used (no key-name interpretation); Enter sent as separate call
- [ ] >500-char path goes through paste-buffer (stdin, never argv — argv leaks via `ps`)
- [ ] Optional on `SessionBackendDriver` (pty omits it)
- [ ] Gate: `pnpm -r typecheck`

**Tests**: none · **Gate**: quick
**Commit**: `feat(agent-host): tmux sendKeys (literal + paste-buffer)`

---

### T6: Built-in role templates + renderer [P]

**What**: new module with the three built-in templates (pt-BR, D5) encoding the single-worktree
protocol — worker: stay in owned paths, never `git add/commit`; lead: sole committer, serializes
commits; reviewer: reviews `team/<team>` vs base — plus
`renderInstruction(template, vars)` substituting `{{team}} {{workspace}} {{branch}} {{name}}
{{front}} {{ownedPaths}}` (missing var → empty string, never `undefined` text).
**Where**: `packages/agent-host/src/lib/role-templates.ts` (new)
**Depends on**: None
**Reuses**: prototype `ROLE_INSTR` copy (`prototypes/mockups/tmux-agent-teams/0-journey.html`) as
content baseline.
**Requirement**: TEAM-03 (AC4, AC5)

**Tools**: MCP: NONE · Skill: NONE

**Done when**:
- [ ] Templates mention plain `tmux` only (no `-L moide`) per TEAM-03 AC5
- [ ] Renderer is pure (no I/O) — trivially reusable by etapa 6 Settings
- [ ] Gate: `pnpm -r typecheck`

**Tests**: none · **Gate**: quick
**Commit**: `feat(agent-host): built-in role instruction templates`

---

### T7: SessionManager threading (roleInstruction / sessionName / tags / nativeId)

**What**: `SessionManager.create` opts gain optional `roleInstruction`, `backendSessionName`,
`tags`; threaded to `adapter.launch({ roleInstruction })` and `driver.spawn({ sessionName, tags })`.
`ManagedSession` keeps `nativeId`; expose `backendNativeId(sessionId): string | undefined` for
TeamManager. Persist `nativeId` alongside `backendSessionId` in `sessions.json` so reconcile
restores it.
**Where**: `packages/agent-host/src/managers/session-manager.ts`
**Depends on**: T3, T4
**Reuses**: existing `create()` → `register()` → `persist()` flow; a member IS a session (spec AC3)
— no parallel machinery.
**Requirement**: TEAM-02 (AC3), TEAM-03

**Tools**: MCP: NONE · Skill: NONE

**Done when**:
- [ ] Omitting all new opts → behavior byte-identical for existing sessions
- [ ] `PersistedSession` schema tolerates old files (fields optional)
- [ ] Gate: `pnpm -r typecheck` + smoke

**Tests**: none · **Gate**: quick + smoke
**Commit**: `feat(agent-host): thread team launch inputs through SessionManager`

---

### T8: WorkspaceManager — agent-less workspace core [P]

**What**: extract the worktree-creation core of `WorkspaceManager.create` (validate → realpath →
resolve base → collision checks → `worktreeAdd` → setup scripts) into a reusable method that does
NOT launch the bundled agent session, returning `{ workspace, setupDone: Promise<...> }`. Existing
`create()` becomes core + agent launch — zero behavior change for the current flow.
**Where**: `packages/agent-host/src/managers/workspace-manager.ts`
**Depends on**: None
**Reuses**: everything already in `create()`/`launchWithSetup()`; `lib/git.ts` untouched.
**Requirement**: TEAM-02 (AC2)

**Tools**: MCP: NONE · Skill: NONE

**Done when**:
- [ ] `workspace.create` wire behavior unchanged (still returns `{workspace, session}`)
- [ ] Core rejects with the same typed `WorkspaceError` codes as today
- [ ] Gate: `pnpm -r typecheck` + smoke

**Tests**: none · **Gate**: quick + smoke
**Commit**: `refactor(agent-host): split agent-less workspace core from create()`

---

### T9: TeamManager — create (validation, spawn fan-out, partial failure)

**What**: new `TeamManager`: `create()` validates exactly-one-lead (typed error) + slugs the team
name and de-collides against live tmux sessions/worktrees (suffix, never overwrite); calls the T8
workspace core (branch `team/<team>` off base); after setup resolves, spawns each member via
`SessionManager.create` with `backendSessionName = <team>--<member>`, `tags = {team, role, member}`,
`cwd = worktreePath`, `roleInstruction = renderInstruction(...)` (T6). Member spawn failure →
member recorded `failed-to-start`, already-spawned members stay, team record persists, typed
`error` surfaces (spec AC6). Broadcasts `team.updated` as members come up.
**Where**: `packages/agent-host/src/managers/team-manager.ts` (new)
**Depends on**: T1, T6, T7, T8
**Reuses**: manager shape of `workspace-manager.ts` (constructor deps, Subscriber broadcast,
typed Error class); `slugBranch`.
**Requirement**: TEAM-02

**Tools**: MCP: NONE · Skill: NONE

**Done when**:
- [ ] Lead-only team allowed; zero-lead / two-lead rejected daemon-side
- [ ] Each member's rendered instruction + tmux `nativeId` stored on the member record
- [ ] Gate: `pnpm -r typecheck`

**Tests**: none · **Gate**: quick
**Commit**: `feat(agent-host): TeamManager create with partial-failure semantics`

---

### T10: Front text as first message

**What**: in `TeamManager.create`, after a member spawns, deliver its `front` text (when set) via
`driver.sendKeys(nativeId, front)` (T5 handles literal/paste-buffer/Enter). Best-effort per D4;
failures logged, never fail the member.
**Where**: `packages/agent-host/src/managers/team-manager.ts`
**Depends on**: T5, T9
**Reuses**: T5 `sendKeys`.
**Requirement**: TEAM-04

**Tools**: MCP: NONE · Skill: NONE

**Done when**:
- [ ] Sent only when driver exposes `sendKeys` (tmux); front persisted on member either way
- [ ] Gate: `pnpm -r typecheck`

**Tests**: none · **Gate**: quick
**Commit**: `feat(agent-host): deliver front text as member first message`

---

### T11: Team persistence + reconcile

**What**: persist team records to `teams.json` (config dir, same pattern as `sessions.json`);
on boot, after `SessionManager.reconcile()`, regroup: members whose sessions reattached stay
active; if the tmux server died → team marked `ended` (worktree left intact — user's code is
sacred); team record with zero live members → `ended`. Respawn-after-reconcile uses the PERSISTED
`renderedInstruction`, never a re-render.
**Where**: `packages/agent-host/src/managers/team-manager.ts`, wire-in at
`packages/agent-host/src/index.ts`
**Depends on**: T9
**Reuses**: `writeJsonFile`/read patterns from `session-manager.ts` `persist()`; boot order in
`index.ts`.
**Requirement**: TEAM-08

**Tools**: MCP: NONE · Skill: NONE

**Done when**:
- [ ] Daemon restart with live members → team regroups; server death → `ended`, no zombie teams
- [ ] Gate: `pnpm -r typecheck` + smoke
- [ ] Manual: kill daemon, restart, `team.list` returns regrouped team

**Tests**: none · **Gate**: quick + smoke
**Commit**: `feat(agent-host): team persistence + reconcile regroup`

---

### T12: Server routing + pty gating

**What**: route `team.create`/`team.list` in the WS server to TeamManager; when the active driver
is pty (tmux unavailable or `backendPreference='pty'`), `team.create` fails with a typed `error`
(code `teams_require_tmux`); `hello`/capabilities already tell the UI which backend is live.
**Where**: `packages/agent-host/src/server.ts`, `packages/agent-host/src/index.ts`
**Depends on**: T2, T9
**Reuses**: existing `workspace.*` routing shape (requestId → reply, typed error on manager throw).
**Requirement**: TEAM-02, TEAM-09

**Tools**: MCP: NONE · Skill: NONE

**Done when**:
- [ ] Malformed `team.*` frames dropped/answered per existing parse policy
- [ ] pty daemon: `team.create` → typed error; `team.list` still answers (TEAM-09 AC: old teams list)
- [ ] Gate: `pnpm -r typecheck` + smoke

**Tests**: none · **Gate**: quick + smoke
**Commit**: `feat(agent-host): route team.* messages, gate on tmux backend`

---

### T13: UI — team state in App

**What**: App-level team state driven by `ServerMessage` events (`team.created`, `team.updated`,
`team.list.result`), `team.list` on (re)connect, selection state for "team view" alongside the
current session selection.
**Where**: `apps/desktop/src/App.tsx` (+ `apps/desktop/src/lib/daemon.ts` only if a send helper is
needed)
**Depends on**: T2
**Reuses**: existing session-list state machine pattern in `App.tsx` (server-event-driven, no
optimistic state).
**Requirement**: TEAM-06/07 (foundation)

**Tools**: MCP: NONE · Skill: NONE

**Done when**:
- [ ] State updates purely from server events; reconnect refetches
- [ ] Gate: `pnpm -r typecheck`

**Tests**: none · **Gate**: quick
**Commit**: `feat(desktop): team state wired to daemon events`

---

### T14: UI — Sidebar Times tab + attention badge

**What**: Sessões | Times tabs in the sidebar (new `ui/tabs.tsx`); Times tab renders team →
members tree; tab badge (new `ui/badge.tsx`): member count, red when any member `exitCode !== 0`;
"Novo time" entry point — disabled with visible reason (tooltip) when backend is pty. pt-BR
strings in `translations.ts`.
**Where**: `apps/desktop/src/components/Sidebar.tsx`, `apps/desktop/src/i18n/translations.ts`
**Depends on**: T13
**Reuses**: `ui/tabs.tsx` + `ui/badge.tsx` (already added via shadcn, radix-nova); existing
sidebar session-row rendering for member rows; prototype `0-journey.html` tab/badge behavior.
**Requirement**: TEAM-06, TEAM-09 (UI half)

**Tools**: MCP: NONE · Skill: NONE

**Done when**:
- [ ] Badge states: count / red-on-nonzero-exit match prototype
- [ ] pty backend → creation disabled + reason; existing teams still listed
- [ ] Gate: `pnpm -r typecheck`

**Tests**: none · **Gate**: quick
**Commit**: `feat(desktop): sidebar Times tab with attention badge`

---

### T15: UI — team creation wizard

**What**: "Novo time" dialog: team name, base-branch `<select>` fed by real `workspace.branches`,
members list (add/remove/rename; role icons lead/worker/reviewer; exactly-one-lead enforced in
form), optional front text per member, fan-out as the only topology, READ-ONLY formatted plan
preview of the real commands (spec AC5 — not editable), submit → `team.create`. pt-BR strings.
**Where**: `apps/desktop/src/components/TeamWizard.tsx` (new), wired from Sidebar; `translations.ts`
**Depends on**: T14
**Reuses**: `ui/dialog`, `ui/select`, `ui/input`, `ui/label`, `ui/tooltip`, `ui/scroll-area`,
`ui/button`; existing `workspace.branches` request flow; prototype wizard layout (`0-journey.html`)
minus context/auto-compose (etapa 5) and instruction editor (etapa 6).
**Requirement**: TEAM-05

**Tools**: MCP: NONE · Skill: NONE

**Done when**:
- [ ] Branch picker shows real branches; removing last worker allowed (lead-only valid)
- [ ] Plan preview read-only, reflects actual spawn commands/naming (D1/D2)
- [ ] Gate: `pnpm -r typecheck`

**Tests**: none · **Gate**: quick
**Commit**: `feat(desktop): team creation wizard`

---

### T16: UI — roster grid

**What**: main-area roster when a team is selected: one card per member — role icon, name, adapter
label, status from EXISTING signals only (running / exited+code, context-% via `usage`, title via
title-watcher) + the existing copy-attach affordance; card click opens the member as a normal
terminal session (existing `Terminal.tsx` attach/replay). pt-BR strings.
**Where**: `apps/desktop/src/components/TeamRoster.tsx` (new), routing in `App.tsx`;
`translations.ts`
**Depends on**: T13, T15 (sequential — shared `App.tsx`/`translations.ts`)
**Reuses**: `SessionInfo.usage` badge rendering, `attachCommand` affordance, `Terminal.tsx`;
roster card visuals hand-rolled like the rest of the app (decision from component gap analysis).
**Requirement**: TEAM-07

**Tools**: MCP: NONE · Skill: NONE

**Done when**:
- [ ] No invented signals — only running/exited/usage/title (observability = etapa 2)
- [ ] Card click lands in the normal terminal view with replay
- [ ] Gate: `pnpm -r typecheck`

**Tests**: none · **Gate**: quick
**Commit**: `feat(desktop): team roster grid`

---

### T17: End-to-end validation + docs sync

**What**: run the spec's independent tests on macOS with brew tmux + real `claude`:
(1) create "golden-reef" lead+2 workers → `tmux -L moide ls` shows the 3 prefixed sessions with
`@team` set, cwd = team worktree, `git worktree list` shows branch `team/golden-reef`;
(2) ask a worker its standing instructions → reflects worker template with variables;
(3) daemon restart with live team → roster regroups; (4) pty preference → creation blocked with
reason. Full sweep: `pnpm -r typecheck` + smoke + non-team sessions unchanged. Flip spec Status →
Shipped and proposal Roadmap row 1 → ✅ in the SAME commit.
**Where**: manual + `spec.md`, `../proposal.md`
**Depends on**: T1–T16
**Reuses**: spec "Independent Test" scripts; Success Criteria checklist.
**Requirement**: all (TEAM-01..09)

**Tools**: MCP: `playwright` (optional, UI walkthrough) · Skill: NONE

**Done when**:
- [ ] All 4 manual scenarios pass; Success Criteria boxes checked in spec.md
- [ ] Proposal Roadmap updated in same commit
- [ ] Gate: `pnpm -r typecheck` + smoke

**Tests**: manual · **Gate**: full (typecheck + smoke + manual)
**Commit**: `docs(specs): team-core shipped — roadmap + spec status`

---

## Parallel Execution Map

```
Phase 1:  T1 ──→ T2
          T3 [P]              (adapters — disjoint files)
          T4 ──→ T5           (tmux driver — same files, internal sequence)
          T6 [P]              (new file)

Phase 2:  (T3,T4) ─→ T7 ─┐
          T8 [P] ─────────┼─→ T9 ─→ T10 ─→ T11
          (T1,T6) ────────┘
          (T2,T9) ─→ T12      (T12 parallel-safe with T10/T11 — disjoint files — run after T9)

Phase 3:  T13 → T14 → T15 → T16   (sequential: App.tsx + translations.ts shared)

Phase 4:  T17
```

Parallel-safety note: gates are read-only (`typecheck`) — parallelism is constrained ONLY by
shared files, reflected above.

## Diagram-Definition Cross-Check

| Task | Depends on (body) | Diagram | Status |
|---|---|---|---|
| T1 | None | root | ✅ |
| T2 | T1 | T1→T2 | ✅ |
| T3 | None | root [P] | ✅ |
| T4 | None | root | ✅ |
| T5 | T4 | T4→T5 | ✅ |
| T6 | None | root [P] | ✅ |
| T7 | T3, T4 | (T3,T4)→T7 | ✅ |
| T8 | None | root [P] | ✅ |
| T9 | T1, T6, T7, T8 | all four arrows shown | ✅ |
| T10 | T5, T9 | T9→T10 (+T5 via phase 1 done) | ✅ |
| T11 | T9 (after T10 in sequence, same file) | T10→T11 | ✅ |
| T12 | T2, T9 | (T2,T9)→T12 | ✅ |
| T13 | T2 | T2→T13 (phase boundary) | ✅ |
| T14 | T13 | T13→T14 | ✅ |
| T15 | T14 | T14→T15 | ✅ |
| T16 | T13, T15 | T15→T16 | ✅ |
| T17 | T1–T16 | all→T17 | ✅ |

## Test Co-location Validation

No TESTING.md / no test framework (CLAUDE.md). Matrix requirement for every layer = none;
verification = typecheck (+ smoke for daemon, + manual for T17).

| Task | Layer | Matrix requires | Task says | Status |
|---|---|---|---|---|
| T1–T2 | protocol schemas | none | none + quick | ✅ |
| T3 | adapters | none | none + quick | ✅ |
| T4–T5 | backend driver | none | none + quick(+smoke T4) | ✅ |
| T6 | daemon lib | none | none + quick | ✅ |
| T7–T12 | daemon managers/server | none | none + quick + smoke | ✅ |
| T13–T16 | UI | none | none + quick | ✅ |
| T17 | e2e | manual (spec) | manual | ✅ |

## Granularity Check

| Task | Scope | Status |
|---|---|---|
| T1 | 3 cohesive schemas, one file | ✅ |
| T2 | 2 files, one union each | ✅ |
| T3–T8 | one file/module each | ✅ |
| T9 | one new manager (create only — persistence split to T11, front to T10) | ✅ |
| T10–T12 | one concern each | ✅ |
| T13–T16 | one component/state concern each | ✅ |
| T17 | validation only, no code | ✅ |
