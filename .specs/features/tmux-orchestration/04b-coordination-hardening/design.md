# Coordination hardening Design (etapa 4b de tmux-orchestration)

**Spec**: `.specs/features/tmux-orchestration/04b-coordination-hardening/spec.md`
**Parent**: `.specs/features/tmux-orchestration/proposal.md`
**Predecessor code**: etapa 4 shipped (`f9f3896`) — this design edits at that code's seams; it does not re-implement `GateManager`, `gate-watcher`, `mergeTeamBranch`, or the UI.
**Status**: Draft — awaiting approval

## tmux research notes (fresh pass, validated against tmux(1) + the GitHub wiki this etapa)

Sourced this pass (not assumed); confirms/extends the proposal's earlier research:

- **`pane-died` is the exact member-death hook.** tmux(1): *"pane-died — Run when the program running in a pane exits, but remain-on-exit is on so the pane has not closed."* Our members run under `remain-on-exit on` (etapa-3 respawn design), so `pane-died` fires precisely when a member's agent process exits while the pane stays respawnable. `pane-exited` (*"Run when the program running in a pane exits"*) fires even without remain-on-exit and is **not** used — it would double-count against the client-exit path. → A `pane-died` hook is the low-latency failure signal. (HARD-04)
- **`run-shell` expands formats in its argument.** wiki (Advanced Use): *"Formats are expanded in the `run-shell` argument"* (e.g. `run 'echo window name is #{window_name}'`). So a `pane-died` hook can expand `#{pane_dead_status}` (exit code) and our per-pane `@member`/`@team` user-options directly into the shell command — no scraping. `run-shell -b` runs it in the background (non-blocking). (HARD-04)
- **`pane_dead_status` / `pane_dead_time` are first-class formats.** tmux(1): *"pane_dead_status — Exit status of process in dead pane"*, *"pane_dead_time — Exit time of process in dead pane"*. The hook writes the real exit code into the marker; no guessing. (HARD-03/04)
- **`wait-for -S` remains ephemeral — reconfirmed.** tmux(1): *"wait-for [-L | -S | -U] channel … When used without options, prevents the client from exiting until woken using wait-for -S with the same channel."* No queue: a signal with no waiter is lost. This etapa does **not** introduce `wait-for`; the marker substrate stays the truth. Documented once more so no future task reaches for it.
- **`monitor-silence` alerts the status line, not a hook we can consume here.** tmux(1): *"Monitor for silence (no activity) in the window within interval seconds. Windows that have been silent for the interval are highlighted in the status line."* Consistent with the proposal's correction (alert flag only when the window is not current; our members are single-window). Etapa 2's transcript-growth silence signal stays the source; this etapa consumes it read-only for the stuck hint, adds nothing.

**Design consequence:** the only new tmux primitive this etapa touches is a single opt-in `pane-died` hook, and it is a *marker writer* — it feeds the same `.moide/gates/` substrate the daemon owns, so it can never diverge from truth. Everything else is filesystem-native and provider-blind, exactly as etapa 4 established.

## Architecture Overview

Etapa 4's substrate is unchanged: markers under `<worktree>/.moide/gates/` are truth, `gate-watcher` turns writes into `GateManager.onMarker`, gates ride `TeamInfo.gates` on `team.updated`. This etapa adds/repairs four seams (bold) around it:

```mermaid
graph TD
    subgraph Worktree["wt/<team>  (single worktree, .moide/ git-ignored)"]
      MK[".moide/gates/*  (markers = TRUTH)"]
      BIN[".moide/bin/gate  (**NEW** provider-blind helper)"]
    end
    W["Member agents"] -->|"**gate done/approve/reject**"| BIN
    BIN -->|writes correct slug marker| MK
    W -.->|raw echo fallback (slug pre-rendered)| MK
    TMUX["tmux **pane-died** hook (opt-in)<br/>run-shell → failed-&lt;slug&gt; (#{pane_dead_status})"] -.non-zero exit.-> MK
    MK -->|fs.watch| GW["gate-watcher (etapa 4, unchanged)"]
    GW --> GM["GateManager (etapa 4)<br/>**+ failed-marker fold**"]
    EX["session exit (etapa 1/3)"] -->|"**onMemberExit → write failed-&lt;slug&gt;**"| MK
    GM -->|"**honest** reviewer release"| SK["sendText (etapa 3)"]
    GM -->|team.updated| UI["GateBar + DoneBand (etapa 4)"]
    RT["role-templates.ts<br/>**slug + gate-helper clauses**"] -.render at launch.-> W
    ENVI["member launch env<br/>**MOIDE_MEMBER_SLUG / MOIDE_GATES_DIR**"] -.-> BIN
```

