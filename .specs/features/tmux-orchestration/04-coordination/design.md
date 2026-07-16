# Coordination Design (etapa 4 de tmux-orchestration)

**Spec**: `.specs/features/tmux-orchestration/04-coordination/spec.md`
**Parent**: `.specs/features/tmux-orchestration/proposal.md`
**Status**: Draft — awaiting approval
**Depends on**: etapa 1 (TeamManager/TeamInfo — spec'd, not yet built) + etapa 2 (transcript + `working`/`silent` signal — **not yet spec'd**). This design names those seams as *planned* interfaces; where etapa 2 is unavailable, the degraded behavior is noted inline.

## tmux research notes (validated against the GitHub wiki + tmux(1))

Findings that shaped the design — sourced this pass, not assumed:

- **`wait-for -S` is ephemeral.** tmux(1): *"When used without options, prevents the client from exiting until woken using `wait-for -S` with the same channel."* No queue — a signal fired with no waiting client is dropped. → **`wait-for` cannot be the source of truth for a gate.** (Confirms spec COORD-02.)
- **`fs.watch` on a marker file is already the poll-free live path.** The daemon's `exit-watcher.ts` and `usage-watcher.ts` already treat FSEvents/inotify via `fs.watch` as the event-driven backbone. A gate marker written to disk fires the same instant. → **We do not need `wait-for` for latency at all.** This collapses the spec's "durable marker (truth) + live wait-for (notify)" into one mechanism: **marker file, watched.**
- **This makes COORD-10 a non-issue, not a degradation.** Marker + `fs.watch` uses *zero* tmux primitives, so gates behave **identically on pty and Windows**. `wait-for`/control-mode become optional future nudges (cross-host / unreliable FS only), never load-bearing.
- **Control-mode format subscriptions (`refresh-client -B name:%*:#{@fmt}`)** give one connection a poll-free `%subscription-changed` whenever a per-pane user option changes (wiki: *Control Mode → Format subscriptions*, "at most once a second"). Documented as the eventual **live-notify upgrade** over both `fs.watch` and `wait-for` if a member ever runs off-host — but **out of scope here** (proposal keeps `-CC` a spike).
- **User options on tmux objects** (`set -p @role`, `show-options -pv @role`) already carry per-member metadata (etapa 1 TEAM-02). Gates reuse the same channel for the live-notify *upgrade* path, not for truth.

**Design consequence:** the gate substrate is **filesystem-native and provider-blind**. tmux is an accelerator we can add later, never a dependency.

## Architecture Overview

The daemon owns gate truth. Members (agents) signal by writing marker files into
`<worktree>/.moide/gates/`. A `gate-watcher` (clone of `exit-watcher`) turns marker writes into
callbacks; `GateManager` folds them into typed `GateInfo` state, drives the reviewer release / reject
cycle, and broadcasts `team.gate` to the UI. Merge is a separate, user-triggered, precondition-gated
git write through `lib/git.ts`.

```mermaid
graph TD
    subgraph Worktree["wt/<team>  (single worktree)"]
      MK[".moide/gates/*.done / reject-*  (marker files = TRUTH)"]
    end
    W["Member agents (lead/worker/reviewer)<br/>role instruction: write marker on done"] -->|echo > marker| MK
    MK -->|fs.watch + debounce| GW["gate-watcher.ts<br/>(clones exit-watcher)"]
    GW --> GM["GateManager<br/>(new: managers/gate-manager.ts)"]
    GM -->|reads/persists| TM["TeamManager (etapa 1)"]
    GM -->|release reviewer / reopen front| SK["send-keys (etapa 3 plumbing)"]
    GM -->|team.gate broadcast| WS["server.ts → UI"]
    WS --> BAR["GateBar + DoneBand (UI)"]
    BAR -->|merge action (user)| GM
    GM -->|precondition-gated| GIT["lib/git.ts mergeTeamBranch (new)"]
    EX["exit-watcher (etapa 1)"] -.member exit≠0.-> GM
    SIL["silence signal (etapa 2)"] -.likely-stuck hint.-> GM
```

**Truth vs notify (the core inversion):** the marker *file* is the record; `fs.watch` is the notify.
Reconcile and team-select both do a **full directory scan** as the authoritative backstop, so a missed
`fs.watch` event or a marker written while the daemon was down is always recovered. `wait-for` is not
used in this etapa.

## Code Reuse Analysis

### Existing components to leverage

