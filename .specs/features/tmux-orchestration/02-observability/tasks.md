# Observability (etapa 2) — Tasks

**Spec**: `.specs/features/tmux-orchestration/02-observability/spec.md`
**Design**: `.specs/features/tmux-orchestration/02-observability/design.md`
**Status**: Done — all 15 tasks executed 2026-07-16 (parallel subagents; daemon e2e ×2 + browser UAT)

## Execution deltas (what shipped differently from the plan)

- **T7 rewritten after e2e** (`fix(agent-host): per-file transcript watchers`): the planned
  single-dir-watch shape is deaf to pipe-pane appends on macOS (design §Research 8, discovered by
  the first e2e round — 3 checks failed naturally, all traced to this one cause). Shipped hybrid:
  dir watch = membership, per-file watch = growth, offset-adopt-at-size, first-event-anchored
  debounce. Second e2e round: all PASS (working frame 308 ms, front-settle +1043 ms vs 20 s before).
- **T8 delta**: `ManagedSession.backendSessionId` kept after exit (additive) so exited sessions
  still resolve transcript paths for `remove()` cleanup.
- **T10 delta (anticipated Where-deviation)**: server.ts has no driver access, so two minimal
  passthroughs landed on SessionManager (`transcriptPath(sessionId)`, `capturePreview(sessionId)`),
  keyed by the exit-surviving name so ended sessions keep drawer access.
- **T11 delta**: front delivery call-site changed `await` → `void` (fire-and-forget) — the settle
  gate inside a sequential fan-out loop would have serialized member spawns; `deliverFront` never
  rejects, so this is safe. Per-member gates now run concurrently.
- **T12 delta**: "dots" are the existing left-edge liveness rails (DESIGN.md One Hue Rule):
  working = existing pulse, idle = static Ash, attention = hard blink `steps(2)` — no new hue.
- **T13/T14 gating**: thumbs poll only `running && activity !== undefined`; the drawer affordance
  gates on `backend === 'tmux'` instead (so ENDED members keep their transcript view).
- **Concurrency note**: executed alongside another live session editing the same repo — its work
  was landed as two labeled snapshot commits, T9's commit was hunk-split via git plumbing, and
  T10/T11 were built on an isolated worktree branch merged back after (one trivial doc conflict).
- **Etapa-1 D4 formally closed** by OBS-06; known micro-race documented: output beginning before
  `pipe-pane` arming (instant-banner shims only; real TUIs paint later) can predate the transcript.

## Testing posture (updated from etapa 1)

Vitest EXISTS in the repo now (`apps/desktop` — tours tests). This etapa mirrors it into
`agent-host` because `lib/term-scan.ts` is stateful escape-sequence parsing — the first daemon
logic where "typecheck + smoke" is genuinely insufficient.

| Gate | Command | When |
|---|---|---|
| quick | `pnpm -r typecheck` | every task |
| unit | `pnpm --filter @moide/agent-host test` (vitest, new) | T3 + anything touching term-scan |
| smoke | `pnpm --filter @moide/agent-host smoke` (daemon running; dev-dir default now works bare) | daemon-touching tasks |
| manual | spec Independent Tests (real tmux + `claude`) | T15 |

Coverage matrix: daemon pure libs → **unit**; everything else → none (typecheck/smoke/manual), as
etapa 1.

## Execution rules for ALL tasks (COMMON)

- **Comments rule is now enforced by hook** (`.claude/rules/best-practices/comments.md` +
  PostToolUse `check-comments.mjs`): new comments only as SHORT JSDoc (1–3 lines, English) above
  declarations; never inline `//` mid-code. Files you touch that carry legacy long comments: trim/
  convert them per the rule as part of your edit (expect hook feedback; `/check-comments` sweeps).
  Diffs in etapa-1 files will therefore include comment cleanup — that is intended, not scope creep.
- Never use `pipe-pane -o` anywhere (toggle semantics — design §Research 1).
- Zero behavior change for pty sessions and for tmux flows that don't use the new features.
- UI strings via `translations.ts` (pt-BR + en), no hardcoded copy.

