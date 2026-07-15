# TmuxBackend Hardening — Tasks

**Design**: `.specs/features/tmux-backend/design.md`
**Status**: Implemented (2026-07-14) — all 12 tasks done; `pnpm -r typecheck` green on all 4 packages.

## Verification (against real tmux 3.6a via `/opt/homebrew/bin/tmux`, private smoke daemons)
- ✅ Exit hook writes the real code through a **space-containing** path (macOS `Application Support`) — isolated 3-layer-quoting test passed (`42` recorded).
- ✅ Version-gated probe (`-e MOIDE_PROBE=1`) → daemon boots `backend=tmux` on 3.6a.
- ✅ Private-server isolation: sessions run on socket `-L moide-smoke-tmux` (not the user's), auto-exit when empty; generated `tmux.conf` matches the design option set exactly.
- ✅ pty smoke PASS (default path intact) and tmux smoke PASS (spawn/attach/env round-trip end-to-end through the daemon).
- ✅ Orphan `.exit` sweep — deterministic planted-orphan test swept on boot (found during testing: the `detectTmux` probe intermittently leaves a `moide-probe-*.exit` via the pane-died hook; `reconcile()` now sweeps unmatched files).
- ⏳ Still manual (need live UI / persisted-session restart, per each task's `Verify`): hostile `~/.tmux.conf` embedding (no bar / Ctrl+B / title), exit **code** surfaced in UI, reattach-at-size after a real restart, `attachCommand` copy button, backend-preference toggle.

## Integration fix outside the task list
- `packages/agent-host/package.json`: smoke script `node` → `tsx`. The earlier protocol split (`342534e`) broke `pnpm smoke` under plain node (barrel re-exports `./constants.js`, unresolvable by node type-stripping). Pre-existing regression, fixed here so the daemon's only automated check runs again.

Gates (no TESTING.md; repo reality): **quick** = `pnpm -r typecheck` · **full** = quick +
daemon smoke test (`pnpm --filter @moide/agent-host smoke`, daemon running) · driver tasks
add manual `Verify` with a real brew tmux + hostile `~/.tmux.conf` (status on, prefix C-b,
history-limit 100).

---

## Execution Plan

```
Phase 1 — driver core (sequential: T2–T6 all touch backends/tmux.ts)
  T1 ──→ T2 ──→ T3 ──→ T4 ──→ T5 ──→ T6

Phase 2 — protocol + UI (after T2; entities.ts forces T7→T9; translations.ts forces T8→T11)
  T7 ──┬──→ T8 ──→ T11
       └──→ T9 ──→ T10 [P with T8]

Phase 3 — docs
  T12 (after all)
```

---

## Task Breakdown

### T1: Private tmux config writer

**What**: `ensureTmuxConfig()` in the daemon config lib — writes `<configDir>/tmux.conf`
idempotently at boot (content: design "Private server", **without** `remain-on-exit`/hook,
those come in T6) and exports `TMUX_SOCKET_NAME` (= `APP_DIR_NAME`) + the conf path.
**Where**: `packages/agent-host/src/lib/config.ts` (+ call in `src/index.ts`)
**Depends on**: None · **Reuses**: `writeDaemonInfo` pattern in the same file
**Requirement**: TMX-01 · **Tools**: NONE · **Tests**: none · **Gate**: quick

**Done when**:
- [ ] Boot writes/overwrites `tmux.conf` with exactly the design's option set
- [ ] Socket name derives from `APP_DIR_NAME` (dev = `moide-dev`, prod = `moide`)
- [ ] `pnpm -r typecheck` green

---

### T2: Thread `-L <socket> -f <conf>` through every tmux invocation

**What**: All `tmux` spawns/execs in the driver gain the two flags (spawn, attach client,
has-session, kill-session, capture-pane, detect probe, `run()` helper).
**Where**: `packages/agent-host/src/backends/tmux.ts`
**Depends on**: T1 · **Reuses**: existing `run()`/`attachClient()` helpers
**Requirement**: TMX-01 · **Tools**: NONE · **Tests**: none · **Gate**: full

**Done when**:
- [ ] No tmux invocation left without `-L`/`-f` (grep proves it)
- [ ] quick + smoke green
- [ ] **Verify** (manual, hostile `~/.tmux.conf`): create Claude Code session → no status
      bar; `Ctrl+B` reaches the agent first press; sidebar title updates;
      `tmux -L moide-dev ls` lists it; user's `tmux ls` does NOT

---

### T3: Version-gated detect probe

**What**: `detectTmux()` probe `new-session` gains `-e MOIDE_PROBE=1` so tmux < 3.2 fails
detect and falls back to pty.
**Where**: `packages/agent-host/src/backends/tmux.ts`
**Depends on**: T2 · **Requirement**: TMX-02 · **Tools**: NONE · **Tests**: none · **Gate**: quick

**Done when**:
- [ ] Probe exercises `-e`; comment states the 3.2 floor + why (research §3.1)
- [ ] quick green · **Verify**: fake `tmux` shim rejecting `-e` → daemon logs `backend=pty`

---

### T4: Real reattach size + `-E` + `-J`

**What**: `reattach(id, cols, rows)` (types.ts signature + driver); persisted session
entries store last cols/rows so `reconcile()` can pass them; `attach-session` gains `-E`;
`capture-pane` gains `-J`.
**Where**: `backends/types.ts`, `backends/tmux.ts`, `managers/session-manager.ts`
**Depends on**: T2 · **Requirement**: TMX-04 · **Tools**: NONE · **Tests**: none · **Gate**: full

**Done when**:
- [ ] 80x24 remains only as fallback for pre-existing persisted entries
- [ ] quick + smoke green · **Verify**: restart daemon mid-session → terminal comes back
      at correct size with history

---

### T5: Session env allow-list

**What**: `SpawnOptions.sessionEnv` (adapter launch env + `MOIDE_*` vars, composed in
`SessionManager.create` where it already lives); tmux passes **only** `sessionEnv` via
`-e`; pty merges it into `env` (behavior unchanged).
**Where**: `backends/types.ts`, `backends/tmux.ts`, `backends/pty.ts`, `managers/session-manager.ts`
**Depends on**: T4 (same files) · **Requirement**: TMX-05 · **Tools**: NONE · **Tests**: none · **Gate**: full

**Done when**:
- [ ] `tmux show-environment -t <sess>` shows only the allow-list (no full parent env)
- [ ] pty sessions still receive identical env (smoke green)
- [ ] quick green

---

### T6: Real exit codes (remain-on-exit + pane-died → ExitWatcher)

**What**: conf writer (T1) gains `remain-on-exit on` + `pane-died` hook writing
`<configDir>/exit-status/<session_name>.exit`; new `watchers/exit-watcher.ts` (clone of
usage-watcher shape) → `SessionManager.applyBackendExit(name, code)` (record-once, mark
exited, broadcast, `kill-session`, unlink); boot processes leftover `.exit` files **before**
reattach. Cohesive single task: hook/watcher/handler are unverifiable apart. ⚠ Ships
together or not at all — `remain-on-exit` without the hook leaves sessions stuck "running".
**Where**: `lib/config.ts`, `watchers/exit-watcher.ts` (new), `managers/session-manager.ts`, `src/index.ts`
**Depends on**: T5 · **Requirement**: TMX-03 · **Tools**: NONE · **Tests**: none · **Gate**: full

**Done when**:
- [ ] Shell session `sh -c "exit 42"` → UI `exited (42)`
- [ ] Kill daemon → command exits → boot daemon → session reconciled `exited` with code
- [ ] kill-session ↔ hook race tolerated (record-once); no leftover `.exit` files
- [ ] quick + smoke green

---

### T7: Protocol: `SessionInfo.attachCommand`

**What**: optional `attachCommand` on `SessionInfoSchema` (generic, same contract style as
`usage`); driver exposes `externalAttachCommand(id)`; `SessionManager` fills it for
tmux-backed sessions.
**Where**: `packages/protocol/src/entities.ts`, `backends/types.ts`, `backends/tmux.ts`, `managers/session-manager.ts`
**Depends on**: T2 (socket const) · **Requirement**: TMX-06 · **Tools**: NONE · **Tests**: none · **Gate**: full

**Done when**:
- [ ] tmux session's `session.updated` carries the exact working command; pty carries none
- [ ] quick + smoke green

---

### T8: UI: copy attach command

**What**: copy-to-clipboard action on the session row (only when `attachCommand` present) +
i18n strings (pt-BR/en).
**Where**: `apps/desktop/src/components/Sidebar.tsx`, `apps/desktop/src/i18n/translations.ts`
**Depends on**: T7 · **Requirement**: TMX-06 · **Tools**: NONE · **Tests**: none · **Gate**: quick

**Done when**:
- [ ] Pasting the copied command in Terminal.app attaches the same live session
- [ ] No affordance on pty sessions · quick green

---

### T9: Protocol: `AppSettings.backendPreference` [P with T8]

**What**: `backendPreference: z.enum(['auto','pty']).default('auto')` on `AppSettingsSchema`.
**Where**: `packages/protocol/src/entities.ts`
**Depends on**: T7 (same file — avoid conflicting edits) · **Requirement**: TMX-07 · **Tools**: NONE · **Tests**: none · **Gate**: quick

**Done when**:
- [ ] Old `settings.json` still parses (default applies) · quick green

---

### T10: Boot order honors preference [P with T8]

**What**: construct `SettingsManager` before driver selection in `main()`;
`'pty'` skips `detectTmux()`.
**Where**: `packages/agent-host/src/index.ts`
**Depends on**: T9 · **Requirement**: TMX-07 · **Tools**: NONE · **Tests**: none · **Gate**: full

**Done when**:
- [ ] `backendPreference:'pty'` + tmux installed → daemon logs `backend=pty`
- [ ] quick + smoke green

---

### T11: Settings UI: backend preference

**What**: Settings section toggle (auto/pty) + "requires daemon restart" copy + i18n.
**Where**: `apps/desktop/src/components/SettingsPanel.tsx`, `apps/desktop/src/i18n/translations.ts`
**Depends on**: T9; **after T8** (both edit translations.ts) · **Requirement**: TMX-07 · **Tools**: NONE · **Tests**: none · **Gate**: quick

**Done when**:
- [ ] Toggle persists via `settings.update`; restart hint visible · quick green

---

### T12: Docs truthfulness

**What**: README Roadmap + CLAUDE.md: driver implemented (not "stub — throws"); brew
prerequisite; tmux ≥ 3.2; "survives daemon crash, not logout/reboot"; Linux logind caveat.
**Where**: `README.md`, `CLAUDE.md`
**Depends on**: T1–T11 (documents final behavior) · **Requirement**: TMX-08 · **Tools**: NONE · **Tests**: none · **Gate**: none

---

## Granularity Check

| Task | Scope | Status |
|---|---|---|
| T1 | 1 function + boot call | ✅ |
| T2 | 1 file, mechanical flag threading | ✅ |
| T3 | 1 function | ✅ |
| T4 | 1 signature + its 3 call sites | ✅ cohesive |
| T5 | 1 field + its 4 call sites | ✅ cohesive |
| T6 | hook + watcher + handler | ⚠ 3 pieces, cohesive by design (unverifiable apart; coupling documented) |
| T7 | 1 schema field + producer | ✅ |
| T8 | 1 UI action | ✅ |
| T9 | 1 schema field | ✅ |
| T10 | 1 boot-order change | ✅ |
| T11 | 1 settings section | ✅ |
| T12 | docs only | ✅ |

## Diagram-Definition Cross-Check

| Task | Depends on (body) | Diagram | Status |
|---|---|---|---|
| T1 | — | root | ✅ |
| T2 | T1 | T1→T2 | ✅ |
| T3 | T2 | T2→T3 | ✅ |
| T4 | T2 (chained after T3, same file) | T3→T4 | ✅ file-serialized |
| T5 | T4 | T4→T5 | ✅ |
| T6 | T5 (logical: T1+T2) | T5→T6 | ✅ file-serialized |
| T7 | T2 | T2→T7 (phase 2 entry) | ✅ |
| T8 | T7 | T7→T8 | ✅ |
| T9 | T7 (entities.ts serialization) | T7→T9 | ✅ |
| T10 | T9 | T9→T10 | ✅ ∥ T8 |
| T11 | T9 + after T8 (translations.ts) | T8→T11 | ✅ |
| T12 | all | phase 3 | ✅ |

## Test Co-location Validation

No TESTING.md / no unit framework in `agent-host` (repo has only `pnpm -r typecheck`,
daemon smoke, vitest for desktop `tours/` — none of these layers are touched by a
required-unit rule). All tasks: `Tests: none` + gate quick/full ✅ consistent. tmux
runtime behavior is covered by explicit per-task manual `Verify` steps (machine-dependent,
not automatable in this repo today).
