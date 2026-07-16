# Control (etapa 3) — Tasks

**Spec**: `.specs/features/tmux-orchestration/03-control/spec.md`
**Design**: `.specs/features/tmux-orchestration/03-control/design.md`
**Status**: Shipped 2026-07-16 — T1–T13 landed (see git log); respawn exit-lifecycle fix (T13 e2e) folded into design §Research 15

## Testing posture (inherited from etapa 2)

Vitest exists in BOTH `apps/desktop` and `packages/agent-host`. Coverage matrix: daemon pure libs
→ **unit** (T2 extends term-scan's suite); managers/driver/server/UI → typecheck + smoke + manual
(T13). The etapa-2 e2e harness recipe (isolated `MOIDE_DIR_NAME`, WS probe scripts, `claude` shim
on PATH, PATH fix for the broken `~/.orca/...` tmux shim) is the T13 template.

| Gate | Command | When |
|---|---|---|
| quick | `pnpm -r typecheck` | every task |
| unit | `pnpm --filter @moide/agent-host test` | T2 + anything touching term-scan |
| smoke | `pnpm --filter @moide/agent-host smoke` (daemon running) | daemon-touching tasks |
| manual | spec Independent Tests (real tmux + `claude` + shell members) | T13 |

## Execution rules for ALL tasks (COMMON)

- Comments rule (hook-enforced, `.claude/rules/best-practices/comments.md`): SHORT JSDoc (1–3
  lines, English) above declarations only; never inline `//`; clean legacy comments in touched
  files as part of the edit.
- **Ordering law on dead panes** (design §Research 5): NEVER run `pipe-pane` or `paste-buffer`
  against a dead pane — respawn first, then re-arm, then paste. `pipe-pane -o` remains banned
  (etapa 2); `pipe-pane -I` is now ALSO banned (design §Research 12 — it closes the transcript pipe).
- Never pass `-w` to `load-buffer`/`set-buffer` (clipboard leak — design §Research 10).
- Zero behavior change for pty sessions beyond the documented sendText/interrupt write paths; all
  new UI affordances hidden on pty (existing `backend === 'tmux'` gates).
- UI copy via `translations.ts` (pt-BR + en). Provider-blind core: interrupt bytes come from the
  adapter seam, never hardcoded per provider outside `packages/adapters`.

## Decisions inherited from design (do not re-litigate)

No-command `respawn-pane -k`; kill-session members not respawnable; always `paste-buffer -p`;
unique named buffer per send + delete; broadcast = loop over `sendText` (no shared buffer); one
sanitize choke point in `SessionManager.sendText` (fronts re-routed through it); interrupt =
fire-and-forget bytes, default `0x03`, Claude Code `0x1b`; no auto-refront on respawn;
`SENDTEXT_MAX_BYTES` 32 KB.

---

## Execution Plan

### Phase 1 — Contracts & pure lib (parallel)

```
T1 [P]   T2 [P]   T3 [P]      (3 disjoint file sets)
```

### Phase 2 — Driver (sequential, same files)

```
T4 ──→ T5 ──→ T6
```

### Phase 3 — Daemon core

```
(T2,T3,T4,T5) ──→ T7 ──┬──→ T8 [same file after T7]
                       └──→ T9 [P with T8]
(T1,T7,T8,T9) ─────────────→ T10
```

### Phase 4 — UI (sequential — shared drawer/roster/App/translations)

```
(T1) ──→ T11 ──→ T12
```

### Phase 5 — Validation

```
all ──→ T13
```

---

## Task Breakdown

### T1: Protocol — control messages [P]

**What**: client union gains `session.sendText` {requestId, sessionId, text},
`session.interrupt` {sessionId} (fire-and-forget, doc'd like `session.input`),
`session.respawn` {requestId, sessionId}, `team.broadcast` {requestId, teamId, text};
server union gains `session.sendText.result` {requestId, sessionId, ok},
`session.respawn.result` {requestId, sessionId, ok},
`team.broadcast.result` {requestId, teamId, delivered: [{memberName, ok}]}.
**Where**: `packages/protocol/src/messages/client.ts`, `messages/server.ts`
**Depends on**: None · **Reuses**: requestId pairing + absence-vs-typed-error split (etapa 2)
**Requirement**: CTL-01, CTL-04, CTL-08, CTL-09

**Done when**: unions extended; parse round-trip fine; `pnpm -r typecheck` green.
**Tests**: none · **Gate**: quick
**Commit**: `feat(protocol): control messages — sendText, interrupt, respawn, broadcast`

---

### T2: sanitizeTextPayload pure lib + unit tests [P]

**What**: `sanitizeTextPayload(text: string): string` in `lib/term-scan.ts` — normalize `\r\n`→
`\n`, drop lone `\r`, strip C0 controls except `\n`/`\t` (ESC included ⇒ no `ESC[201~`
bracket-escape injection, no tmux ≥3.7 vis divergence). Unit tests (≥5 named cases): plain
multiline preserved; ESC stripped; `ESC[201~` neutralized (no ESC survives); `\r\n` normalized;
tabs kept; C0 (e.g. 0x07, 0x03) stripped.
**Where**: `packages/agent-host/src/lib/term-scan.ts`, `src/lib/__tests__/term-scan.test.ts`
**Depends on**: None · **Reuses**: etapa-2 vitest infra + test file
**Requirement**: CTL-02 (sanitize)

**Done when**: tests pass via `pnpm --filter @moide/agent-host test`; typecheck green.
**Tests**: unit · **Gate**: quick + unit
**Commit**: `feat(agent-host): sanitizeTextPayload (control-byte strip) with tests`

---

### T3: Adapter seam — interruptSequence [P]

**What**: `AgentAdapter.interruptSequence?: string` (raw bytes, SHORT JSDoc: provider-blind,
default 0x03 applied by the daemon); `claude-code.ts` sets `'\x1b'` (ESC stops the turn, keeps the
TUI). `shell.ts` untouched (default applies).
**Where**: `packages/adapters/src/types.ts`, `src/claude-code.ts`
**Depends on**: None · **Reuses**: optional-field precedent (`authEnvVars`, `roleInstruction`)
**Requirement**: CTL-04

**Done when**: field exported; typecheck green.
**Tests**: none · **Gate**: quick
**Commit**: `feat(adapters): interruptSequence seam (claude-code = ESC)`

---

### T4: tmux driver — sendKeys bracketed-paste upgrade

**What**: upgrade `sendKeys(target, text)` in place: single-line < `SENDTEXT_BUFFER_THRESHOLD`
keeps `-l` literal + separate `Enter`; multiline OR ≥ threshold switches to
`load-buffer -b moide-send-<seq> -` (stdin) → `paste-buffer -p -t <target> -b <name>` →
`send-keys -t <target> Enter` → best-effort `delete-buffer -b <name>`. Unique buffer name per
call (module counter). Move the 500 literal to `SENDTEXT_BUFFER_THRESHOLD` in `lib/config.ts`
(+ add `SENDTEXT_MAX_BYTES = 32 * 1024` while there — enforced by T7, homed with the constants).
Contract JSDoc in `types.ts` documents submit semantics + that callers pass sanitized text.
**Where**: `packages/agent-host/src/backends/tmux.ts`, `backends/types.ts`,
`src/lib/config.ts` (constants only)
**Depends on**: None (T2 is a caller-side concern) · **Reuses**: existing sendKeys + run() helpers
**Requirement**: CTL-02

**Done when**: manual probe — 3-line text pastes as ONE block into a `claude` pane and as plain
lines into `cat`; buffers deleted (`tmux list-buffers` clean); typecheck green.
**Tests**: none · **Gate**: quick
**Commit**: `feat(agent-host): bracketed-paste text delivery (multiline-safe sendKeys)`

---

### T5: tmux driver — sendBytes

**What**: optional contract `sendBytes?(target, bytes: Uint8Array | string)` + tmux impl via
`send-keys -t <target> -H <hex...>` (one hex token per byte). No sanitization (control bytes are
the point). pty MUST NOT implement.
**Where**: `packages/agent-host/src/backends/types.ts`, `backends/tmux.ts`
**Depends on**: T4 (same files)
**Requirement**: CTL-04

**Done when**: probe — `sendBytes(target, '\x03')` stops a `sleep 100` in a shell pane; typecheck.
**Tests**: none · **Gate**: quick
**Commit**: `feat(agent-host): raw byte delivery via send-keys -H`

---

### T6: tmux driver — respawn

**What**: optional contract `respawn?(target)` + tmux impl: `respawn-pane -k -t <target>` with NO
command (tmux re-runs the original argv — design §Research 1), then re-arm the transcript
stop-then-start on the SAME target (ordering: only after respawn — never on a dead pane). Throws
on tmux error (pane gone). pty MUST NOT implement.
**Where**: `packages/agent-host/src/backends/types.ts`, `backends/tmux.ts`
**Depends on**: T5 (same files) · **Reuses**: `armTranscript` (etapa 2)
**Requirement**: CTL-06

**Done when**: probe — kill a pane's shell (`exit`), `respawn()` brings the same command back,
scrollback intact (`capture-pane -S-` still shows pre-death lines), transcript file keeps
appending; typecheck green.
**Tests**: none · **Gate**: quick
**Commit**: `feat(agent-host): respawn-pane in place (original argv, transcript re-armed)`

---

### T7: SessionManager — sendText + interrupt

**What**: `sendText(sessionId, text): Promise<boolean>` — sanitize via `sanitizeTextPayload`,
reject > `SENDTEXT_MAX_BYTES` with typed error, tmux → `driver.sendKeys(nativeId, …)`,
pty → session `write(text + '\r')`, returns delivered-ok (absence ⇒ false, never throw for
dead/missing targets). `interrupt(sessionId): void` — resolve sequence via new
`getInterruptSequence(adapterId)` constructor callback (wired in `index.ts` from the adapter map,
default `'\x03'`), tmux → `driver.sendBytes`, pty → `write(seq)`, fire-and-forget, no activity
mutation.
**Where**: `packages/agent-host/src/managers/session-manager.ts`, `src/index.ts` (callback wiring)
**Depends on**: T2, T3, T4, T5
**Requirement**: CTL-01, CTL-02, CTL-04

**Done when**: WS-less probe (direct manager call in a scratch daemon) delivers to shell member;
typecheck + smoke green.
**Tests**: none · **Gate**: quick + smoke
**Commit**: `feat(agent-host): sendText + adapter-aware interrupt on the manager`

---

### T8: SessionManager — respawn resurrection

**What**: `respawn(sessionId): Promise<boolean>` — guards (`session_running` when not exited;
`respawn_unavailable` when driver lacks respawn); serialize per session (in-flight set); remove
the `.exit` file BEFORE respawning; `await driver.respawn(nativeId)`; on success flip
`exited → running`: clear `exitCode`, reset activity/`lastOutputAt`/BEL scanner, persist,
broadcast `session.updated`; on failure stay exited and return false.
**Where**: `packages/agent-host/src/managers/session-manager.ts`
**Depends on**: T6, T7 (same file)
**Requirement**: CTL-07

**Done when**: probe — exited session flips to running with fresh activity on first output; double
respawn rejected; typecheck + smoke green.
**Tests**: none · **Gate**: quick + smoke
**Commit**: `feat(agent-host): session resurrection (exited→running via respawn)`

---

### T9: TeamManager — broadcast + front unification [P with T8]

**What**: `broadcast(teamId, text)` — typed `team_ended` on ended teams; snapshot RUNNING members;
sequential `sessionManager.sendText` per member; collect `{memberName, ok}`; zero running ⇒ `[]`.
`deliverFront` switches its delivery call from `driver.sendKeys` to `sessionManager.sendText`
(settle gate unchanged) — fronts gain sanitize + multiline safety with no other behavior change.
Add `memberTeamStatus(sessionId): 'active' | 'ended' | undefined` lookup for T10's respawn guard.
**Where**: `packages/agent-host/src/managers/team-manager.ts`
**Depends on**: T7
**Requirement**: CTL-02 (front), CTL-09

**Done when**: typecheck + smoke green; front path verified in T13.
**Tests**: none · **Gate**: quick + smoke
**Commit**: `feat(agent-host): team broadcast fan-out + fronts via sendText`

---

### T10: Server routing — control messages

**What**: route `session.sendText` (reply `.result` with ok), `session.interrupt` (no reply),
`session.respawn` (guard: member of an `ended` team ⇒ typed `team_ended` via
`teamManager.memberTeamStatus`; reply `.result`), `team.broadcast` (reply `.result` with
delivered[]). Typed-error shape identical to sibling routes; `payload_too_large` surfaces from T7.
**Where**: `packages/agent-host/src/server.ts`
**Depends on**: T1, T7, T8, T9
**Requirement**: CTL-01, CTL-04, CTL-08, CTL-09

**Done when**: WS probe exercises all four; typecheck + smoke green.
**Tests**: none · **Gate**: quick + smoke
**Commit**: `feat(agent-host): serve control routes (sendText/interrupt/respawn/broadcast)`

---

### T11: UI — drawer chat + interrupt

**What**: drawer (`ActivityDrawer.tsx`) gains a chat input for RUNNING members (textarea,
Cmd/Ctrl+Enter + button, in-flight disable, `ok:false` inline error); interrupt icon-button in
the drawer header AND on roster card action rows (running only). Request helpers in `App.tsx`
mirroring `fetchSessionPreview` (pending map, error→null, disconnect flush); interrupt is
send-and-forget. Translations (pt-BR + en) under `teams.control.*`.
**Where**: `apps/desktop/src/components/teams/ActivityDrawer.tsx`,
`components/teams/TeamRoster.tsx`, `App.tsx`, `i18n/translations.ts`
**Depends on**: T1
**Requirement**: CTL-03, CTL-05

**Done when**: chat delivers to a shell member (visible in transcript refresh); interrupt stops a
loop; pty teams show neither; typecheck green.
**Tests**: none · **Gate**: quick
**Commit**: `feat(desktop): member chat box + interrupt`

---

### T12: UI — respawn + broadcast bar

**What**: respawn button on roster cards + drawer for `exited` members of ACTIVE teams (in-flight
spinner; success arrives via `session.updated`; `ok:false` inline/toast error). Broadcast input
bar on the roster header (running-count hint placeholder, same submit ergonomics, delivered
summary line — "N/M entregues" + failed names when partial). Translations.
**Where**: `apps/desktop/src/components/teams/TeamRoster.tsx` (+ `ActivityDrawer.tsx`),
`App.tsx`, `i18n/translations.ts`
**Depends on**: T11 (same files)
**Requirement**: CTL-08, CTL-10

**Done when**: exited member respawns from the card and comes back live (dot + thumb resume);
broadcast reaches all running members; typecheck green.
**Tests**: none · **Gate**: quick
**Commit**: `feat(desktop): member respawn + team broadcast bar`

---

### T13: E2E validation + docs sync

**What**: run spec Independent Tests live (macOS, brew tmux, PATH fix; shell members for loops,
one real `claude` member for the role-instruction respawn check): (1) 3-line chat message arrives
as ONE submitted message; (2) interrupt stops a shell loop AND a claude generation (Escape); (3)
respawn: kill member process → respawn → same role instruction active, transcript continuous,
daemon-restart survivability; kill-session member → `ok:false`; running member → typed error;
(4) broadcast partial-delivery outcomes; (5) pty regression (sendText/interrupt write paths work,
respawn absent, UI hides all affordances); (6) multiline FRONT regression (etapa-1 path upgraded).
Full gates: typecheck + unit + smoke. Docs in SAME commit: spec Status → Shipped + checkboxes +
traceability Done; proposal Roadmap row 3 → ✅; fold any new empirical findings into design
§Research (etapa-2 precedent).
**Where**: manual + `spec.md`, `design.md`, `../proposal.md`
**Depends on**: T1–T12
**Requirement**: all (CTL-01..10)

**Done when**: all spec Success Criteria boxes checked.
**Tests**: manual · **Gate**: full
**Commit**: `docs(specs): control shipped — roadmap + spec status`

---

## Diagram-Definition Cross-Check

| Task | Depends on (body) | Diagram | Status |
|---|---|---|---|
| T1–T3 | None | Phase-1 roots [P] | ✅ |
| T4 | None (phase order only) | Phase-2 root | ✅ |
| T5 | T4 | T4→T5 | ✅ |
| T6 | T5 | T5→T6 | ✅ |
| T7 | T2,T3,T4,T5 | joined arrows → T7 | ✅ |
| T8 | T6,T7 | T7→T8 | ✅ |
| T9 | T7 | T7→T9 ∥ T8 | ✅ |
| T10 | T1,T7,T8,T9 | joined → T10 | ✅ |
| T11 | T1 | (T1)→T11 | ✅ |
| T12 | T11 | T11→T12 | ✅ |
| T13 | all | all→T13 | ✅ |

## Test Co-location Validation

| Task | Layer | Matrix requires | Task says | Status |
|---|---|---|---|---|
| T1 | protocol schemas | none | none+quick | ✅ |
| T2 | daemon pure lib | **unit** | unit (≥5 cases, same task) | ✅ |
| T3 | adapter metadata | none | none+quick | ✅ |
| T4–T6 | driver | none | none+quick (manual probes) | ✅ |
| T7–T10 | managers/server | none | none+quick(+smoke) | ✅ |
| T11–T12 | UI | none | none+quick | ✅ |
| T13 | e2e | manual | manual+full | ✅ |

## Granularity Check

| Task | Scope | Status |
|---|---|---|
| T1 | one protocol delta (7 schemas, one concern) | ✅ |
| T2 | one pure function + its tests | ✅ |
| T3 | one optional field, two files | ✅ |
| T4–T6 | driver same-file sequence, one capability each | ✅ |
| T7 | two thin manager methods sharing wiring | ✅ |
| T8 | one state machine | ✅ |
| T9 | one fan-out + one delivery-path switch | ✅ |
| T10 | routing only | ✅ |
| T11–T12 | one UI surface pair each | ✅ |
| T13 | validation only | ✅ |