## Decisions inherited from design (do not re-litigate in tasks)

Constants table (design §Constants); transitions-only broadcasts; truncate-at-16MB rotation;
plain-text thumbs; stop-then-start re-arm; session-level activity fields; vitest in agent-host.

---

## Execution Plan

### Phase 1 — Contracts & pure lib (parallel)

```
T1 [P]   T2 [P]   T3 [P]   T4 [P]      (4 disjoint file sets)
```

### Phase 2 — Driver (sequential, same files)

```
T4 ──→ T5 ──→ T6
```

### Phase 3 — Daemon core

```
T4 ──────→ T7 ─┐
(T1,T3,T5,T7) ─┴→ T8 ──→ T9 [wire-in]
(T2,T5,T6) ──────→ T10 [P with T8/T9]
T8 ──────────────→ T11
```

### Phase 4 — UI (sequential — shared Sidebar/TeamRoster/App/translations)

```
(T1) ──→ T12 ──→ T13 ──→ T14
```

### Phase 5 — Validation

```
all ──→ T15
```

---

## Task Breakdown

### T1: Protocol — activity fields on SessionInfo [P]

**What**: `SessionInfoSchema` gains `activity: z.enum(['working','idle','attention']).optional()`
and `lastOutputAt: z.number().optional()`, doc'd as backend/adapter-generic, absent on pty
(follow the `usage`/`attachCommand` optional-field doc style, but SHORT per comments rule).
**Where**: `packages/protocol/src/entities.ts`
**Depends on**: None · **Reuses**: `usage` field precedent
**Requirement**: OBS-04

**Done when**: fields exported via barrel; `pnpm -r typecheck` green.
**Tests**: none · **Gate**: quick
**Commit**: `feat(protocol): session activity fields (working/idle/attention)`

---

### T2: Protocol — transcript/preview messages [P]

**What**: client `session.transcript` {requestId, sessionId, maxBytes optional} and
`session.preview` {requestId, sessionId}; server `session.transcript.result` {requestId,
sessionId, text, truncated} and `session.preview.result` {requestId, sessionId, text}. Nothing
else (no push variants).
**Where**: `packages/protocol/src/messages/client.ts`, `messages/server.ts`
**Depends on**: None · **Reuses**: requestId pairing style
**Requirement**: OBS-05, OBS-09

**Done when**: unions extended; parse round-trip fine; `pnpm -r typecheck` green.
**Tests**: none · **Gate**: quick
**Commit**: `feat(protocol): session.transcript + session.preview request/reply`

---

### T3: term-scan pure lib + vitest infra in agent-host [P]

