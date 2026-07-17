# Proposal: tmux-powered Agent Teams (custom, self-hosted "team agents")

**Status**: SOURCE OF TRUTH — vision + living roadmap. Each etapa below is its own tlc spec in a
subfolder; when an etapa's status changes (spec'd → in progress → shipped), update the Roadmap
table here IN THE SAME commit. This file is where anyone answers: what exists, what's next, what's missing.
**Prototype (validated UX)**: `prototypes/mockups/tmux-agent-teams/0-journey.html` (interactive) + static views
**Builds on**: `.specs/features/tmux-backend/` (the private tmux server we already run + harden)
**Related**: `packages/agent-host/src/backends/tmux.ts`, `src/watchers/*`, `packages/adapters/*`, `src/lib/git.ts`

## Roadmap — etapas (living status)

| Etapa | Folder | Scope (one line) | Depends on | Status |
|---|---|---|---|---|
| 1 · Team core | [`01-team-core/`](01-team-core/spec.md) | Team/Member protocol + TeamManager + wizard manual + roster básico + role instructions built-in | tmux-backend (shipped) | ✅ Shipped 2026-07-15 ([tasks](01-team-core/tasks.md)) |
| 1b · Adopt workspace | [`team-adopt-workspace/`](team-adopt-workspace/spec.md) | Team can run in an EXISTING workspace, not only a fresh `team/<slug>` — spec-driven: author specs in a worktree, run the team THERE (one branch, no merge phase) | 1 | ✅ Shipped 2026-07-16 ([tasks](team-adopt-workspace/tasks.md)) |
| 2 · Observability | [`02-observability/`](02-observability/spec.md) | pipe-pane transcript watcher + activity/silence (waiting/working) + capture-pane thumbnail + drawer timeline | 1 | ✅ Shipped 2026-07-16 ([tasks](02-observability/tasks.md)) |
| 3 · Control | [`03-control/`](03-control/spec.md) | send to one · broadcast · interrupt · respawn from the UI | 1, 2 (drawer/roster surfaces + settle) | ✅ Shipped 2026-07-16 ([tasks](03-control/tasks.md)) |
| 4 · Coordination | [`04-coordination/`](04-coordination/spec.md) ([design](04-coordination/design.md) · [tasks](04-coordination/tasks.md)) | typed lifecycle gates on a **marker-file + `fs.watch`** substrate (daemon-owned truth on `TeamInfo.gates`, broadcast via `team.updated`; `wait-for`/`-CC` unused) + gate bar + reviewer flow (cyclic reject) + gated merge step | 1, 2 | ✅ Implemented — scaffold + [4b](04b-coordination-hardening/spec.md) hardening; `coord-e2e` green |
| 4b · Coordination hardening | [`04b-coordination-hardening/`](04b-coordination-hardening/spec.md) ([design](04b-coordination-hardening/design.md) · [tasks](04b-coordination-hardening/tasks.md)) | close the etapa-4 scaffold→real gap: **lead deadlocks the build gate** (lead is a build slot but its template never signals → merge never unblocks, fires on every team), slug-mismatch marker bug + de-dup collision (silent hang), single persisted member slug as the one identity, durable `failed-<slug>` marker (+ opt-in tmux `pane-died` accelerator), honest reviewer degradation on empty `ownedPaths`, `.moide/bin/gate` helper, reproducible real-agent e2e | 4 | ✅ Implemented 2026-07-16 — typecheck + unit + `coord-e2e` green (T1–T7, T9) |
| 4c · Plan gate | [`04c-plan-gate/`](04c-plan-gate/spec.md) | Close the vacuous `plan` gate: born `open` holding the lead when the team has workers; the lead releases via `gate plan` → daemon sends "▶ Plano liberado" to workers (which wait per their role template). Independent of build/review/merge — no new deadlock path (soft hold) | 4b | ✅ Implemented 2026-07-17 — typecheck + `plan-gate-e2e` + `coord-e2e` green |
| 5 · Auto-composition | [`05-auto-composition/`](05-auto-composition/spec.md) ([design](05-auto-composition/design.md) · [tasks](05-auto-composition/tasks.md)) | context sources → proposed team: planner one-shot (`team-suggest.ts`) + **deterministic `tasks.md` tier** (`lib/compose-tasks.ts` — disjoint file-ownership subgraphs = fronts, no LLM) behind a router; **`ownedPaths` provenance threaded end-to-end** (the keystone — now feeds 4b's per-front reviewer `git diff -- <paths>`) + worker-count cap setting (`maxWorkers`) + optional tmux `@owns` | 1, 4b (reviewer is the consumer) | ✅ Implemented 2026-07-16 — typecheck + 52 unit + `compose-e2e` + `coord-e2e` green (T1–T10) |
| 6 · Role settings | [`06-role-settings/`](06-role-settings/spec.md) ([design](06-role-settings/design.md) · [tasks](06-role-settings/tasks.md)) | Settings → Times (3 global role templates, editable) + per-team override on the team record; resolved per-member verbatim > per-team > global > built-in, **frozen at create** (editing templates never rewrites a live team). One `resolveRoleTemplate` + reused `RoleTemplatesEditor`; injection unchanged (`--append-system-prompt`) | 1 | ✅ Implemented 2026-07-17 — 4/4 typecheck + 60 unit + role-templates-e2e green (T1–T12) |

Mapping to the journey prototype: etapa 1 = the spine (wizard → provision → roster);
2–4 = the cockpit's live signals and actions; 5 = the "contexto → agentes" section; 6 = the
instruction editor shortcut. The old P0–P4 phasing is superseded by this table.

## Thesis

We already run a **private tmux server** as a persistence backend. tmux is not only persistence —
it is a full **programmatic control + observability substrate**. The same server that keeps a
session alive across daemon restarts can also: spawn N agents, route input to any one of them,
broadcast to all, and stream/snapshot exactly *what each one is doing right now* and *what it did*.

That is precisely the gap "Claude team agents" fills — except we build it **fully custom on our
side**: local, provider-mixed (Claude Code + Codex + Gemini + shell), typed, with a real GUI
cockpit and total observability. No hosted black box.

A **Team** is a daemon-level grouping; each **member = its own tmux session**
(`<team>--<member>`, tagged `@team`/`@role`) running an `AgentAdapter` launch. moIDE is the
orchestrator that spawns, routes, and continuously observes. (One shared session with a window per
member was rejected in etapa 1: our private config sets `prefix None`, making windows
non-navigable on external attach; per-member sessions reuse the driver unchanged.)

## What tmux actually gives us (capability map)

| Need | tmux primitive | Unlocks |
|---|---|---|
| Spawn / topology | `new-session`, `new-window`, `split-window`, `respawn-pane -k` | dynamic team layout; restart a dead agent in place — NO command arg re-runs the ORIGINAL argv with the session env re-merged, scrollback kept (etapa-3 research) |
| Send input to ONE agent | `send-keys -t <pane>` (`-l` literal + separate `Enter`; `paste-buffer -p` for multiline/large) | per-agent chat box; interrupt with adapter bytes (`send-keys -H`) |
| Broadcast to ALL agents | daemon-side fan-out of `send-keys`/`paste-buffer` per member | "team, stop and rebase on main" — `synchronize-panes` is a WINDOW option, inapplicable across our per-member sessions (etapa-3 research) |
| **Live: what IS being done** | `pipe-pane 'cat >> log'` (stop-then-start; `-o` banned) | full raw transcript stream per pane, poll-free — the observability backbone |
| Agent state: working/idle/waiting | `monitor-activity`, `monitor-silence <s>` + `alert-activity`/`alert-silence` hooks | status badge without scraping the screen |
| On-demand view w/o attaching | `capture-pane -p -e -J -S -` | live thumbnail/preview of every agent in a grid |
| Structured state | `display-message -p -F '#{...}'` | `pane_current_command`, `pane_pid`, `pane_title` (OSC task), `pane_dead_status` (real exit), `pane_in_mode` |
| **Event feed (no polling)** | hooks via `set-hook -g … run-shell` | `pane-died`, `pane-exited`, `alert-activity`, `alert-silence`, `client-attached`, `session-closed`, `window-linked`… |
| Multiplexed event feed (alt) | control mode `-CC` `%`-notifications | one connection → `%output <paneid>`, `%window-add`, `%session-changed`, `%pane-mode-changed`, `%begin/%end/%error` blocks |
| Coordination / handoff | `wait-for -L/-U/-S <channel>` | barriers: planner done → workers start |
| Shared artifacts | `set-buffer` / `paste-buffer` | pass a diff/plan between agents |
| App metadata on tmux objects | `@user-options` (`set -p @role planner`, `show-options -pv @role`) | store role, task id, adapter, spawn time per pane/session |

## The observability layer (the core of the ask)

Three tiers, poll-free where possible. "What is being done" + "what was done", per agent.

1. **Live transcript** — `pipe-pane` per member → append log the daemon tails. Mirror the existing
   watcher pattern (`usage-watcher` / `title-watcher` / `exit-watcher`). Feeds a per-agent activity
   timeline in the UI. This is *what is being done*, streamed.
2. **State** — status badge (working / idle / waiting-for-input / exited N), current command,
   context-% (existing `usage-watcher`), title = current task (existing `title-watcher`,
   needs `set-titles on` — already in our tmux config).
   ⚠️ Correction from the tmux wiki (Alerts): the alert flag is only set when the window is NOT
   the current window — our members are single-window detached sessions, so their window is
   always current and `alert-activity`/`alert-silence` may never fire. Derive working/silence
   from **pipe-pane transcript file growth** instead (tier 1 already creates it): file growing =
   working, no growth for N s = idle. Fewer moving parts, no tmux alert machinery. Attention
   ("agent wants input") rides the same bytes: BEL in the stream, EXCLUDING OSC-terminator BELs
   (`ESC ] … BEL` title updates) — best-effort, only when the agent actually emits a bell.
3. **Snapshot** — `capture-pane` for a live thumbnail of every agent in a grid, no attach needed.

**"What was done"** = persisted transcript (pipe-pane log + scrollback) **+ the workspace branch
diff, attributable per front** (each member owns disjoint paths, so `git diff -- <owned paths>`
splits the single diff by member; `lib/git.ts` already does worktree ops) **+** real exit code
(`pane_dead_status`, already wired via `exit-watcher`).
**"What is being done"** = live pipe-pane tail + activity/silence state + OSC title.

## The control layer

- Spawn / kill / respawn members.
- **Route**: `send-keys` to a member (a chat box per agent).
- **Broadcast**: one directive to all (fan-out or `synchronize-panes`).
- **Interrupt**: send `C-c` / `Escape` to a stuck agent.
- Read-only observe vs interactive external attach — we already emit `SessionInfo.attachCommand`.

## Team ⇄ Workspace: ONE worktree by default

A team anchors to a **workspace** — the concept moIDE already has (workspace = worktree + branch,
via `workspace-manager` + `lib/git.ts`). The whole team (lead + workers + reviewer) runs **inside
that single worktree**; isolation comes from **disjoint file ownership** (the fronts the
auto-composition derives from the task graph), not from git.

That worktree can be **freshly minted** (`team/<slug>` off a base branch) OR an **existing
workspace the user adopts** (etapa 1b): the spec-driven flow is author specs in a worktree, then
run the team THERE — implementation lands on that same branch, one diff, no merge phase. A
workspace carries no session reference (N sessions per worktree, matched by `cwd`), so team members
coexist with whatever session is already there.

Why not worktree-per-member (the prior-art default): N worktrees = N × disk + N × `pnpm install`
(node_modules per checkout — heavy in a pnpm workspace), a merge phase at the end that just moves
conflicts instead of avoiding them, and N diffs to review. Single-worktree gives: one install, one
branch, **one diff**, no merge phase, and the lead sees workers' edits live on the shared
filesystem (which doubles as a coordination channel). This is also empirically how this repo's own
features were built with parallel agents — same checkout, disjoint directory ownership, zero
collisions.

Rules that make it safe:
- Fronts must be **disjoint by file ownership** (auto-composition enforces; lead arbitrates violations).
- **Workers edit, they don't commit** — only the lead (or the user) touches the git index; avoids
  index/stage races. Alternative: lead serializes commits per front.
- **If two fronts collide, that's a decomposition bug**: re-split the fronts or serialize them.
  No per-member worktrees — an escape hatch here would reintroduce the merge phase by the back door.

## Coordination primitives (later phase)

> **Etapa 4 design update:** gates are built on a **marker-file + `fs.watch`** substrate, not
> `wait-for`. tmux `wait-for -S` is ephemeral (signal dropped if no client is waiting — tmux(1)
> confirmed), so it can't be the source of truth; the daemon owns durable gate state and `fs.watch`
> is already the poll-free live path. `wait-for` and control-mode `-CC` remain optional *off-host*
> nudges only. See `04-coordination/design.md`. The bullets below are the original vision; the marker
> substrate supersedes the `wait-for` mechanics.
>
> **Etapa 4b research update (tmux(1), this pass):** member failure gets a durable `failed-<slug>`
> marker on the same substrate (etapa-4 kept it in-memory only, so a restart re-read a dead worker as
> `waiting`). tmux `pane-died` — *"Run when the program running in a pane exits, but remain-on-exit is
> on so the pane has not closed"* — matches our `remain-on-exit on` members exactly, so an opt-in
> `set-hook pane-died 'run-shell -b …#{pane_dead_status}…'` writes that marker at death-time as a
> latency accelerator; the daemon-written marker stays the provider-blind truth. `pane-exited` is NOT
> used (it races the client-exit path). Note: the `plan` gate was **vacuously satisfied** through etapa 5 (which shipped
> auto-composition, not this hold); the real plan→build hold landed in **etapa 4c** (`plan`
> born `open` holding the lead when the team has workers; `gate plan` releases them). See
> `04c-plan-gate/spec.md`. See `04b-coordination-hardening/design.md`.

- `wait-for` channels for handoff barriers (planner → workers → reviewer).
- Shared buffer / scratch file for artifacts (plus the shared worktree filesystem itself).
- An optional **lead/orchestrator** pane that itself `send-keys` to worker panes = a fully custom,
  local, provider-mixed agent-team.

## Auto-composition from context (team size proposed, not typed)

> **Etapa 5 status (2026-07-16, implemented — T1–T10):** BOTH tiers now ship behind a router in
> `team-suggest.ts`. **Deterministic tier** (`lib/compose-tasks.ts`, unit-tested): a single
> tlc-`tasks.md` context is parsed into disjoint file-ownership fronts with NO agent call —
> instant, explainable (`taskRefs` + `rationale` per front), shared-dependency roots go to the
> lead; low-confidence parse falls back to the planner. **Planner tier** (the prior scaffold):
> unstructured context still runs the adapter CLI headless (`claude -p --output-format
> stream-json`), now also emitting `ownedPaths`. Both honor the **`maxWorkers`** cap
> (`AppSettings.teamComposition`, default 5). **Keystone shipped:** a member's `ownedPaths` is
> threaded end-to-end (suggestion → wizard `MemberDraft`, editable → `team.create` →
> `TeamMemberInfo.ownedPaths` → `renderInstruction`), so 4b's per-front reviewer `git diff --
> <paths>` (HARD-05) — which sat inert with no producer — now lights up with no gate-manager
> change; proven by `compose-e2e` (real daemon: tasks.md → members carry the composed paths).
> Ownership is also mirrored to a tmux `@owns` user-option (visibility only; `TeamInfo` stays
> truth). tmux is upstream-irrelevant to the tiers themselves (deterministic = pure parse;
> planner = a throwaway `child_process`, not a session). See `05-auto-composition/design.md`.

Instead of the user hand-picking N members, the wizard accepts **context sources** (spec.md,
tasks.md, a folder of .md, a Notion page URL) and proposes the composition. Two tiers:

1. **Deterministic** — when the context is a structured `tasks.md` (tlc format: deps + `[P]`
   markers + file ownership), parse the dependency graph directly: disjoint file-ownership
   subgraphs = independent fronts = worker count. No LLM call, instant, explainable
   ("worker-daemon ← T2–T7 because they own `agent-host/**` and nothing else touches it").
2. **Planner agent** — for unstructured context (prose spec, README, Notion), run the adapter's
   **headless one-shot mode** (`claude -p --output-format json`, `codex exec`, …) with the context
   and a fixed instruction: "split into independent workstreams, return TeamPlan JSON". Output is
   zod-validated (`TeamPlanSchema`: members[] {name, role, adapter?, rationale, taskRefs[],
   ownedPaths[]} + maxParallelism + notes). Malformed → fall back to manual.

Rules: the proposal is **always editable** before create (user stays in command); every member
carries **provenance** (which tasks/sections it owns) so the composition is auditable; worker
count is capped by a user setting (default = detected fronts, max 5); the planner call is
provider-agnostic — whichever adapter the user picks (or the cheapest available) does the planning.
Common dependency roots (e.g. a shared `protocol` task that blocks everything) go to the **lead**,
not a worker — same pattern we used implementing the tmux-backend feature itself.

## Role instructions (how each member knows its job)

> **Etapa 6 status (2026-07-17, implemented — T1–T12):** the built-in role templates are now
> **editable globally** (Settings → Role templates, `AppSettings.roleInstructions`) and
> **overridable per-team** (`TeamInfo.roleInstructions`, a wizard collapsible on `team.create`),
> resolved by one pure `resolveRoleTemplate` (per-team > global > built-in) beneath the pre-existing
> per-member verbatim override. Resolution + render happen **once at create** and freeze on
> `renderedInstruction`, so editing a template never disturbs a running team. One reusable
> `RoleTemplatesEditor` backs both the Settings section and the wizard. Injection unchanged
> (`--append-system-prompt`); tmux is upstream-irrelevant (an optional `@role-source` user-option
> mirror, reusing etapa-5's `@owns` path, was speced but is not required). See
> `06-role-settings/design.md`.

Two instruction layers, injected differently:

1. **Role instruction** — a stable markdown template per role (lead/worker/reviewer) owning the
   TEAM PROTOCOL: workers edit but never commit; stay inside owned paths; signal
   `wait-for build-<name>` when done + typecheck green; lead serializes commits and re-splits
   colliding fronts; reviewer waits for the build gate and reviews the single branch diff per
   front. Injected at **launch** via the adapter's mechanism — Claude Code:
   `--append-system-prompt` with the rendered template. `AgentAdapter.launch()` grows an optional
   `roleInstruction` input; each adapter maps it to its own flag (or ignores it — shell).
2. **Front assignment** — dynamic, per member, from auto-composition (taskRefs + ownedPaths +
   context sources). Delivered as the **first message** after spawn via `send-keys -l` (or
   `load-buffer`/`paste-buffer` for large payloads).

Why not CLAUDE.md: all members share one worktree, so a file can't differentiate members;
launch flag + first message can.

**Customization (shipped etapa 6)** — a member's launch instruction resolves by precedence,
**once at team create** and then frozen on `TeamMemberInfo.renderedInstruction` (a respawn reuses
that exact text — editing a template never rewrites a live team): **per-member verbatim override**
(wizard per-member editor) > **per-team override** (`TeamInfo.roleInstructions`, a wizard collapsible
that rides `team.create`) > **global templates** (`AppSettings.roleInstructions`, 3 markdown
templates editable in Settings → Role templates, zod `.default({})` so old settings.json still parse)
> **built-in defaults**. The three template tiers are resolved by one pure `resolveRoleTemplate`
(protocol) and rendered by `renderInstruction`; the per-member verbatim override is used as-is.
Templates support variables: `{{team}} {{workspace}} {{branch}} {{name}} {{nameSlug}} {{front}}
{{ownedPaths}}` (note `{{nameSlug}}` — the renderer injects it for gate marker filenames). Injection
is unchanged (`--append-system-prompt`); no adapter change. A blank template at any tier falls through
to the next.

## Provider-agnostic (non-negotiable — see project memory)

Everything above rides the existing `AgentAdapter` + `SessionBackendDriver` seams. tmux primitives
are **provider-blind** — they see bytes + pids, not "Claude". Per-adapter specifics (context-% via
Claude statusline; Codex/Gemini equivalents or empty) fill **optional** `SessionInfo` fields; the
Team/orchestration protocol stays generic. Never bake Claude assumptions into the core.

**The seam lives in the code, not the UI.** The UI only surfaces adapters that are actually
installed/detected (today: Claude Code + shell, from `builtinAdapters` + `detect()`). No phantom
"Codex/Gemini" options ship before those adapters exist — when a new adapter lands in the registry
and detects, it appears in every picker automatically.

## Scripting rules (from tmux wiki Advanced Use — bake into every etapa)

- **Target by immutable ID, never by name**: `$n` sessions, `@n` windows, `%n` panes — capture at
  create time (`-PF '#{session_id}'`). Names are for humans/attachCommand only.
- **Inside a pane, plain `tmux` self-resolves the private socket** via `$TMUX`; `$TMUX_PANE` gives
  the pane ID. Role templates and in-pane scripts never hardcode `-L moide`.
- **`pipe-pane -o` is a TOGGLE** (wiki: "starting if it is not already started, otherwise
  stopping it") — a pipe armed before a daemon restart survives it, so `-o` on re-arm would turn
  the transcript OFF. Arm/re-arm is always stop-then-start (bare `pipe-pane`, then the start form).
- **`pipe-pane -I` is BANNED for input injection** (etapa-3 research): "a pane may only be
  connected to one command at a time, any existing pipe is closed" — arming `-I` would silently
  kill the transcript pipe. Injection is always `send-keys`/`paste-buffer`. `send-keys -H` sends
  raw hex bytes (control chars without key-name games) — the interrupt path.
- **Dead-pane ordering law**: tmux ≥3.3 rejects `pipe-pane` and ≥3.4 rejects `paste-buffer` on a
  dead pane — any flow touching a dead member goes respawn → re-arm pipe → paste, in that order.
  (The pipe itself survives death AND respawn — source-verified — so the re-arm is belt-and-braces.)
- **A respawnable member must NOT be `kill-session`ed on exit** (etapa-3, e2e-discovered): with
  `remain-on-exit on`, a program's exit leaves a *dead pane* the daemon can `respawn-pane`, but the
  etapa-2 exit-reaping killed the session outright — nothing to revive. Fix: on natural exit,
  **detach our attach client** (kill the pty, keep the session); reap the lingering dead pane on
  `remove()` + a boot orphan-session sweep. User-kill still ends the session (flows via the client's
  own exit, not the pane-died hook).
- **`paste-buffer -p` always**: bracket codes are inserted "if the application has requested
  bracketed paste mode" — conditional, so it's atomic-paste for TUIs (multiline = ONE message)
  and a harmless no-op for plain shells. Use unique NAMED buffers (`-b`, exempt from
  buffer-limit, paste doesn't consume) + `delete-buffer`; NEVER `-w` (OSC-52 clipboard leak).
- A whole `send-keys` command must fit tmux's ~16 KB imsg frame — large payloads always go via
  `load-buffer -` (stdin) + `paste-buffer`.
- **Never-attached sessions keep their spawn geometry** (`default-size`, 80x24 unless `-x/-y` at
  create) — `capture-pane` previews of detached members render at that size; honest, not a bug.
- Validate the generated private tmux.conf with `source-file -n` (parse-only) in tests/doctor.

## Control mode (`-CC`): reconsider — but only here

We rejected `-CC` for *single-pane embedding* (correct — it fights xterm.js). For a multi-agent
feed it LOOKED like the natural fit — but etapa-2 research (2026-07-16) found the killer
constraint on the wiki: **`%output` flows only for the control client's ATTACHED session** ("Any
output in any pane in any window in the attached session"). Our members are separate sessions
(etapa-1 thesis), so one event bus per team is impossible — it degrades to one control client per
member, which is no better than one `pipe-pane` file per member (and worse: octal-unescape,
`%begin/%end` parsing, pause bookkeeping). Etapa 2 therefore ships on pipe-pane files; the spike
below stays only for a hypothetical single-session-many-panes future. Two features would make that
spike workable (wiki Control Mode):
**flow control** (`refresh-client -f pause-after=N`, `%extended-output` with lag, `%pause`/
`%continue`, `refresh-client -A` to resume/disable per pane) solves slow-consumer backpressure;
**format subscriptions** (`refresh-client -B name:%*:format` → `%subscription-changed`, at most
1/s) replace state polling entirely.

## Prior art — steal the gotchas, don't reinvent

Field is mature (2025–2026): primeline `claude-tmux-orchestration`, `Jedward23`/`absmartly`
Tmux-Orchestrator, **NTM** (Named Tmux Manager — named sessions, broadcast, conflict detection,
TUI), multi-agent-shogun, claude-squad, Composio, Agentrooms. Hard-won lessons to adopt:

- `send-keys -l` (literal) **+ a separate `Enter`** — special chars in prompts break otherwise.
- **Strip ANSI / cursor codes** before any regex on `capture-pane` output (agent TUIs are noisy).
- Adaptive heartbeat cadence (their pattern: 30s stuck / 120s normal / 300s idle) — but we can be
  **event-driven via hooks** instead of polling. That's our advantage.
- Each worker = a full agent session (own context window, hooks, MCP) — not a sub-process toy.

**Our differentiator**: a real GUI cockpit + typed zod protocol + persistence/reconcile +
provider-agnostic core — versus their CLI/TUI scripts.

## What we already have (leverage, don't rebuild)

- Private tmux server (`tmux.ts`) + `reconcile()` persistence (survives daemon restart — proven).
- Watcher pattern (`usage`/`title`/`exit`) — clone for pipe-pane transcript + activity/silence.
- `AgentAdapter` registry (multi-provider) + `SessionBackendDriver` seam.
- workspace = worktree + branch (`workspace-manager` + `lib/git.ts`) — the team's anchor.
- Typed protocol (zod) — extend with generic `Team` / `Member` entities.

## Possible future spike (not an etapa)

- Control-mode (`-CC`) feed replacing the pipe-pane/hook fan-out — see "Control mode" section.
  Only worth it if the per-member watcher fan-out shows real cost at N>5 members.

## Risks / constraints

- **ANSI-heavy TUI output** (Claude Code) is hard to parse → prefer *state signals* (hooks, OSC
  title, statusline JSON) for machine decisions; use the transcript for the *human* view, not regex.
- **`send-keys` with large prompts** → use `load-buffer`/`paste-buffer` or `-l` literal, not naive typing.
- **Windows**: tmux is Unix-only → teams are a tmux-backend feature; pty backend gets a degraded /
  no-team mode. Document it.
- **Not Anthropic-hosted** → BYOK per adapter (existing security posture; never persist keys plaintext).

## Sources

- [Control Mode · tmux/tmux Wiki](https://github.com/tmux/tmux/wiki/Control-Mode)
- [Hooks and Notifications · tmux/tmux (DeepWiki)](https://deepwiki.com/tmux/tmux/7.2-hooks-and-notifications)
- [tmux(1) manual](https://man7.org/linux/man-pages/man1/tmux.1.html)
- [Claude Code tmux Orchestration — primeline](https://primeline.cc/blog/tmux-orchestration) · [repo](https://github.com/primeline-ai/claude-tmux-orchestration)
- [Multi-Agent Claude Code Team with tmux — EPAM](https://www.epam.com/insights/ai/blogs/step-by-step-guide-to-building-a-multi-agent-claude-code-ai-development-team)
- [absmartly/Tmux-Orchestrator](https://github.com/absmartly/Tmux-Orchestrator) · [Jedward23/Tmux-Orchestrator](https://github.com/Jedward23/Tmux-Orchestrator)
- [NTM review — vibecoding](https://vibecoding.app/blog/ntm-review)
- [awesome-agent-orchestrators](https://github.com/andyrewlee/awesome-agent-orchestrators)
