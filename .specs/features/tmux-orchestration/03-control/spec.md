# Feature: Control (etapa 3 de tmux-orchestration)

**Parent**: `.specs/features/tmux-orchestration/proposal.md` (source of truth — update its Roadmap table when this etapa changes status)
**Prototype**: `prototypes/mockups/tmux-agent-teams/1-cockpit.html` (per-member actions) + `3-orchestration.html` (broadcast/team bar)
**Research**: tmux wiki (Advanced-Use, Getting-Started, FAQ) + tmux(1) man re-mined 2026-07-16 for respawn/send-keys/paste semantics — distilled into `design.md` §Research Findings; corrections folded into proposal §Scripting rules / §capability map
**Status**: Shipped 2026-07-16

## Problem Statement

Etapas 1–2 give teams eyes: live activity, transcripts, thumbnails, a drawer per member. But the
cockpit still has no hands. When the drawer shows a member waiting for input, stuck in a loop, or
dead, the only remedy is attaching to its terminal — exactly the N-terminals juggling the cockpit
exists to eliminate. The proposal's control layer (route · broadcast · interrupt · respawn) is the
missing half: **see** (etapa 2) and now **act** (etapa 3), without ever leaving the roster.

Three facts shape the design (see design.md Research Findings for quotes):
- Our members are separate SESSIONS, so tmux's `synchronize-panes` (a window option) cannot
  broadcast across them — broadcast is a daemon-side fan-out of the same buffer.
- `respawn-pane` restarts the ORIGINAL command in the SAME pane (scrollback kept, `remain-on-exit`
  makes the dead pane wait for it) — so a member resurrects with its `--append-system-prompt`
  role instruction intact, for free, exactly as TEAM-08 AC2 anticipated.
- Multiline text typed via `send-keys` submits line-by-line in agent TUIs; bracketed paste
  (`paste-buffer -p`) delivers it as ONE paste block — this also retroactively fixes multiline
  front delivery from etapa 1.

## Goals

- [x] Send a text message to any single member from the drawer — delivered SUBMITTED (typed +
      Enter), multiline-safe, without attaching.
- [x] Interrupt a stuck/working member from the roster/drawer (adapter-aware sequence: Escape for
      Claude Code, Ctrl-C default), without attaching.
- [x] Respawn an exited member of an active team in place: same pane, same command + role
      instruction, scrollback and transcript preserved, session flips back to `running` end-to-end
      (daemon state, protocol, UI).
- [x] Broadcast one message to all running members of a team with per-member delivery outcomes.
- [x] Front delivery (etapa 1) upgraded to the same multiline-safe path (bracketed paste).

## Out of Scope

| Feature | Goes to |
|---|---|
| `wait-for` gates, gate bar, reviewer blocking, done band | etapa 4 |
| Auto-composition, front re-splitting | etapa 5 |
| Editable role templates / Settings → Times | etapa 6 |
| Respawn of members of an ENDED team (team resurrection) | Future — `ended` stays terminal (etapa-1 decision); respawn applies to exited members of ACTIVE teams only |
| Auto re-delivery of the persisted `front` on respawn | Future flag if needed — respawn restores the AGENT (system prompt via original argv), not the conversation; the drawer chat box is the explicit way to re-task it |
| Scheduled/conditional control (auto-interrupt on silence, watchdogs) | Not planned — user-initiated actions only |
| pty backend parity for respawn | Never — a pty process that exited is gone (no pane to reuse); protocol fields stay absent, UI hides the affordance (same posture as transcripts/thumbnails) |
| Send-text UI for standalone (non-team) sessions | Protocol supports it (session-level by design); sidebar affordance deferred until the drawer generalizes beyond the roster |

## User Stories

### P1: Message one member (chat without attaching) ⭐

**User Story**: As a user watching a member in the drawer, I want to type a message to that member
right there, so I can answer its question or redirect it without opening its terminal.

