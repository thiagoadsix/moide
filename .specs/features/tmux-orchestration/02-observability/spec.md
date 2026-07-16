# Feature: Observability (etapa 2 de tmux-orchestration)

**Parent**: `.specs/features/tmux-orchestration/proposal.md` (source of truth — update its Roadmap table when this etapa changes status)
**Prototype**: `prototypes/mockups/tmux-agent-teams/2-observability.html` (states/timeline) + `1-cockpit.html` (drawer, thumbnails, status dots)
**Research**: tmux wiki Advanced-Use + Control-Mode re-mined 2026-07-16 (subagent report distilled into `design.md` §Research Findings; corrections folded into proposal §Scripting rules / §Control mode)
**Status**: Shipped — 2026-07-16 (validated: daemon e2e over real tmux + browser UAT with live Claude Code members; see tasks.md Execution notes)

## Problem Statement

Etapa 1 ships teams, but their status is binary: running or exited. To know whether a worker is
producing output, sitting idle, or waiting for a human, the user must attach to each member —
which defeats the point of a cockpit. And front-text delivery is blind (etapa-1 limitation D4:
`send-keys` fires before the agent TUI finishes booting, so the Enter can be swallowed and the
message sits unsubmitted in the input).

The tmux wiki confirms the alert machinery cannot help us — activity/silence flags are set "only
if the window is not the current window", and our members are single-window detached sessions
whose window is always current. The observability backbone must therefore be the byte stream
itself: `pipe-pane` transcripts on the private server, watched by the daemon.

## Goals

- [x] Every tmux session (member or standalone) shows a live working / idle state in the sidebar
      and roster, derived poll-free from transcript growth.
- [x] Every tmux session keeps a persistent local transcript ("what was done"); a drawer shows the
      recent tail without attaching.
- [x] Roster cards show an on-demand screen thumbnail (`capture-pane`), no attach needed.
- [x] Front text is delivered only when the member's TUI is ready (fixes etapa-1 D4) — typed AND
      submitted.
- [x] Best-effort "attention" signal (BEL) surfaces agents asking for input (P2).

## Out of Scope

| Feature | Goes to |
|---|---|
| send-to-one, broadcast, interrupt, respawn | etapa 3 |
| `wait-for` gates, gate bar, reviewer blocking | etapa 4 |
| Auto-composition from context | etapa 5 |
| Configurable thresholds / Settings → Times | etapa 6 |
| Control-mode (`-CC`) event bus | Rejected for teams-as-sessions: the wiki states `%output` flows only for the client's ATTACHED session, so N member sessions would need N control clients — the multiplexing benefit evaporates. Kept as a spike note in the proposal only. |
| Semantic/structured timeline (commands run, files touched) | Future — etapa 2 timeline is the raw transcript tail |
| ANSI-colored thumbnails (`capture-pane -e` + ANSI→HTML) | Future — etapa 2 thumbs are plain text |
| pty-backend transcripts (tee on `onData`) | Not planned now — activity/transcript are tmux-backend features; UI hides the affordances when absent |

## User Stories

### P1: Live activity states ⭐

**User Story**: As a user running a team, I want each member to show working / idle live, so I
can see the team breathing without attaching to anyone.

**Acceptance Criteria**:
1. WHEN a tmux session spawns THEN the driver SHALL arm a transcript pipe:
   `pipe-pane 'cat >> "<configDir>/transcripts/<session_name>.log"'` — started explicitly, file
   mode 0600 (best-effort), append (`>>`) so a re-arm never wipes history. (OBS-01)
2. WHEN the daemon reattaches after a restart THEN it SHALL re-arm as **stop-then-start** (bare
   `pipe-pane`, then the start form). It SHALL NEVER use `pipe-pane -o`: the wiki defines `-o` as
   a TOGGLE ("starting if it is not already started, otherwise stopping it") — with the pipe
   still alive from before the restart, `-o` would silently turn the transcript OFF. (OBS-01)
3. WHEN transcript files grow THEN a transcript-watcher (fs.watch on the transcripts dir, per-file
   debounce, same shape as the usage/exit watchers) SHALL update the session's `lastOutputAt`.
   (OBS-02)
4. WHEN `now - lastOutputAt < IDLE_AFTER_MS` THEN the session's activity state SHALL be
   `working`, else `idle`; state TRANSITIONS (never per-byte events) SHALL broadcast via the
   existing `session.updated` message. (OBS-03)
5. WHEN activity exists THEN `SessionInfo` SHALL carry it as optional, adapter-generic fields
   (`activity`, `lastOutputAt`) — absent on pty sessions and on tmux sessions with no output yet;
   non-team sessions get the same signal for free (a member IS a session). (OBS-04)
6. WHEN the sidebar or roster renders a running tmux session THEN it SHALL show the state dot:
   working (pulsing) / idle (dim); existing exited rendering is unchanged. (OBS-07)