**What**: (a) `lib/term-scan.ts`: `stripTerminalSequences(text)` (CSI/OSC/ESC/C0 removal per
design §Components 3) + `createBelScanner()` (stateful BEL-not-OSC across chunks). (b) Vitest
mirrored from desktop: `vitest.config.ts`, `"test": "vitest run"` script, `vitest` devDep in
`packages/agent-host/package.json`, tests in `src/lib/__tests__/term-scan.test.ts` covering AT
MINIMUM: naked BEL fires; `ESC ] 0 ; title BEL` does not; OSC split across two chunks does not;
`ESC \` (ST) also terminates OSC; CSI color codes stripped; plain text + newlines preserved;
`\r\n` normalized.
**Where**: `packages/agent-host/{package.json,vitest.config.ts}`,
`packages/agent-host/src/lib/term-scan.ts`, `src/lib/__tests__/term-scan.test.ts`
**Depends on**: None · **Reuses**: `apps/desktop/vitest.config.ts` shape
**Requirement**: OBS-10, OBS-05 (strip)

**Done when**: ≥7 unit tests pass via `pnpm --filter @moide/agent-host test`; typecheck green;
`pnpm install` lockfile updated.
**Tests**: unit · **Gate**: quick + unit
**Commit**: `feat(agent-host): term-scan lib (strip + BEL-not-OSC) with vitest`

---

### T4: Transcript paths + constants in config [P]

**What**: `ensureTranscriptsDir()` + `transcriptFilePath(sessionName)` in `lib/config.ts`
(pattern: `ensureTmuxExitStatusDir`), plus the observability constants (design §Constants) —
export from wherever fits the file's organization (constants co-located with their owners is
fine; document the single home chosen).
**Where**: `packages/agent-host/src/lib/config.ts`
**Depends on**: None · **Reuses**: exit-status dir helpers
**Requirement**: OBS-01

**Done when**: helpers exported; dir created 0700-ish default, files planned 0600 (T5 sets mode);
typecheck green.
**Tests**: none · **Gate**: quick
**Commit**: `feat(agent-host): transcripts dir + observability constants`

---

### T5: tmux driver — arm transcripts (spawn + reattach)

**What**: `SessionBackendDriver.transcriptPath?(backendSessionId)` on the contract; tmux driver:
at `spawn()` (after `new-session`, target `$id`) and at `reattach()` (target name) run
**stop-then-start**: `pipe-pane` (no args) then `pipe-pane 'cat >> "<abs path>"'`; create the file
0600 (`fs.openSync` 'a', 0o600, close) BEFORE arming so mode is ours; failures log + continue.
pty: method omitted.
**Where**: `packages/agent-host/src/backends/types.ts`, `backends/tmux.ts`
**Depends on**: T4 · **Reuses**: `serverFlags()`, spawn/reattach structure
**Requirement**: OBS-01 (AC1, AC2)

**Done when**: manual probe — spawn session via daemon, transcript file grows; kill daemon,
output continues into file; restart daemon → still piping (no `-o` anywhere, grep-verified);
typecheck green.
**Tests**: none · **Gate**: quick + smoke
**Commit**: `feat(agent-host): pipe-pane transcripts armed at spawn/reattach`

---

### T6: tmux driver — capturePreview

**What**: `SessionBackendDriver.capturePreview?(backendSessionId): Promise<string>` — tmux:
`capture-pane -p -J -t <target>` via `run()`; error → `''`.
**Where**: `packages/agent-host/src/backends/types.ts`, `backends/tmux.ts`
**Depends on**: T5 (same files)
**Requirement**: OBS-09

**Done when**: returns visible screen text for a live session, `''` for dead; typecheck green.
**Tests**: none · **Gate**: quick
**Commit**: `feat(agent-host): capture-pane preview on the driver`

---

### T7: transcript-watcher

**What**: `watchers/transcript-watcher.ts` — fs.watch on transcripts dir; per-file offset
tracking; on debounced event (300 ms) read appended delta, emit
`onActivity(sessionName, appendedBuffer, atMs)`; offset→0 when file shrank; enforce 16 MB
truncate here (single writer-side owner of rotation); disposer.
**Where**: `packages/agent-host/src/watchers/transcript-watcher.ts` (new)
**Depends on**: T4 · **Reuses**: usage-watcher skeleton
**Requirement**: OBS-01 (rotation), OBS-02

**Done when**: manual probe (append to a file in the dir → callback with exact delta); typecheck.
**Tests**: none (fs-glue; logic-free by design — deltas/rotation exercised in T15) · **Gate**: quick
**Commit**: `feat(agent-host): transcript watcher (growth deltas, rotation)`

---

### T8: Activity engine in SessionManager

**What**: `applyTranscriptActivity(sessionName, appended, at)` (lookup by backendSessionId like
`applyBackendExit`; per-session BEL scanner from T3; sets working/attention + lastOutputAt);
2 s sweep demotes working→idle at 4 s quiet; `input()` clears attention; broadcasts only on state
change (usage-style skip); boot seeding of `lastOutputAt` from transcript mtime (via
driver.transcriptPath) after reconcile; `awaitFirstSettle(sessionId, {settleMs, timeoutMs})`
event-driven helper; transcript file deleted in `remove()` + orphan sweep at boot (mirror
`sweepOrphanExitFiles`).
**Where**: `packages/agent-host/src/managers/session-manager.ts`
**Depends on**: T1, T3, T5, T7
**Requirement**: OBS-01 (cleanup), OBS-03, OBS-06 (helper), OBS-10 (set/clear)
**⚠ Comments**: this file is legacy-comment-heavy — cleanup per COMMON is part of this task's diff.

**Done when**: transitions broadcast exactly on edges; sweep is ONE timer; typecheck + smoke green.
**Tests**: none (engine is thin over tested term-scan; timing validated T15) · **Gate**: quick + smoke
**Commit**: `feat(agent-host): session activity engine (working/idle/attention)`

---

### T9: Boot wiring

**What**: `index.ts`: start transcript-watcher → `manager.applyTranscriptActivity`; dispose on
shutdown; order: after reconcile + mtime seeding. tmux-backend only (pty: watcher not started).
**Where**: `packages/agent-host/src/index.ts`
**Depends on**: T7, T8 · **Reuses**: usage/exit watcher wiring lines
**Requirement**: OBS-02

**Done when**: boot logs sane on both backends; typecheck + smoke green.
**Tests**: none · **Gate**: quick + smoke
**Commit**: `feat(agent-host): wire transcript watcher at boot`

---

### T10: Server routing — transcript + preview [P with T8/T9]

**What**: route `session.transcript` (driver.transcriptPath → tail read ≤ clamp → T3 strip →
reply w/ truncated flag; missing/pty → `text:''`) and `session.preview`
(driver.capturePreview → reply). requestId/typed-error shape as existing routes.
**Where**: `packages/agent-host/src/server.ts`
**Depends on**: T2, T5, T6 (T3 for strip)
**Requirement**: OBS-05, OBS-09

**Done when**: WS probe returns stripped tail + preview text; typecheck + smoke green.
**Tests**: none · **Gate**: quick + smoke
**Commit**: `feat(agent-host): serve transcript tail + screen preview`

---

### T11: TeamManager readiness gate (D4 fix)

**What**: replace immediate front `sendKeys` with `await awaitFirstSettle(sessionId, {settleMs:
READY_SETTLE_MS, timeoutMs: READY_TIMEOUT_MS})`; `'timeout'` → send anyway + log. No other
team-manager changes.
**Where**: `packages/agent-host/src/managers/team-manager.ts`
**Depends on**: T8
**Requirement**: OBS-06

**Done when**: created team with front → message SUBMITTED in claude (manual, also T15); typecheck.
**Tests**: none · **Gate**: quick
**Commit**: `feat(agent-host): ready-gated front delivery`

---

### T12: UI — status dots + badge attention

**What**: dot states on sidebar session rows, team member rows, roster cards: running+working
(pulse), running+idle (dim), attention (accent); exited untouched. Times badge: attention accent
when any active-team member `attention` (failed-red precedence). Relative "última atividade" on
roster card meta. Translations (pt-BR + en).
**Where**: `apps/desktop/src/components/Sidebar.tsx`, `components/TeamRoster.tsx`,
`i18n/translations.ts` (+ `App.tsx` only if a prop is missing)
**Depends on**: T1
**Requirement**: OBS-07

**Done when**: states render from `SessionInfo.activity`; no invented client heuristics; typecheck.
**Tests**: none · **Gate**: quick
**Commit**: `feat(desktop): live activity dots + attention badge`

---

### T13: UI — roster thumbnails

**What**: mono `<pre>` preview block per roster card fed by `session.preview` request/reply;
refresh every 3 s ONLY while roster mounted (cleanup on unmount); skeleton on first load; hidden
when backend pty / empty reply.
**Where**: `apps/desktop/src/components/TeamRoster.tsx`, `App.tsx` (request helper),
`translations.ts`
**Depends on**: T2, T12 (same files)
**Requirement**: OBS-09

**Done when**: thumbs live-update; no interval leak (strict-mode safe); typecheck.
**Tests**: none · **Gate**: quick
**Commit**: `feat(desktop): roster screen thumbnails`

---

### T14: UI — activity drawer

**What**: drawer (reuse `ui/sheet.tsx`) opened from a dedicated icon on the roster card (card
click stays = open terminal): member header (role, state dot, última atividade), stripped
transcript tail (`session.transcript`, mono, autoscroll bottom), refetch on that session's
`session.updated` transitions while open, copy-attach affordance reuse.
**Where**: `apps/desktop/src/components/TeamRoster.tsx` (or extracted `ActivityDrawer.tsx`),
`App.tsx`, `translations.ts`
**Depends on**: T13
**Requirement**: OBS-08

**Done when**: drawer shows real output w/o ANSI garbage; ended-team member still shows last
transcript; typecheck.
**Tests**: none · **Gate**: quick
**Commit**: `feat(desktop): member activity drawer (transcript tail)`

---

### T15: E2E validation + docs sync

**What**: run spec Independent Tests live (macOS, brew tmux, real `claude`): (1) dots flip
working→idle, transition-only WS frames; (2) drawer marker test + daemon-restart transcript
continuity; (3) front SUBMITTED (D4 fixed); (4) thumbs; (5) attention via a BEL-emitting probe
(and OSC-title no-fire); (6) pty run — features absent, zero regressions. Full gates: typecheck +
unit + smoke. Docs in SAME commit: spec Status → Shipped + checkboxes + traceability Done;
proposal Roadmap row 2 → ✅; CLAUDE.md testing sentence updated (vitest exists in desktop +
agent-host).
**Where**: manual + `spec.md`, `../proposal.md`, `CLAUDE.md`
**Depends on**: T1–T14
**Requirement**: all (OBS-01..10)

**Done when**: all boxes in spec Success Criteria checked.
**Tests**: manual · **Gate**: full
**Commit**: `docs(specs): observability shipped — roadmap + spec status`

---

## Diagram-Definition Cross-Check

| Task | Depends on (body) | Diagram | Status |
|---|---|---|---|
| T1–T4 | None | Phase-1 roots [P] | ✅ |
| T5 | T4 | T4→T5 | ✅ |
| T6 | T5 | T5→T6 | ✅ |
| T7 | T4 | T4→T7 | ✅ |
| T8 | T1,T3,T5,T7 | joined arrows → T8 | ✅ |
| T9 | T7,T8 | T8→T9 | ✅ |
| T10 | T2,T5,T6 (+T3 strip) | (T2,T5,T6)→T10 ∥ T8 | ✅ |
| T11 | T8 | T8→T11 | ✅ |
| T12 | T1 | (T1)→T12 | ✅ |
| T13 | T2,T12 | T12→T13 | ✅ |
| T14 | T13 | T13→T14 | ✅ |
| T15 | all | all→T15 | ✅ |

## Test Co-location Validation

| Task | Layer | Matrix requires | Task says | Status |
|---|---|---|---|---|
| T1,T2 | protocol schemas | none | none+quick | ✅ |
| T3 | daemon pure lib | **unit** | unit (≥7 cases, same task) | ✅ |
| T4 | config helpers | none | none+quick | ✅ |
| T5–T7,T9,T10 | driver/watcher/server glue | none | none+quick(+smoke) | ✅ |
| T8,T11 | managers | none (thin over tested lib) | none+quick(+smoke) | ✅ |
| T12–T14 | UI | none | none+quick | ✅ |
| T15 | e2e | manual | manual+full | ✅ |

## Granularity Check

| Task | Scope | Status |
|---|---|---|
| T1,T2,T4 | one file / one union each | ✅ |
| T3 | one lib + its own test infra (cohesive: tests ARE the deliverable) | ✅ |
| T5,T6 | driver same-file sequence, one method each | ✅ |
| T7 | one watcher | ✅ |
| T8 | one engine in one file (helper + sweep + cleanup cohesive around one state) | ✅ |
| T9–T11 | one concern each | ✅ |
| T12–T14 | one UI surface each | ✅ |
| T15 | validation only | ✅ |