**Acceptance Criteria**:
1. WHEN the client sends `session.sendText` {requestId, sessionId, text} THEN the daemon SHALL
   deliver the text to that session's pane and submit it (trailing Enter), replying
   `session.sendText.result` {requestId, sessionId, ok} — `ok:false` with no typed error when the
   backend/session cannot receive detached input (absence semantics, like etapa 2). (CTL-01)
2. WHEN `text` is multiline or > the small-payload threshold THEN delivery SHALL use the tmux
   buffer path wrapped in bracketed paste (`paste-buffer -p`) so TUIs receive ONE paste block —
   never N submitted lines. Small single-line text keeps the etapa-1 literal-keys path. (CTL-02)
3. WHEN the member's activity drawer is open THEN it SHALL offer a chat input (send on
   Cmd/Ctrl+Enter, button fallback) for RUNNING members; the sent text then shows up in the
   transcript tail via the normal etapa-2 refresh (no separate echo UI). (CTL-03)
4. The etapa-1 front delivery path SHALL reuse this same delivery primitive (one implementation:
   literal for short single-line, bracketed-paste buffer otherwise) — fronts with newlines arrive
   as one submitted message. (CTL-02)

**Independent Test**: open a member's drawer, send a 3-line message → the member's TUI receives it
as ONE submitted message (visible in transcript/thumb); a shell member receives and executes it;
`ok:true` round-trips. On pty backend the chat box is absent.

### P1: Interrupt a member ⭐

**User Story**: As a user seeing a member stuck (looping, wrong direction, runaway output), I want
an interrupt button, so I can stop it now and re-task it — without attaching.

**Acceptance Criteria**:
1. WHEN the client sends `session.interrupt` {sessionId} THEN the daemon SHALL send the adapter's
   interrupt byte sequence to the pane (fire-and-forget, no reply — same posture as
   `session.input`). (CTL-04)
2. The sequence SHALL come from a new optional `AgentAdapter.interruptSequence` (raw bytes,
   provider-blind): Claude Code = `ESC` (0x1b — stops the current turn without killing the TUI);
   default/shell = `ETX` (0x03, Ctrl-C). Adapters without the field get the default. (CTL-04)
3. WHEN a member is RUNNING THEN the roster card and the drawer header SHALL show the interrupt
   affordance; it never shows for exited members or on pty-backend teams. (CTL-05)
4. Interrupt SHALL NOT change activity state directly — the transcript going quiet demotes to
   idle by the etapa-2 rules (no fake state writes). (CTL-04)

**Independent Test**: start a long-running loop in a shell member (`while true; do date; sleep 1;
done`), press interrupt → output stops (dot dims after IDLE_AFTER_MS); for a Claude Code member
mid-generation, interrupt stops the turn and the TUI stays alive awaiting input.

### P1: Respawn a dead member in place ⭐

**User Story**: As a user whose member crashed or was killed, I want to respawn it in its own
pane, so the team recovers without me recreating the team or losing that member's history.

**Acceptance Criteria**:
1. WHEN the client sends `session.respawn` {requestId, sessionId} for an EXITED tmux session THEN
   the daemon SHALL `respawn-pane -k` the member's pane WITHOUT passing a command — tmux re-runs
   the ORIGINAL launch command (adapter argv including `--append-system-prompt` with the
   `renderedInstruction`, cwd, session env) — and reply `session.respawn.result` {requestId,
   sessionId, ok}. (CTL-06)