| Component | Location | How to use |
|---|---|---|
| `startExitWatcher` (fs.watch + debounce + read pattern) | `packages/agent-host/src/watchers/exit-watcher.ts` | **Clone** into `gate-watcher.ts`; watch per-team `.moide/gates/` instead of the global exit dir |
| Watcher wiring (start on boot, disposer, feeds a manager) | `watchers/*` + `index.ts` | Same lifecycle: `startGateWatcher(worktree, onMarker)` returns a disposer |
| Exit code per member | `exit-watcher.ts` → `SessionManager.applyBackendExit` | Feed `GateManager` so a gate member reads `failed` on exit≠0 (COORD-08 §4) |
| Branch/worktree/dirty/ahead-behind git ops | `lib/git.ts` (`isDirty`, `aheadBehind`, `fetchQuiet`, `refExists`, `listBranches`) | Merge preconditions (COORD-07 §2); **add** `mergeTeamBranch` alongside them |
| Team record + member roster + reconcile | etapa 1 `TeamManager` / `TeamInfo` (planned) | Gates hang off the team record; reconcile re-derives them |
| Role-instruction render + variables | etapa 1 TEAM-03 templates (`{{ownedPaths}}` etc.) | **Add** gate-signal clauses to lead/worker/reviewer templates |
| `working` / `silent` member state | etapa 2 (planned) | Merge precondition "nobody working" + silence-based likely-stuck hint |
| `send-keys` to one member | etapa 3 (planned) | Deliver reviewer release message + front→ownedPaths map |
| zod entity + discriminated-union message pattern | `packages/protocol/src/entities.ts`, `messages/{client,server}.ts`, `parse.ts` | Add `GateInfo`/`GateKind` + `team.gate` server msg + `team.merge`/`team.gate.force` client msgs |
| worktree ignore of tooling dirs | `lib/git.ts` `ensureWorktreesIgnored` | Ensure `.moide/` is git-ignored inside the worktree so markers never dirty the diff |

### Integration points

| System | Integration method |
|---|---|
| TeamManager (etapa 1) | `GateManager` is constructed with a reference; gates are stored on `TeamInfo.gates`; created/torn down with the team |
| server.ts routing | New client messages `team.merge`, `team.gate.force` → `GateManager`; `team.gate` broadcast on every state change (mirrors existing manager→broadcast pattern) |
| reconcile() (etapa 1) | On boot, for each live team: full-scan `.moide/gates/`, rebuild `GateInfo`, restart `gate-watcher` |
| exit-watcher / etapa 2 signals | Read-only inputs to `GateManager` (member `failed`, `working`, `silent`) — no new coupling in those watchers |

## Components

### GateManager

- **Purpose**: Single owner of gate truth for every team — folds marker events + member lifecycle into typed `GateInfo`, runs the reviewer release/reject cycle, gates merge.
- **Location**: `packages/agent-host/src/managers/gate-manager.ts` (new)
- **Interfaces**:
  - `registerTeam(team: TeamInfo): void` — init the `plan/build/review/merge` gate set, ensure `.moide/gates/` exists + is ignored, start the gate-watcher.
  - `onMarker(teamId, markerName): void` — idempotent apply: `build-<member>.done` → member satisfied; `review.done` → review satisfied (only if no reject markers); `reject-<front>` → reopen that front's build gate + clear owning members + re-park reviewer; `plan.done` → plan satisfied.
  - `onMemberExit(teamId, memberId, code): void` — mark member `failed` on any gate awaiting it.
  - `forceOpen(teamId, gateKind, by): void` — flip gate `satisfied` with an audit note (outstanding members recorded); late markers thereafter ignored but audited.
  - `requestMerge(teamId): Promise<MergeResult>` — check preconditions, call `git.mergeTeamBranch`, set team `merged` or return typed error.
  - `reconcile(team): void` — full-scan markers, rebuild state, restart watcher.
  - `dispose(teamId): void` — stop watcher, drop state.
- **Dependencies**: TeamManager (roster + front→ownedPaths + persistence), `lib/git.ts`, gate-watcher, etapa 3 send-keys, etapa 2 signals (optional).
- **Reuses**: exit-watcher event shape; manager→broadcast pattern from `session-manager.ts`.

### gate-watcher