**The invariant this etapa protects:** every path that *names* a marker — daemon message, role template, `gate` helper, `pane-died` hook, `onMemberExit`, and the gate **slot key** — resolves to the **one assigned slug persisted on the member record** (`TeamMemberInfo.slug`), never a re-derivation. The etapa-4 bugs were three paths disagreeing: the template used the raw name, the slot key used `slugBranch(name)`, and the de-duped `uniqueSlug` (the real session identity) was persisted nowhere. One persisted slug collapses all three.

**The lead is a first-class build participant.** `buildInitialGates` already places the lead in the `build` gate; etapa 4 just never told it to signal, so the gate deadlocked. This design keeps the lead in the gate and gives its template the "signal after committing" instruction — the lead's build-done is the *integration barrier* the reviewer depends on (it diffs a committed branch). Excluding the lead is the rejected alternative (spec Open decision §6).

## Code Reuse Analysis

### Existing components to leverage

| Component | Location | How to use |
|---|---|---|
| Marker builders + `slugMember` + `parseMarker` | `packages/agent-host/src/lib/gates.ts` | **Extend**: add `failedMarker(name)` + teach `parseMarker` the `failed-<slug>` form (`{kind, member, failed:true}`); these become the single naming authority the templates + helper also consume |
| `GateManager.onMarker` fold + reject-consume pattern | `managers/gate-manager.ts:105-218` | **Extend** the `switch` with a `failed` branch (mark slot `failed`) + consume a stale `failed-<slug>` on build re-satisfy, mirroring the existing `rejectToConsume` path (`gate-manager.ts:170-175,211`) |
| `GateManager.onMemberExit` | `managers/gate-manager.ts:231-249` | **Change**: keep the in-memory fold AND write the durable `failed-<slug>` marker (so reconcile re-derives it) — the marker makes the existing logic restart-safe |
| `reconcile` full-scan replay | `managers/gate-manager.ts:371-390` | **Unchanged mechanism** — it already replays every parseable marker; teaching `parseMarker` the `failed-` form is enough for failure to reconcile |
| `buildReviewerMessage` | `managers/gate-manager.ts:505-522` | **Change**: branch on `member.ownedPaths` presence (whole-diff note vs per-path); keep it the single place reviewer instructions are authored |
| Role templates + `renderInstruction` | `packages/protocol/src/role-templates.ts` | **Change**: emit slug (`{{nameSlug}}`) in marker paths + prefer the `gate` helper; add `nameSlug` to the render vars at the call site |
| `ensureGatesDir` + the `.moide/` ignore | `lib/gates.ts:31-33`, `lib/git.ts:157-170` (called in `workspace-manager.createCore:433`) | **Sibling**: add `ensureGateHelper(worktree)` next to `ensureGatesDir` to write `.moide/bin/gate`; the ignore already covers `.moide/` — the e2e asserts it |
| Member launch env plumbing | `managers/team-manager.ts` member fan-out (`spawnMember`) → `SessionManager.create` → adapter `launch()` env | **Extend**: inject `MOIDE_MEMBER_SLUG` + `MOIDE_GATES_DIR` per member so the helper needs no arguments |
| Private tmux.conf / `set-hook` path | `backends/tmux.ts` + `lib/config.ts` (writes the private `tmux.conf`) | **Extend** (opt-in): set the `pane-died` hook per member session at spawn, guarded by a setting/env |
| `gates.test.ts` unit test | `packages/agent-host/src/lib/__tests__/gates.test.ts` | **Extend**: `failed-` round-trip + slug round-trip for spaced/uppercase/accented names |
| Smoke-test harness shape | `packages/agent-host/scripts/smoke.mjs` | **Clone** into a `coord-e2e` harness (isolated daemon, WS drive, marker asserts) |

