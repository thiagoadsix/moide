# Control (etapa 3) — Design

**Spec**: `.specs/features/tmux-orchestration/03-control/spec.md`
**Status**: Shipped 2026-07-16

---

## Research Findings (tmux wiki + tmux(1) man + source, verified 2026-07-16)

Facts that shaped this design. MAN32 = tmux 3.2a man (our version floor); SRC = verified in tmux
source (master + 3.2a tag) because the docs are silent; CH = CHANGES file. Quotes are exact.

1. **`respawn-pane` with no command re-runs the ORIGINAL command** — "If shell-command is not
   given, the command used when the pane was created or last respawned is executed" (MAN32). So a
   member resurrects with its full adapter argv — `--append-system-prompt` + `renderedInstruction`
   included — with zero daemon-side command reconstruction. TEAM-08 AC2's "reuse verbatim" is
   satisfied by tmux itself.
2. **Respawn env = session env re-merged** — respawn rebuilds the child environment from the
   session + global environments (SRC spawn.c; MAN: "the session and global environments are
   merged … the initial environment passed to the new process"). Our `new-session -e` vars are
   session env ⇒ re-applied. `update-environment` only runs at new/attach, irrelevant here.
3. **`-k` semantics** — "The pane must be already inactive, unless -k is given, in which case any
   existing command is killed" (MAN32). Respawn without `-k` on a live pane is an error
   ("pane … still active", SRC). We pass `-k` but ALSO guard on our own `status === 'exited'` —
   `-k` must never be what kills a healthy process (double-respawn race).
4. **Scrollback survives respawn; visible screen is wiped** — SRC: respawn calls `screen_reinit()`
   which clears only visible rows, `hsize` (history) preserved. VERIFIED (e2e 2026-07-16): the
   transcript file kept both pre-death and post-respawn output across a respawn ("what was done"
   stays reachable).
5. **The transcript pipe SURVIVES death AND respawn** — SRC: `pipe_fd` closes only on pane destroy
   or an explicit `pipe-pane` call; the respawn path never touches it. BUT: "Do not allow
   pipe-pane on dead panes" (CH 3.3) and "paste-buffer into dead panes is an error" (CH 3.4) ⇒
   **ordering law: respawn FIRST, then (belt-and-braces) stop-then-start re-arm, then any paste.**
   Never touch pipe-pane or paste-buffer while the pane is dead.
6. **`pane_dead_status` is EMPTY for signal deaths** (SRC: set only when `WIFEXITED`) and is
   cleared by respawn; `pane_dead_signal` doesn't exist at our 3.2 floor. Exit files may therefore
   carry an empty status (already tolerated — `exitCode: null`).
7. **No `after-respawn-pane` hook exists** (SRC: `cmd-respawn-pane.c` has `.flags = 0`; after-hooks
   fire only for `CMD_AFTERHOOK` commands). Fine: the daemon initiates respawn, so it does its own
   bookkeeping; `pane-died` re-fires normally on the NEXT death of the respawned command.
8. **`send-keys` key names + hex** — "Each argument key is the name of the key (such as 'C-a') …
   if the string is not recognised as a key, it is sent as a series of characters"; special names
   include `Enter`, `Escape`; "-H expects each key to be a hexadecimal number for an ASCII
   character" (MAN32). Raw bytes ⇒ `send-keys -H 03` / `-H 1b`. Whole client commands ride a
   ~16 KB imsg frame (SRC compat/imsg.h `MAX_IMSGSIZE 16384`) — our 500-char buffer-path switch is
   safely under it.
9. **`paste-buffer -p` is CONDITIONAL — and therefore always safe** — "paste bracket control codes
   are inserted around the buffer **if the application has requested bracketed paste mode**"
   (MAN32). TUIs that requested it (Claude Code) receive ONE atomic paste block (multiline text
   doesn't submit per line); plain shells get plain text. Always pass `-p`.
10. **Named buffers: paste does not consume; not subject to buffer-limit** — "Explicitly named
    buffers are not subject to buffer-limit and may be deleted with the delete-buffer command"
    (MAN32). One `load-buffer -b <name> -` (stdin) can be pasted N times, then deleted. NEVER pass
    `-w` on set/load (would copy agent payloads to the user's system clipboard via OSC 52).
11. **`synchronize-panes` is a window option** — "Duplicate input to all other panes in the same
    window" (MAN32). Our members are separate sessions ⇒ tmux offers NO cross-session input
    duplication; broadcast is a daemon-side fan-out, full stop. (Proposal capability map corrected.)
12. **`pipe-pane -I` is DISQUALIFIED for injection** — "A pane may only be connected to one command
    at a time, any existing pipe is closed before shell-command is executed" (MAN32). Arming a
    `-I` injector would silently kill the transcript pipe. Injection stays send-keys/paste-buffer.
13. **No tmux command signals a pane's process** — no `signal` command exists; `send-keys C-c`
    writes 0x03 to the pty and the app's tty mode decides (SIGINT via line discipline, or a raw
    byte the TUI handles — Claude Code's case). Escalation ladder: interrupt bytes → respawn
    (`-k`) → kill-session.
14. **tmux ≥3.7 passes pastes through `vis(3)`** (control chars sanitized unless `-S`, CH 3.7) —
    payloads containing ESC behave differently across versions. We sanitize control bytes out of
    message payloads ourselves (pure lib), making behavior version-independent.
15. **The daemon must not `kill-session` a respawnable member on exit** (e2e-discovered 2026-07-16,
    NOT from docs) — etapa-2's `applyBackendExit` reaped the pane via `kill-session` the instant a
    program exited, so `respawn-pane` found nothing to revive (`respawn.result ok:false`). The
    `remain-on-exit` dead pane IS the respawn substrate; killing it defeats respawn. Resolution: on
    natural program-exit, DETACH the attach client (kill our pty, keep the session) — the dead pane
    lingers, respawnable; reaping moves to `remove()` (`kill-session`) + a boot orphan-session
    sweep, and `reconcile` keeps the dead-while-down pane (across-restart respawn). User-kill is
    unaffected (it flows through the attach client's own exit, not the pane-died hook). This
    reconciles etapa-2's exit lifecycle with etapa-3 respawn.

## Architecture Overview

Control is a thin layer: three driver primitives (text, bytes, respawn), a resurrection state
machine in SessionManager, one TeamManager fan-out, four protocol messages, and UI affordances on
surfaces etapas 1–2 already built (drawer, roster). No new watcher, no new state source.

```mermaid
graph TD
    UI1[drawer chat box] -->|session.sendText| S[server.ts]
    UI2[roster/drawer interrupt] -->|session.interrupt| S
    UI3[roster/drawer respawn] -->|session.respawn| S
    UI4[roster team bar] -->|team.broadcast| S
    S --> SM[SessionManager]
    S -->|running members fan-out| TM[TeamManager] --> SM
    SM -->|sendText: literal or load-buffer + paste -p + Enter| D[tmux driver]
    SM -->|interrupt: adapter interruptSequence bytes| D
    SM -->|respawn: guards -> rm .exit -> respawn-pane -k -> re-arm pipe| D
    D --> P[(member pane)]
    P -->|pipe-pane transcript continues| OBS[etapa-2 observability]
```

## Code Reuse Analysis

| Component | Location | How to Use |
|---|---|---|
| `sendKeys` (literal + Enter, load-buffer > 500) | `backends/tmux.ts` | UPGRADE in place: single choke point gains sanitize + bracketed paste + named-buffer lifecycle; fronts (etapa 1) and sendText (new) both ride it |
| `armTranscript` stop-then-start | `backends/tmux.ts` | Called again right after respawn (ordering law, Research 5) |
| `nativeId` persistence + `backendNativeId()` | `session-manager.ts` | Respawn/interrupt/sendText target `$id` (D3) — works after daemon restarts |
| Exit files + `applyBackendExit`/`finalizeExit` | `session-manager.ts`, `watchers/exit-watcher.ts`, `lib/config.ts` | Respawn removes the session's `.exit` file pre-flip; next death re-enters the normal flow |
| Activity engine + BEL scanner reset | `session-manager.ts` (etapa 2) | Resurrection clears activity/`lastOutputAt`/scanner — first new output re-derives state |
| `renderedInstruction` persisted on member | `team-manager.ts` (etapa 1) | Not read by respawn at all — tmux re-runs the original argv (Research 1); field stays the audit record |
| requestId request/reply routing + typed errors | `server.ts` | `session.sendText`/`session.respawn`/`team.broadcast` follow it; `session.interrupt` mirrors fire-and-forget `session.input` |
| Drawer (`ActivityDrawer.tsx`), roster cards, CopyAttach button idiom | `components/teams/` | Chat box, interrupt/respawn buttons, broadcast bar mount on these surfaces |
| `term-scan.ts` + vitest infra | `agent-host/src/lib` | Sibling pure function `sanitizeTextPayload` + unit tests |

## Components

### 1. Driver — text delivery upgrade (`sendKeys`)

- **Location**: `backends/tmux.ts` (+ contract doc in `backends/types.ts`)
- Single-line AND < `SENDTEXT_BUFFER_THRESHOLD` (500, existing) → current path:
  `send-keys -t <target> -l <text>` + `send-keys -t <target> Enter`.
- Multiline OR ≥ threshold → buffer path: `load-buffer -b <unique name> -` (payload via stdin) →
  `paste-buffer -p -t <target> -b <name>` → `send-keys -t <target> Enter` → `delete-buffer -b
  <name>`. Unique name = `moide-send-<counter>` (concurrent sends never share a buffer; delete is
  best-effort). `-p` always (Research 9); never `-w` (Research 10).
- Both paths deliver text ALREADY sanitized by the caller (SessionManager) — the driver stays dumb.
- pty: no method (unchanged); pty text delivery goes through the session's normal `write`.

### 2. Driver — `sendBytes` + `respawn`

- **Location**: `backends/types.ts` (optional contract methods), `backends/tmux.ts`
- `sendBytes?(target: string, bytes: Uint8Array | string): Promise<void>` — hex-encodes each byte →
  `send-keys -t <target> -H 1b …` (Research 8). Detached-safe input for control sequences.
- `respawn?(target: string): Promise<void>` — `respawn-pane -k -t <target>` with NO command
  (Research 1/3), then `armTranscript` stop-then-start on the same target (ordering law,
  Research 5). Throws on tmux error (pane gone ⇒ caller replies `ok:false`).
- pty: neither method (pty write covers bytes; no pane to respawn).

### 3. Adapter seam — `interruptSequence`

- **Location**: `packages/adapters/src/types.ts`, `claude-code.ts`
- `AgentAdapter.interruptSequence?: string` — raw bytes, provider-blind (proposal doctrine: the
  core sees bytes, not providers). `claude-code.ts` sets `'\x1b'` (ESC stops the current turn;
  0x03 would risk killing the TUI). Absent ⇒ daemon default `'\x03'` (shell semantics).

### 4. SessionManager — `sendText` / `interrupt` / `respawn`

- **Location**: `managers/session-manager.ts` (+ tiny wiring in `index.ts`)
- `sendText(sessionId, text): Promise<boolean>` — sanitize (`sanitizeTextPayload`), clamp at
  `SENDTEXT_MAX_BYTES` (throw typed error above it); tmux → `driver.sendKeys(nativeId, text)`;
  pty → existing session `write(text + '\r')`. Returns delivered ok (false on missing
  nativeId/driver failure — absence semantics).
- `interrupt(sessionId): void` — resolve the adapter's `interruptSequence` via a
  `getInterruptSequence(adapterId)` callback injected from `index.ts` (same pattern as the other
  constructor getters); tmux → `driver.sendBytes(nativeId, seq)`; pty → session `write(seq)`.
  Fire-and-forget, `session.input` posture. Never touches activity state (spec CTL-04 AC4).
- `respawn(sessionId): Promise<boolean>` — guards: session exists, `status === 'exited'`
  (`session_running` otherwise), driver has `respawn` (`respawn_unavailable` on pty). Then:
  remove the `.exit` file (pre-flip, so a daemon crash mid-flow can't resurrect a ghost at boot),
  `await driver.respawn(nativeId)`; on success flip `exited → running` (clear `exitCode`, reset
  activity fields + BEL scanner, keep transcript offsets — the file continues), persist +
  broadcast `session.updated`; on driver failure restore nothing (stays exited, reply `ok:false`).
  Serialized per session (an in-flight respawn set) — double-click can't double-`-k`.

### 5. TeamManager — `broadcast`

- **Location**: `managers/team-manager.ts`
- `broadcast(teamId, text): Promise<{ memberName: string; ok: boolean }[]>` — snapshot RUNNING
  members, sequential `sessionManager.sendText` per member (loop, not a shared buffer: N ≤ 5 and
  per-send unique buffers keep the driver primitive single-purpose), collect outcomes, never
  abort on one failure. Ended team ⇒ typed `team_ended`; zero running ⇒ empty array (absence).
- Server route: `session.respawn` for a member of an `ended` team is rejected via a small
  `TeamManager.memberTeamStatus(sessionId)` lookup (`team_ended`) — `ended` stays terminal.

### 6. Pure lib — `sanitizeTextPayload`

- **Location**: `lib/term-scan.ts` (sibling of the etapa-2 functions) + unit tests
- Strips C0 control bytes except `\n` and `\t` (kills a literal ESC → no `ESC[201~` bracket-escape
  injection, no tmux ≥3.7 vis(3) divergence — Research 14), normalizes `\r\n`→`\n`, drops lone
  `\r`. Messages are text, not escape streams; interrupt bytes deliberately do NOT pass through
  this (they go via `sendBytes`).

### 7. Protocol delta

```ts
// client.ts
{ type: 'session.sendText',  requestId: string, sessionId: string, text: string }
{ type: 'session.interrupt', sessionId: string }                       // fire-and-forget, like session.input
{ type: 'session.respawn',   requestId: string, sessionId: string }
{ type: 'team.broadcast',    requestId: string, teamId: string, text: string }

// server.ts
{ type: 'session.sendText.result', requestId, sessionId, ok: boolean }
{ type: 'session.respawn.result',  requestId, sessionId, ok: boolean }
{ type: 'team.broadcast.result',   requestId, teamId, delivered: { memberName: string, ok: boolean }[] }
```

- `ok:false` = benign absence (pty, dead pane, tmux gone); typed `error` frames = caller mistakes
  (unknown session, `session_running`, `team_ended`, `payload_too_large`) — same split etapa 2 used.

### 8. UI

- **Drawer chat box** (`ActivityDrawer.tsx`): textarea + send (Cmd/Ctrl+Enter) for RUNNING members;
  disabled while in flight; result `ok:false` → inline error line (translations); transcript
  refresh (etapa-2 transition refetch) shows the delivered text — no separate echo bubble.
- **Interrupt button**: drawer header + roster card action row, running members only, icon-only
  with tooltip (`teams.control.interrupt`).
- **Respawn button**: roster card + drawer for `exited` members of ACTIVE teams; in-flight spinner;
  success flows in via `session.updated` (dot returns); `ok:false` → toast/inline error.
- **Broadcast bar**: roster header input (same submit ergonomics), result summary line
  ("3/3 entregues" / partial list of failures), running-member count as placeholder hint.
- All copy via `translations.ts` (pt-BR + en); affordances hidden entirely on pty-backend teams
  (existing `backend === 'tmux'` gates).

## Error Handling Strategy

| Error Scenario | Handling | User Impact |
|---|---|---|
| sendText to dead/gone pane | driver throws → `ok:false` reply | Inline "não entregue" in drawer |
| respawn on running session | typed `session_running` | Button never shown; race answered honestly |
| respawn but pane gone (tmux server died / member was killed via kill-session) | driver failure → `ok:false`, stays exited | Toast "não foi possível respawnar"; card unchanged |
| respawn on ended team | typed `team_ended` | Affordance hidden; protocol guarded anyway |
| broadcast with member dying mid-fan-out | that entry `ok:false`, loop continues | Summary shows partial delivery |
| payload > SENDTEXT_MAX_BYTES | typed `payload_too_large` | Inline error, nothing sent |
| interrupt on exited session | driver failure swallowed (input posture) | Nothing — button hidden anyway |
| buffer delete fails after paste | best-effort, ignored (named buffers exempt from buffer-limit) | None |

## Tech Decisions (non-obvious only)

| Decision | Choice | Rationale |
|---|---|---|
| Respawn command | `respawn-pane` NO-command + `-k` | tmux re-runs the original argv with session env re-merged (Research 1/2) — zero command persistence/reconstruction; `-k` guarded by our own `exited` check (Research 3) |
| Respawn vs re-create | same pane, never new-session | Scrollback + transcript + `$id` + tags survive; a new session would orphan all etapa-1/2 state |
| Members killed via kill-session | NOT respawnable (`ok:false`) | The pane is gone — only process-death under `remain-on-exit` leaves one; honest failure beats fake resurrection |
| Exit reaping vs respawn | detach the client on exit, keep the dead pane; reap on `remove()` + boot orphan-sweep | `kill-session` on exit would destroy the respawn substrate (Research 15, e2e-discovered) |
| Transcript on respawn | re-arm stop-then-start AFTER respawn, though the pipe survives | Pipe survival is SRC-verified but undocumented (Research 5); re-arm is idempotent belt-and-braces — and MUST NOT run while the pane is dead (CH 3.3) |
| Text injection primitive | send-keys/paste-buffer only; `pipe-pane -I` banned | `-I` closes the existing pipe = kills the transcript (Research 12) |
| Bracketed paste | always `-p` | Conditional on the app's request (Research 9) — atomic paste for TUIs, no-op for shells; fixes multiline fronts retroactively |
| Buffer lifecycle | unique named buffer per send + delete | Named buffers dodge buffer-limit and paste doesn't consume (Research 10); unique names make concurrent sends race-free |
| Broadcast mechanics | loop of per-member sendText | N ≤ 5; keeps ONE delivery primitive; `synchronize-panes` structurally inapplicable (Research 11) |
| Interrupt seam | raw bytes on `AgentAdapter`, default 0x03 | Provider-blind core (proposal doctrine); tmux `-H` hex ↔ pty write both speak bytes; Claude Code needs 0x1b not 0x03 |
| Interrupt reply | none (fire-and-forget) | Mirrors `session.input`; there's no meaningful "delivered" signal for a byte |
| Sanitization | strip C0 (except \n\t) + ESC in a pure lib | Blocks bracket-terminator injection AND tmux ≥3.7 vis(3) divergence (Research 14); unit-testable like term-scan |
| No auto-refront on respawn | drawer chat is the re-task path | Restores the AGENT (system prompt via argv), not the conversation; auto-refront would surprise (spec Out of Scope) |

## Constants (home: `lib/config.ts`, joining the etapa-2 table)

| Const | Value | Meaning |
|---|---|---|
| `SENDTEXT_BUFFER_THRESHOLD` | 500 (existing, renamed from sendKeys internal) | above this or any multiline → buffer path |
| `SENDTEXT_MAX_BYTES` | 32 * 1024 | clamp for sendText/broadcast payloads (typed error above) |