2. WHEN the respawn succeeds THEN the session record SHALL flip `exited → running` end-to-end:
   `SessionInfo.status = 'running'`, `exitCode` cleared, activity state reset (fresh BEL scanner,
   `lastOutputAt` restarts on first output), the `.exit` file removed BEFORE the flip (so a daemon
   restart mid-flow can't re-kill it), and a `session.updated` broadcast carries the resurrection.
   (CTL-07)
3. WHEN the pane respawns THEN the transcript SHALL be re-armed stop-then-start (never `-o`) on
   the same file, STRICTLY AFTER the respawn — tmux ≥3.3 rejects `pipe-pane` on dead panes (the
   pipe itself survives death + respawn per the source, so the re-arm is belt-and-braces);
   history preserved (append), pre-death scrollback still reachable via the existing capture
   path (respawn wipes only the visible screen, not the history). (CTL-06)
4. WHEN the session is still RUNNING, is pty-backed, or its team is `ended` THEN respawn SHALL be
   rejected with a typed error (`session_running` / `respawn_unavailable` / `team_ended`). (CTL-07)
5. WHEN a member session shows `exited` on an ACTIVE team THEN the roster card and drawer SHALL
   offer respawn; after respawn the member is `running` again in roster/sidebar (etapa-1 member
   liveness reads the session map — no TeamManager state change needed beyond the broadcast). (CTL-08)
6. Respawn SHALL NOT auto-resend the persisted `front` (see Out of Scope) — the user re-tasks via
   the chat box. (CTL-08)

**Independent Test**: kill a member's process (exit the TUI) → card shows exited + respawn; press
respawn → same pane relaunches Claude Code with the role instruction active (ask it "qual seu
papel?" → it answers per the instruction), transcript file CONTINUES (no truncation), status dot
returns, exit badge gone. Respawn on a running member → typed error. After daemon restart, respawn
of a member that died while the daemon was down still works (nativeId persisted).

### P2: Broadcast to the team

**User Story**: As a user coordinating a team, I want to send one directive to all running members
("pare; rebase na main antes de continuar"), so I don't repeat myself N times.

**Acceptance Criteria**:
1. WHEN the client sends `team.broadcast` {requestId, teamId, text} THEN the daemon SHALL fan the
   delivery out (the CTL-02 path per member: paste + Enter, bracketed-paste rules) to every
   RUNNING member sequentially, replying `team.broadcast.result` {requestId, teamId,
   delivered: [{memberName, ok}]} — partial failures don't abort the fan-out. (CTL-09)
2. WHEN the team has zero running members THEN the reply carries an empty `delivered` array (no
   typed error — absence semantics). (CTL-09)
3. WHEN the roster of an ACTIVE team renders THEN a team bar SHALL offer the broadcast input
   (same submit ergonomics as the chat box) with a per-member outcome summary after send (e.g.
   "3/3 entregues"). (CTL-10)
4. Broadcast is fan-out `send-keys`/`paste-buffer` per member — NEVER `synchronize-panes` (window
   option; inapplicable across our per-member sessions — see design Research Findings). (CTL-09)

**Independent Test**: team with 2 running + 1 exited member → broadcast "echo TEAM_PING" → both
running shells execute it (transcripts show it), reply lists 2 ok entries, exited member untouched.

## Edge Cases

- **Respawn racing the exit-watcher**: the `.exit` file may land AFTER the respawn started (hook
  debounce) — the resurrection flow must tolerate a late exit event for the OLD life (guard by
  respawn timestamp: exit events older than the respawn are dropped).
- **Respawn after daemon restart**: the pane target must come from the persisted `nativeId`
  (`$id`), never the name (D3); a member that died while the daemon was down (exit code recovered
  from the `.exit` file at boot) is respawnable like any exited member.
- **Respawn when the tmux server died** (reboot/logout): the pane no longer exists —
  `respawn-pane` fails → reply `ok:false`; the session stays exited (honest failure, no fake
  resurrection). Team stays whatever reconcile decided.
- **Member killed via "Kill session"** (`kill-session`): the pane is DESTROYED, not dead-but-kept
  — there is nothing to respawn → `ok:false`. Only process death under `remain-on-exit` leaves a
  respawnable pane. The UI may still show the affordance (it can't distinguish) — the honest
  `ok:false` toast is the answer.
- **Dead-pane ordering law** (tmux ≥3.3/3.4 reject `pipe-pane`/`paste-buffer` on dead panes):
  every control flow that touches a dead pane goes respawn → re-arm pipe → paste, in that order,
  daemon-side. `pipe-pane -I` is banned outright — arming it would close the transcript pipe
  (one pipe per pane).
- **Double respawn** (two clients racing): second `respawn-pane -k` on a now-running pane must not
  kill the fresh process — the daemon serializes respawns per session and rejects when status is
  already `running` (AC4) — the `-k` flag is only reached for genuinely dead panes.
- **Interrupt an exited member**: driver send fails silently / no-op — never a crash (matches
  `session.input` posture on dead sessions).
- **sendText to a member mid-boot**: allowed (user-timed; they can see the screen via thumb/drawer)
  — no OBS-06 settle gate on manual sends.
- **Text containing bracketed-paste terminator** (`ESC[201~`) inside the payload: pathological but
  possible via copy-paste — strip/neutralize the terminator sequence before buffering (documented
  sanitization, same spirit as the OSC-BEL exclusion in etapa 2).
- **Very large broadcast/sendText** (> buffer sanity bound): clamp at `SENDTEXT_MAX_BYTES` with a
  typed error — a "message" is not a file-transfer channel.
- **pty backend**: `session.sendText` degrades to the pty write path (works — pty CAN receive
  input); `interrupt` writes the same bytes via pty; `respawn` is absent (no pane) — protocol
  reply `ok:false`/typed error and UI affordances hidden (drawer/roster are tmux-gated already).
- **Broadcast while a member is being respawned**: fan-out targets RUNNING members at snapshot
  time; a member flipping mid-fan-out gets `ok:false` in its entry — acceptable, reported.

## Requirement Traceability

| ID | Story | What | Status |
|---|---|---|---|
| CTL-01 | Message one | Protocol `session.sendText` request/reply + daemon routing | Done |
| CTL-02 | Message one | Unified delivery primitive: literal small path + bracketed-paste buffer path; front delivery upgraded to it | Done |
| CTL-03 | Message one | Drawer chat input (running members, tmux only) | Done |
| CTL-04 | Interrupt | `AgentAdapter.interruptSequence` seam + driver byte delivery + `session.interrupt` message | Done |
| CTL-05 | Interrupt | Roster/drawer interrupt affordance (running only) | Done |
| CTL-06 | Respawn | Driver `respawn(backendSessionId)` — `respawn-pane -k` no-command + transcript re-arm | Done |
| CTL-07 | Respawn | SessionManager resurrection: exited→running, exit-file removal, activity reset, guards + typed errors | Done |
| CTL-08 | Respawn | Protocol `session.respawn` + roster/drawer affordance on exited members of active teams | Done |
| CTL-09 | Broadcast | Protocol `team.broadcast` + one-buffer fan-out with per-member outcomes | Done |
| CTL-10 | Broadcast | Roster team bar UI + outcome summary | Done |

**Coverage:** 10 total, 10 mapped to stories, 0 unmapped.

## Success Criteria

- [x] The three P1 stories validated headlessly on real tmux 3.6a (shell members): sendText
      (literal + bracketed-paste multiline), interrupt (Ctrl-C stops a running command), respawn
      (running-guard + exited→running + transcript continuity) — 9/9 e2e checks. The real-`claude`
      role-instruction-survives-respawn check + visual browser UAT remain for in-app validation.
- [x] Front delivery now routes through the same `sendText` primitive (sanitize + multiline-safe
      bracketed paste); a multiline payload arrives as one submit, TEAM-04 single-line unbroken.
- [x] Respawn lifecycle: kill → respawn → exited→running + transcript continuous (e2e-verified).
      Daemon-restart survivability is wired (reconcile keeps the dead-while-down pane; after a
      respawn the member is running → persisted → reattached) — an across-restart run is for in-app UAT.
- [x] `pnpm -r typecheck` green; agent-host (28) + desktop (15) vitest green (new
      `sanitizeTextPayload` unit tests); smoke green on tmux; pty sessions unchanged beyond the
      documented sendText/interrupt write paths.
- [x] Proposal Roadmap row 3 → Shipped in this commit; findings folded into proposal §Scripting
      rules + design §Research (incl. the e2e-discovered exit-reaping-vs-respawn fix). Broadcast
      (CTL-09/10) validated by composition — a fan-out over the e2e-verified `sendText`.