### Integration points

| System | Integration method |
|---|---|
| `team-manager` member spawn | Add per-member env (`MOIDE_MEMBER_SLUG`, `MOIDE_GATES_DIR`); call `ensureGateHelper(worktree)` once per team next to `ensureGatesDir` |
| `GateManager` | New `failed` fold branch + `onMemberExit` marker write + honest `buildReviewerMessage`; no new message types, no new manager |
| `tmux.ts` backend | Opt-in `set-hook pane-died 'run-shell -b …'` at member-session create; strictly additive, guarded, pty-blind |
| protocol `role-templates.ts` | Slug + helper clauses; `nameSlug` var threaded from the render call site (daemon spawn + wizard prefill stay in sync — same function) |

## Components

### `lib/gates.ts` — naming authority (extend)

- **Purpose**: Be the ONE place a marker name is formed or parsed, so daemon/template/helper/hook cannot diverge (the etapa-4 bug's root cause).
- **Changes**:
  - Add `failedMarker(name): string` → `failed-${slugMember(name)}`.
  - Teach `parseMarker` the `failed-` prefix → `{ kind: 'build', member: <slug>, failed: true }` (failure is a build-slot standing, like reject; distinguished by the `failed` flag). Unknown → still `null`.
  - Export `slugMember` for the render call site + helper generation (already exported).
- **Reuses**: existing builder/parser style; `slugBranch`. **Tests**: extend `gates.test.ts`.

### `.moide/bin/gate` — provider-blind signal helper (new artifact, written at provision time)

- **Purpose**: Let an agent signal without hand-typing a slugged path — removes the whole fumble class.
- **Location**: generated into each team worktree by `ensureGateHelper(worktree)` (new, in `lib/gates.ts` or a sibling `lib/gate-helper.ts`); a POSIX `sh` script, `chmod +x`.
- **Contract** (the script):
  - `gate done` → `: > "$MOIDE_GATES_DIR/build-$MOIDE_MEMBER_SLUG.done"`
  - `gate approve` → `: > "$MOIDE_GATES_DIR/review.done"`
  - `gate reject <front>` → `: > "$MOIDE_GATES_DIR/reject-<slug-of-front>"` (front arg slugged by the same rule; the script ships a tiny slug function matching `slugBranch`, OR the reviewer is handed pre-slugged front tokens in the release message — chosen: release message lists the exact `gate reject <token>` per front, so the script never slugs)
  - `gate plan` → `: > "$MOIDE_GATES_DIR/plan.done"` (lead)
  - missing env → print a clear error naming the raw-`echo` fallback; exit non-zero.
- **Identity**: `MOIDE_MEMBER_SLUG` + `MOIDE_GATES_DIR` injected at member launch. Provider-blind (env works on pty + tmux); no tmux dependency.
- **Reuses**: `ensureGatesDir` sibling; the slug rule. **Note**: the helper is content-addressed/idempotent — re-provision overwrites it, so a helper bugfix ships by re-creating the team or a daemon-side rewrite on reconcile.

### `GateManager` — failure fold + honest reviewer (extend)

- **Purpose**: Make failure durable and the reviewer release truthful; no structural change.
- **Changes** (`managers/gate-manager.ts`):
  - `onMarker`: add a `failed`-flag branch → set the member's slot `failed` (never downgrade `satisfied`/`forced`), reopen nothing (a `failed` slot already keeps the gate `open` via `allFulfilled`). Idempotent.
  - Build re-satisfy: when `build-<slug>.done` arrives and a `failed-<slug>` marker exists, mark it for consume (delete) — exact mirror of the reject-consume at `gate-manager.ts:170-175,211`.
  - `onMemberExit`: after the in-memory fold, write `failedMarker(member.name)` to the team's gate dir (best-effort, swallow errors like `unlinkMarker`) so reconcile re-derives it.
  - `buildReviewerMessage`: for each non-reviewer member, branch on `m.ownedPaths?.trim()` — present → `git diff -- <ownedPaths>`; empty → contribute to a single "review `git diff <base>...<branch>` (per-front scoping pending etapa 5)" instruction. Never emit an empty `git diff --`.
- **Reuses**: `markerPath`/`unlinkMarker`/`markerExists` helpers (`gate-manager.ts:463-484`); the clone-then-diff-then-`setGates` idempotency discipline already in place.

### Single-slug identity + lead-safe build gate (new field + extend)

- **Purpose**: One assigned slug is the identity for the session name, the gate slot key, the injected env, and the template — and the lead can actually close the build gate.
- **Changes**:
  - `TeamInfo.members[].slug` (protocol `entities.ts`): new field, `.default('')` so old persisted teams parse; `team-manager.ts` sets it to the `uniqueSlug` it already computes at spawn (`:219`) but currently drops after building the session name/tags.
  - `buildInitialGates` (`gate-manager.ts:415-441`): key build/review slots off `member.slug`, not `slugMember(member.name)` — kills the de-dup collision and the raw-name mismatch at the source.
  - `onMemberExit` / `failedMarker` (HARD-03): use `member.slug`.
  - `MOIDE_MEMBER_SLUG` (HARD-02, T3) = `member.slug`; the template's rendered `nameSlug` (HARD-01, T2) = `member.slug`. All four now equal by construction.
  - **Lead**: keep it in `buildInitialGates` build slots (no change); the lead template (T2) gains the `gate done` = "committed" instruction so the slot can be satisfied. Correct the etapa-4 "lead-only ⇒ build vacuously satisfied" edge — a lead-only team's build waits on the lead's own signal. (If Open decision §6 flips to "exclude lead", instead skip `role === 'lead'` in `buildInitialGates` and drop the lead's build-done clause.)
- **Reuses**: `uniqueSlug`; zod `.default()`; the existing member-record shape. **Tests**: T1's `gates.test.ts` covers slug round-trip; the collision + lead cases are e2e (T7)/manual.

### `tmux.ts` — opt-in `pane-died` accelerator (extend)

- **Purpose**: Drop the failure marker at death-time on tmux; latency only.
- **Location**: `backends/tmux.ts` member-session create path; guarded by a setting (e.g. `AppSettings.gatePaneDiedHook`, default off) or env.
- **Behavior**: at member spawn, if enabled, `set-hook -t <session> pane-died 'run-shell -b "test #{pane_dead_status} -ne 0 && : > <gatesDir>/failed-<slug>"'` (formats expanded by tmux; only writes on non-zero exit). The pane `@member`/`@team` options (etapa 1 TEAM-02) can supply the slug if we prefer them over interpolating at set-hook time.
- **Reuses**: the private-socket + `set-hook` conventions; the proposal's scripting rules (plain `tmux` inside a pane; target by id). **pty/Windows**: not set — no-op, correctness unaffected.

### `coord-e2e` harness (new test artifact)

- **Purpose**: The reproducible real-agent drive (HARD-06).
- **Location**: `packages/agent-host/scripts/coord-e2e.mjs` + a `coord-e2e` package script.
- **Shape**: clone `smoke.mjs`'s isolated-daemon + WS connect; spawn a team; drive members via a scripted `claude` shim (a fake binary that, on receiving the release/front message, writes the expected marker) OR real `claude` in opt-in mode; assert each `team.updated` gate transition; kill+restart the daemon to assert reconcile; kill a member to assert `failed` + force-open; request merge and assert `git log` + clean `.moide`.
- **Reuses**: `smoke.mjs` bootstrap; the isolated-daemon recipe (`MOIDE_DIR_NAME=<name> PATH=/opt/homebrew/bin:$PATH`).

## Data Models

No protocol changes. `GateMemberState` already includes `failed` (etapa 4, `entities.ts`), so the durable marker just makes an existing state reach an existing slot durably. The only new *name* is a filename:

**Marker convention (extended):**

| Marker | Meaning | Written by |
|---|---|---|
| `build-<slug>.done` | member's front built + typecheck green | worker/lead (via `gate done` or echo) |
| `review.done` | reviewer approves (honored only if no `reject-*`/nothing outstanding) | reviewer (`gate approve`) |
| `reject-<slug>` | bounce that member's build → reopen its slot | reviewer (`gate reject <token>`) |
| `plan.done` | lead releases workers (vacuous this etapa) | lead (`gate plan`) |
| **`failed-<slug>`** (new) | member exited non-zero — durable failure | daemon `onMemberExit` (truth) + opt-in `pane-died` hook (accelerator) |

`<slug>` is always `slugMember(name)`. Truth = file **presence**; the daemon consumes a stale `failed-`/`reject-` when the member re-satisfies build.

**Template variables (extended):** `renderInstruction` gains `nameSlug` at the call site so `build-{{nameSlug}}.done` renders the correct slug in the raw-`echo` fallback line. The `gate` helper needs no variable — it resolves the slug at runtime from env.

## Error Handling Strategy

| Scenario | Handling | User impact |
|---|---|---|
| Agent writes a raw-name marker anyway (ignored our helper) | Root cause removed: templates now render the **slug** even in the fallback; a hand-typed wrong name still no-ops, but the *instructed* path is correct | Instructed happy path works for any name |
| `gate` helper env missing | Helper errors clearly + names the fallback; rendered template shows the pre-slugged echo | Agent has a working alternative |
| Daemon down when member dies | `onMemberExit` didn't run, but the opt-in `pane-died` hook (if on) wrote the marker; else the next member-exit reconciliation / a manual scan recovers | Failure still durable when the hook is enabled; without it, in-memory loss is the pre-existing etapa-4 behavior, now strictly improved |
| `failed-` + `build-…done` both present | build-done re-satisfies; stale `failed-` consumed (mirror of reject) | Slot goes green, no stuck failure |
| `pane-died` hook writes on a clean (0) exit | Guarded `test #{pane_dead_status} -ne 0` — no marker on clean exit | No false failure |
| Reviewer released with empty `ownedPaths` | Whole-diff instruction + etapa-5 note; never an empty `git diff --` | Reviewer reviews the real single diff |
| e2e without `claude` | Scripted shim drives markers | Coordination mechanics proven without a paid agent |

## Tech Decisions (non-obvious)

| Decision | Choice | Rationale |
|---|---|---|
| Fix slug bug | **Source: one naming helper + slug in templates + `gate` helper** | A lenient parser hides the divergence and invites re-drift; a single authority makes the classes of names irrelevant |
| Helper identity | **Injected env (`MOIDE_MEMBER_SLUG`, `MOIDE_GATES_DIR`)** | Provider-blind; works on pty; no tmux option parsing; the agent runs `gate done` with zero arguments |
| Failure durability | **Daemon-written `failed-<slug>` marker (truth) + opt-in tmux hook (accelerator)** | Keeps correctness off tmux and identical on pty/Windows; the hook only lowers latency, never owns truth |
| `pane-died` not `pane-exited` | **`pane-died`** | Matches our `remain-on-exit on` members exactly; `pane-exited` would race the client-exit path and double-write |
| Reviewer paths | **Honest degradation keyed on `ownedPaths` presence** | Real review now (whole diff) without faking etapa-5; the per-path branch is already written for when etapa 5 fills paths |
| `plan` gate | **Left vacuously satisfied; documented as a known limitation** | The real plan→build hold is etapa 5 (auto-composition); truthing the doc prevents "always-green plan" being read as a bug |
| e2e | **Shim-capable harness** | Reproducible in CI/headless; opt-in real agent for the full-fidelity run |

## Decisions (resolved at approval)

1. Slug fix at the source (helper + templates), not a tolerant parser. *(default; steer at approval)*
2. Daemon-written failure marker is truth; `pane-died` hook is an opt-in accelerator, default off. *(default)*
3. Helper identity via injected env, not tmux options. *(default)*
4. Reviewer degrades honestly to whole-diff; no git-attribution guessing. *(default)*
5. e2e ships shim-capable. *(default)*

> Follow-up (HARD-07): on approval, update `proposal.md` — the etapa-4 row status, a new `4b` row, the "Coordination primitives" prose (marker substrate + `pane-died` accelerator), and a one-line "plan gate vacuous until etapa 5" note — in the same commit as the doc task.