- **Purpose**: Turn marker-file writes under one team's `.moide/gates/` into debounced `onMarker` callbacks.
- **Location**: `packages/agent-host/src/watchers/gate-watcher.ts` (new — clone of `exit-watcher.ts`)
- **Interfaces**: `startGateWatcher(gatesDir: string, onMarker: (markerName: string) => void): () => void`
- **Dependencies**: `node:fs` only.
- **Reuses**: `exit-watcher.ts` verbatim structure (fs.watch, `DEBOUNCE_MS`, disposer, swallow partial reads). Difference: matches `*.done` and `reject-*`, keys by full marker name, is per-team (one watcher per worktree) not global.

### mergeTeamBranch (git)

- **Purpose**: The single git write that lands `team/<team>` into base, safely.
- **Location**: `packages/agent-host/src/lib/git.ts` (add next to `rebaseOntoBase`)
- **Interfaces**: `mergeTeamBranch(bin, repoPath, teamBranch, baseBranch): Promise<{ ok: true } | { ok: false; reason: string }>` — `--no-ff` merge; never `--force`; returns a reason instead of throwing on conflict/failure.
- **Dependencies**: git binary.
- **Reuses**: `isDirty`, `fetchQuiet` + `aheadBehind` (base-moved check), `refExists` for precondition assembly in `GateManager.requestMerge`.

### GateBar + DoneBand (UI)

- **Purpose**: Render `plan → build → review → merge` with per-gate state + outstanding members; show the done band + merge button on review-green.
- **Location**: `apps/desktop/src/components/` (new `GateBar.tsx`, `DoneBand.tsx`; consumed by the team roster view from etapa 1 TEAM-07)
- **Interfaces**: props from `TeamInfo.gates`; emits `team.merge` / `team.gate.force` via `DaemonClient`.
- **Dependencies**: `lib/daemon.ts` client; TeamInfo state in `App.tsx`.
- **Reuses**: existing roster grid + typed message send; no new transport.

### Role-instruction gate clauses

- **Purpose**: Tell each member how to signal — the provider-agnostic convention.
- **Location**: etapa 1 built-in templates (extended, not new files).
- **Interfaces (convention, not code)**:
  - worker: *"when your front builds and `pnpm typecheck` is green, run `echo done > .moide/gates/build-{{name}}.done`; do not commit."*
  - reviewer: *"wait until released; review `git diff -- {{ownedPaths}}` per front; approve with `echo ok > .moide/gates/review.done`, or bounce a front with `echo > .moide/gates/reject-<front>`."*
  - lead: *"serialize commits; you may `echo done > .moide/gates/plan.done` to release workers."*
- **Reuses**: TEAM-03 variable render. A tiny optional helper (`.moide/bin/gate`) can wrap the echo so agents don't hand-type paths — deferred; raw echo is the contract.

## Data Models

```typescript
// packages/protocol/src/entities.ts

export const GateKind = z.enum(['plan', 'build', 'review', 'merge'])
export type GateKind = z.infer<typeof GateKind>

// per-member standing on a gate
export const GateMemberState = z.enum(['waiting', 'satisfied', 'failed', 'forced'])

export const GateInfo = z.object({
  kind: GateKind,
  state: z.enum(['open', 'satisfied']),           // open = blocking
  members: z.record(z.string(), GateMemberState), // memberId -> standing
  stuck: z.boolean().default(false),              // COORD-08 §1 (timeout) or all-failed
  forced: z
    .object({ by: z.string(), at: z.number(), outstanding: z.array(z.string()) })
    .optional(),                                   // COORD-08 §3 audit
  timeoutMs: z.number().default(0),               // 0 = disabled (COORD-08 §1)
})
export type GateInfo = z.infer<typeof GateInfo>

// TeamInfo (etapa 1) gains:
//   gates: z.array(GateInfo)            // always the four kinds, in lifecycle order
//   status: z.enum([... , 'merged'])    // COORD-07 §4 terminal state
```

```typescript
// server.ts — broadcast on every change
{ type: 'team.gate', teamId: string, gates: GateInfo[] }
{ type: 'team.merge.result', teamId: string, result: { ok: true } | { ok: false; reason: string } }

// client.ts — user actions
{ type: 'team.merge', teamId: string }
{ type: 'team.gate.force', teamId: string, kind: GateKind }
```

**Marker convention** (source of truth; all under `<worktree>/.moide/gates/`, dir git-ignored):