**Independent Test**: create a team; while a member prints output its dot pulses (working);
stop typing/output for > IDLE_AFTER_MS → dot dims (idle); `session.updated` frames arrive only on
transitions (observe WS traffic), not continuously while output streams.
✅ PASSED 2026-07-16 — daemon e2e: working frame 308 ms after output, idle at threshold+sweep,
exactly 1 transition frame during a 3 s `yes` storm; browser UAT: live team of 3 Claude members,
working→idle observed in drawer + rails. (Required the post-e2e watcher rewrite — see design
§Research 8: macOS kqueue dir-watch is deaf to held-fd appends.)

### P1: Transcript + timeline drawer ⭐

**User Story**: As a user, I want to peek at what a member printed recently ("what was done")
without attaching, so reviewing the team doesn't mean juggling N terminals.

**Acceptance Criteria**:
1. WHEN the client sends `session.transcript` (requestId, sessionId, maxBytes?) THEN the daemon
   SHALL reply with the transcript TAIL (default 64 KB), ANSI/control-stripped server-side, plus a
   `truncated` flag. (OBS-05)
2. WHEN the user opens a member's activity drawer (a dedicated affordance on the roster card —
   card click still opens the terminal, TEAM-07) THEN it SHALL show the stripped tail, the
   activity state, and a relative "última atividade" time; it refreshes on activity transitions
   while open. (OBS-08)
3. WHEN a transcript file exceeds `TRANSCRIPT_MAX_BYTES` (16 MB) THEN the daemon SHALL truncate it
   to zero (documented history loss — long-term "what was done" remains scrollback + the branch
   diff; `cat >>` keeps appending safely at the new EOF because the fd is O_APPEND). (OBS-01)
4. WHEN a session is removed THEN its transcript file SHALL be deleted; at boot, transcript files
   with no matching persisted session SHALL be swept (mirror of the exit-file orphan sweep).
   (OBS-01)
5. Transcripts SHALL never leave the machine and SHALL be created 0600 — they contain whatever
   the agent printed, which can include secrets. (OBS-01)

**Independent Test**: run a member that prints a known marker; open the drawer → marker visible,
no ANSI garbage; kill the daemon, produce more output, restart → drawer shows a CONTINUOUS
transcript (pipe-pane kept writing while the daemon was down; the file has no gap).
✅ PASSED 2026-07-16 — daemon e2e: marker round-trip with ESC bytes present in the raw file and
absent from the reply; downtime marker injected via external `tmux send-keys` landed with no gap;
re-arm after restart kept piping (stop-then-start verified). Browser UAT: drawer showed the
stripped Claude TUI tail + state + relative time; ended-member transcript retention verified at
the daemon level (files survive until `remove()`, deleted on team removal — observed live).

### P1: Ready-gated front delivery (fixes etapa-1 D4) ⭐

**User Story**: As a user creating a team with front texts, I want each front to arrive as a real
submitted first message, so members start working without me attaching to press Enter.

**Acceptance Criteria**:
1. WHEN a member spawns with a front THEN TeamManager SHALL wait for **first-settle** before
   `sendKeys`: the transcript has grown at least once (TUI painted something) AND then stayed
   quiet for `READY_SETTLE_MS` (700 ms) — i.e. the boot burst finished. (OBS-06)
2. WHEN first-settle hasn't happened within `READY_TIMEOUT_MS` (20 s) THEN the front SHALL be sent
   anyway (etapa-1 behavior as fallback) and the timeout logged. (OBS-06)
3. The wait SHALL be event-driven off the transcript-watcher signal — no sleep-polling loops.
   (OBS-06)

**Independent Test**: create a team with a front on a worker → the front appears in the member's
conversation as a SUBMITTED message (etapa-1 e2e left it unsubmitted in the input box).
✅ PASSED 2026-07-16 — daemon e2e (deterministic `claude` shim): front typed AND submitted at
first-output + 1043 ms (≈700 ms settle + 300 ms debounce); before the watcher fix it always fell
back to the 20 s timeout, which is what the pre-fix run demonstrated. Timeout fallback path also
exercised (sends + logs).

### P2: Roster thumbnails

**Acceptance Criteria**:
1. WHEN the client sends `session.preview` (requestId, sessionId) THEN the daemon SHALL reply with
   the visible screen as plain text via `capture-pane -p -J -t <target>` (no `-e`: color/attr
   escapes are future work; `-J` joins wrapped lines and preserves trailing spaces). (OBS-09)
2. WHEN the roster is visible THEN cards SHALL render the preview in a mono block and refresh it
   every ~3 s (client-driven, request/reply only — the daemon never pushes previews). (OBS-09)
3. Known limit (wiki): a never-attached session renders at its spawn size — previews are honest
   about that geometry; no resize trickery in this etapa. (OBS-09)

### P2: Attention signal (best-effort)