| Marker | Meaning | Written by |
|---|---|---|
| `build-<memberSlug>.done` | that member's front is built + typecheck green | worker/lead |
| `review.done` | reviewer approves (honored only if no `reject-*` present) | reviewer |
| `reject-<frontSlug>` | bounce that front back → reopen its build gate | reviewer |
| `plan.done` | lead releases workers (plan gate; vacuous by default in this etapa) | lead |

Truth = **presence** of the file (content optional `{by,at}` JSON for the audit trail). Deletion of a
`reject-*` marker (by the daemon, once the front re-satisfies) is what re-closes the reject cycle.

**Front→member ownership** comes from `TeamInfo` (etapa 1 roster; etapa 5 fills `ownedPaths`). A front
with two members satisfies `build` only when **both** markers exist (spec edge case).

## Error Handling Strategy

| Scenario | Handling | User impact |
|---|---|---|
| Marker written while daemon down | Full-scan on reconcile re-derives it; markers win over persisted cache | Gate state correct after restart (COORD-09) |
| `fs.watch` misses an event (load / macOS coalescing) | Team-select + reconcile full-scan backstop; `DEBOUNCE_MS` coalesces bursts | At worst a brief lag until next scan; never a wrong final state |
| Garbage / unknown marker name | Ignored, logged, watcher never throws (mirrors exit-watcher's swallow) | No effect |
| Member never signals (stuck) | Opt-in per-gate timeout flags `stuck`; silence hint from etapa 2; user force-open | Visible, actionable — never an eternal silent wait (COORD-08) |
| Member exits non-zero | `onMemberExit` marks it `failed` on awaited gates | Reads as failure, not `waiting` (COORD-08 §4) |
| Merge precondition fails (dirty / working / base moved) | `requestMerge` returns typed `team.merge.result {ok:false, reason}`; no git write | Merge blocked with the named reason; retryable (COORD-07 §2,§5) |
| Merge conflict at git level | `mergeTeamBranch` returns `{ok:false}`; team stays pre-merge | Done band stays actionable |
| `.moide/gates/` missing at first signal | Created on `registerTeam`; a missing dir is `open`, not an error | None |
| tmux server died (reboot/logout) | Team resolves per etapa 1; `GateManager.dispose` drops gates | No zombie gates (COORD-09 §3) |

## Tech Decisions (non-obvious)

| Decision | Choice | Rationale |
|---|---|---|
| Gate signal transport | **Marker file + `fs.watch`** (not `wait-for`, not control mode) | fs.watch is already the codebase's poll-free path; markers are durable + restart-safe + provider-blind. `wait-for` is ephemeral (wiki-confirmed) and can't be truth. |
| Live-notify vs truth | **Same file is both** | The marker write *is* the event (fs.watch) and *is* the record. Removes the spec's two-mechanism split; simpler + no drift. |
| pty/Windows gates | **Identical, not degraded** | Zero tmux primitives in the gate path ⇒ COORD-10 degradation disappears. `wait-for`/`-CC` remain optional off-host nudges only. |
| Reject granularity | **Per-front** (reopen one member's build) | Keeps green fronts green; matches disjoint-ownership model. |
| Merge | **Manual, precondition-gated, via `git.mergeTeamBranch`** | One irreversible write; workers never commit (proposal invariant). |
| Gate timeout default | **0 (disabled)** | Agent work is bursty; a wrong default flags healthy teams. Silence hint covers "is it stuck?" without a hard cutoff. |
| `plan` gate | **Present but vacuously satisfied** by default | Lifecycle bar completeness now; real plan→worker hold is etapa 5 (auto-composition). |
| Control-mode `-CC` | **Deferred** | Documented as the eventual one-connection live upgrade; not a dependency (proposal keeps it a spike). |

## Decisions (resolved at approval)

1. ✅ **Gate transport = marker files + `fs.watch` only.** `wait-for` dropped from etapa 4; `wait-for`
   and control-mode `-CC` kept as documented future off-host nudges. (User-confirmed — the main
   deviation from the proposal's "wait-for gates" wording; simplifies COORD-03 and dissolves COORD-10.)
2. **Manual merge** (no auto-land) — default stands unless steered.
3. **Per-front reject** (reopen one member's build, not the whole gate) — default stands.

> Follow-up: the proposal's etapa-4 line and the "Coordination primitives" section still describe
> `wait-for` as the mechanism — update that prose when this design is approved so the source of truth
> matches (marker-file substrate; `wait-for`/`-CC` demoted to optional off-host notify).