**Acceptance Criteria**:
1. WHEN appended transcript bytes contain a BEL (0x07) that is NOT an OSC terminator THEN the
   session SHALL enter `attention` state (broadcast like other transitions). The scanner SHALL be
   stateful across chunk boundaries — `ESC ] ... BEL` title updates (Claude Code emits these
   constantly) MUST NOT trigger attention. (OBS-10)
2. WHEN new output grows the transcript OR the user sends input to that session THEN `attention`
   SHALL clear (back to working/idle by the normal rules). (OBS-10)
3. WHEN any active-team member is in `attention` THEN the Times tab badge SHALL show the attention
   accent (red failed-state still wins); roster/sidebar dots show the attention color. (OBS-07, OBS-10)
4. Documented dependency: the agent must actually emit BEL (Claude Code: terminal bell
   notification setting). No BEL → the feature is silently absent; never guess from text patterns
   (ANSI-heavy TUI regex is explicitly rejected — proposal §Risks). (OBS-10)

## Edge Cases

- **OSC split across chunks**: `ESC ]` arrives in one fs event, its BEL terminator in the next —
  scanner state must persist per session across reads.
- **fs.watch coalescing**: multiple writes → one event; watcher reads size/stat, not event counts.
- **Rotation during read**: transcript truncated between stat and read → read yields less than
  expected; tail logic tolerates (never throws, returns what exists).
- **Daemon down, tmux alive**: pipe-pane keeps appending (it is server-side state) — on boot,
  `lastOutputAt` seeds from the file's mtime so a session that worked while the daemon was down
  doesn't boot as `idle` incorrectly... and transcripts show no gap.
- **tmux server death**: sessions resolve as today (etapa 1); their transcript files survive until
  the session record is removed → the drawer of an `ended` team member still shows its last output
  ("what was done" outlives the process).
- **Session name charset**: transcript filenames reuse the session name (already slug-safe, D1).
- **Multi-instance**: transcripts dir lives under the instance's own configDir — dev/prod/worktree
  instances never share.
- **pty backend**: no pipe-pane → no transcript/activity/preview; protocol fields stay absent and
  the UI hides the affordances (no dead buttons).
- **`pipe-pane -o` anywhere in our code or templates**: forbidden (toggle semantics) — the only
  sanctioned arm/re-arm sequence is stop-then-start.

## Requirement Traceability

| ID | Story | What | Status |
|---|---|---|---|
| OBS-01 | Activity + Transcript | Driver arms/re-arms pipe-pane transcripts (stop-then-start, never `-o`); file lifecycle: 0600, append, 16 MB truncate, delete-on-remove, boot orphan sweep | Done |
| OBS-02 | Activity | transcript-watcher: dir watch for membership + per-file fs.watch for growth (macOS kqueue — design §Research 8), per-file debounce, `lastOutputAt` + appended-bytes callback | Done |
| OBS-03 | Activity | Activity engine: working/idle state machine (IDLE_AFTER_MS), transition-only broadcasts | Done |
| OBS-04 | Activity | Protocol: `SessionInfo.activity?/lastOutputAt?` optional adapter-generic fields | Done |
| OBS-05 | Transcript | Protocol + daemon: `session.transcript` request/reply, server-side ANSI strip, tail + truncated flag | Done |
| OBS-06 | Front delivery | TeamManager first-settle gate (`READY_SETTLE_MS`/`READY_TIMEOUT_MS`), event-driven, timeout fallback | Done |
| OBS-07 | Activity UI | Status dots (liveness rails: pulse/dim/blink) + Times badge attention accent (failed-red precedence) | Done |
| OBS-08 | Timeline UI | Activity drawer on roster card: stripped tail + state + relative time, refresh on transitions | Done |
| OBS-09 | Thumbnails | Protocol + daemon `session.preview` (capture-pane -p -J) + roster card thumb w/ 3 s client pull while mounted | Done |
| OBS-10 | Attention | Stateful BEL-not-OSC scanner + attention set/clear semantics + badge wiring | Done |

**Coverage:** 10 total, 10 mapped to stories, 0 unmapped.

## Success Criteria

- [x] Independent tests of the three P1 stories pass on macOS with brew tmux (real `claude`) —
      daemon e2e (2 rounds, second after the watcher fix: all PASS) + browser UAT with a live
      3-member Claude Code team (thumbs, drawer, rails, relative times all live).
- [x] Etapa-1 D4 demonstrably fixed: front submitted at first-output + ~1 s (was 20 s timeout).
- [x] Daemon restart: activity resumes (offsets seed to file size — no stale-BEL replay) and the
      transcript is continuous across the gap (external output injected while down).
- [x] `pnpm -r typecheck` green; smoke green; vitest green (13 term-scan tests in `agent-host`,
      23 total repo-wide); pty run: no transcripts, no activity fields, empty replies, zero
      regressions (daemon e2e check 9).
- [x] Proposal Roadmap table updated in the same commits; CLAUDE.md testing note refreshed
      (vitest exists now).
