# Observability (etapa 2) — Design

**Spec**: `.specs/features/tmux-orchestration/02-observability/spec.md`
**Status**: Draft — awaiting approval

---

## Research Findings (tmux wiki, verified 2026-07-16)

Facts that shaped this design — each verified against the wiki pages (Advanced-Use, Control-Mode),
with page quotes in the research transcript; "[man]" marks facts we rely on from the manual, to be
re-verified in T17's live checks:

1. **`pipe-pane -o` is a TOGGLE** — "starting if it is not already started, otherwise stopping
   it". A pipe armed before a daemon restart is still alive after it (pane-side state), so a
   naive `-o` re-arm would turn transcripts OFF. → arm/re-arm is always **stop-then-start**
   (bare `pipe-pane`, then `pipe-pane 'cat >> file'`).
2. **Control mode `%output` only covers the client's attached session** — "Any output in any pane
   in any window in the attached session is sent to the control client". Our members are separate
   SESSIONS (etapa-1 thesis), so one `-CC` event bus cannot stream a whole team; it would need one
   control client per member. That kills the main appeal vs pipe-pane files; control mode stays a
   spike note only.
3. **Alert machinery confirmed dead for us** — activity/silence flags are set "only if the window
   is not the current window"; our single-window detached sessions are always current. File growth
   is the mechanism, full stop.
4. **`capture-pane`** — `-p` stdout, `-J` joins wrapped lines + preserves trailing spaces, `-e`
   would include color escapes (future), `-S-/-E-` reach full history (backfill primitive, bounded
   by our `history-limit 50000`).
5. **Detached geometry** — a never-attached session stays at its spawn size; previews are honest
   about that. (`resize-window -x -y` / a sized control client could enlarge later — out of scope.)
6. **BEL detection has no tmux shortcut** — no `%bell` notification is documented; `monitor-bell`
   suffers the same current-window flag limit. But the transcript carries the raw bytes, so the
   daemon can detect BEL itself — provided it excludes OSC-terminator BELs (`ESC ] ... BEL` title
   updates, which Claude Code emits constantly).
7. **pipe-pane runs the command via the default shell with `$TMUX_PANE` set [man]** — we don't
   depend on either; the command is a self-contained quoted `cat >> "<abs path>"`.
8. **[Empirical, e2e 2026-07-16] macOS `fs.watch(dir)` (kqueue) receives NO events for appends to
   a file held open by another process** — and pipe-pane's `cat >>` holds its fd for the session's
   entire life, so a directory watch is deaf to all pane output (Linux inotify would mask this).
   A per-file `fs.watch(file)` fires ~instantly on the same appends. Hence the shipped watcher is
   a hybrid: dir watch for membership (file created/deleted), per-file watch for growth. Two more
   fixes from the same e2e: adopt pre-existing files at offset = size (never replay history — a
   restart would re-fire historical BELs as spurious `attention`), and anchor the per-file
   debounce to the FIRST unflushed event (a reset-per-event debounce is starved forever by
   sustained streaming output).

## Architecture Overview

One new fs-based watcher (the pattern `usage-watcher`/`exit-watcher` already prove), one new
driver responsibility (arm transcripts), one small pure lib (scan/strip), activity state folded
into `SessionManager` + `SessionInfo`, two request/reply messages, three UI surfaces.

```mermaid
graph TD
    A[agent output in pane] -->|"pipe-pane 'cat >> t/<name>.log'"| B[(transcripts dir)]
    B -->|fs.watch + debounce| C[transcript-watcher]
    C -->|"appended bytes"| D[scan lib: BEL-not-OSC]
    C -->|lastOutputAt| E[SessionManager activity engine]
    D -->|attention| E
    E -->|"session.updated (transitions only)"| F[UI: dots sidebar/roster + Times badge]
    G[UI drawer / thumb] -->|session.transcript / session.preview| H[server.ts]
    H -->|"tail + strip"| B
    H -->|"capture-pane -p -J"| I[tmux driver]
    C -->|first-settle| J[TeamManager front gate]
    J -->|driver.sendKeys| A
```

## Code Reuse Analysis

| Component | Location | How to Use |
|---|---|---|
| usage-watcher shape (fs.watch + per-key debounce + disposer) | `packages/agent-host/src/watchers/usage-watcher.ts` | Clone structure for transcript-watcher |
| exit-file orphan sweep | `session-manager.ts` `sweepOrphanExitFiles` | Mirror for transcript files |
| config-dir helpers (`ensureTmuxExitStatusDir` pattern) | `packages/agent-host/src/lib/config.ts` | Add `ensureTranscriptsDir()` + `transcriptFilePath(name)` |
| Driver seam (optional methods, `serverFlags()`, `run()`) | `packages/agent-host/src/backends/{types,tmux}.ts` | Add `armTranscript`/`capturePreview`; pty omits |
| `SessionInfo.usage` precedent (optional generic bag, `session.updated` broadcast, change-only skip) | `entities.ts` + `SessionManager.applyUsage` | Same pattern for `activity`/`lastOutputAt` |
| requestId request/reply routing | `server.ts` workspace/team routing | `session.transcript` / `session.preview` |
| TeamManager front delivery (T10, etapa 1) | `managers/team-manager.ts` | Wrap existing sendKeys call in the readiness gate |
| Badge/dot idiom + translations structure | `Sidebar.tsx`, `TeamRoster.tsx`, `i18n/translations.ts` | Extend states; keys for drawer/thumb copy |
| Vitest setup | `apps/desktop/vitest.config.ts` | Mirror minimal config into `packages/agent-host` |

## Components

### 1. Transcript arming (tmux driver)

- **Purpose**: every tmux session gets an append-only transcript from birth; survives daemon
  restarts without gaps.
- **Location**: `packages/agent-host/src/backends/tmux.ts` (+ `types.ts` contract, `lib/config.ts` paths)
- **Interfaces**:
  - `SessionBackendDriver.transcriptPath?(backendSessionId: string): string` — where this
    session's transcript lives (undefined ⇒ backend has no transcripts; pty omits the method).
  - Internal to tmux driver: arm at `spawn()` (right after `new-session`) and re-arm at
    `reattach()` — both via stop-then-start (`pipe-pane` with no args, then
    `pipe-pane 'cat >> "<path>"'`), target = captured `$id` (spawn) / session name (reattach).
- **Dependencies**: `ensureTranscriptsDir()`; existing `serverFlags()`/exec helpers.
- **Reuses**: exit-status dir/path helper pattern in `config.ts`.
- Failure posture: arming failure logs and continues — a session without transcript is a session
  without activity UI, never a broken session.

### 2. transcript-watcher

- **Purpose**: one fs.watch on the transcripts dir → per-session `(lastOutputAt, appendedBytes)`
  events; also the readiness signal source.
- **Location**: `packages/agent-host/src/watchers/transcript-watcher.ts` (new)
- **Interfaces**:
  - `startTranscriptWatcher(onActivity: (backendSessionName: string, appended: Buffer, at: number) => void): () => void`
  - **Hybrid watch (as shipped — §Research 8)**: dir `fs.watch` handles membership only (new
    `.log` → register at offset 0 + per-file watcher; gone → untrack); a per-file
    `fs.watch(file)` drives the flush — the dir watch alone never fires for pipe-pane appends on
    macOS. Initial scan adopts existing files at offset = current size (no history replay).
  - Tracks per-file read offset; on flush reads only the delta at offset; offset resets to 0 when
    the file shrank (rotation).
  - Enforces `TRANSCRIPT_MAX_BYTES` (16 MB): when exceeded, `ftruncate` to 0 (O_APPEND writer keeps
    working at new EOF; same inode, so the per-file watcher survives).
  - Debounce ~300 ms per file anchored to the first unflushed event (coalesces bursts without
    being starved by sustained streaming).
- **Dependencies**: transcripts dir from config.
- **Reuses**: usage-watcher's per-key timers + disposer discipline (its single-dir-watch shape was
  NOT reusable here — see §Research 8).

### 3. scan lib (pure)

- **Purpose**: the only non-trivial logic — strip ANSI/control for display; detect BEL-not-OSC for
  attention. Pure functions ⇒ unit-tested.
- **Location**: `packages/agent-host/src/lib/term-scan.ts` (new)
- **Interfaces**:
  - `stripTerminalSequences(text: string): string` — removes CSI (`ESC [ ... final`), OSC
    (`ESC ] ... BEL | ESC \`), other ESC-sequences, and non-newline C0 controls; keeps `\n`,
    normalizes `\r\n`→`\n`, drops lone `\r`-overwrites naively (tail view, not a terminal emulator).
  - `createBelScanner(): (chunk: Buffer) => boolean` — stateful closure; true when the chunk
    contains a BEL outside an OSC sequence; OSC-open state persists across chunks (spec edge case).
- **Dependencies**: none (pure).
- Test targets (vitest): OSC-BEL title strings never fire; naked BEL fires; OSC split across two
  chunks never fires; CSI stripping leaves plain text intact.

### 4. Activity engine (SessionManager)

- **Purpose**: turn watcher events into `working | idle | attention` on `SessionInfo`, broadcasting
  transitions only.
- **Location**: `packages/agent-host/src/managers/session-manager.ts`
- **Interfaces**:
  - `applyTranscriptActivity(backendSessionName: string, appended: Buffer, at: number): void` —
    resolves the session by backendSessionId (same lookup style as `applyBackendExit`), updates
    `lastOutputAt`, runs the BEL scanner (per-session instance), sets state `working` (or
    `attention` if BEL and no newer output).
  - Idle demotion: one coarse interval (2 s sweep) flips `working → idle` when
    `now - lastOutputAt >= IDLE_AFTER_MS` (4 s). A sweep, not N timers: cheap at any session count.
  - `input()` (existing) clears `attention` (user answered).
  - Broadcast rule: only when the STATE string changes (lastOutputAt piggybacks on those frames —
    the UI shows relative time from the last transition, good enough for etapa 2).
  - Boot: after reconcile, seed `lastOutputAt` from transcript file mtime (session worked while
    daemon was down).
- **Reuses**: `applyUsage`'s "skip broadcast when unchanged" discipline; `session.updated` message.

### 5. Readiness gate (TeamManager)

- **Purpose**: OBS-06 — front only after the TUI's boot burst settles.
- **Location**: `packages/agent-host/src/managers/team-manager.ts`
- **Interfaces**:
  - Consumes a small helper exposed by the activity engine:
    `awaitFirstSettle(sessionId, { settleMs: 700, timeoutMs: 20_000 }): Promise<'settled' | 'timeout'>`
    — resolves when a session that has produced ≥1 activity event stays quiet for `settleMs`;
    event-driven (hook into applyTranscriptActivity), no polling loop.
  - TeamManager awaits it before the existing `sendKeys(nativeId, front)`; `'timeout'` sends anyway
    + `console.error` (etapa-1 fallback preserved).
- **Reuses**: etapa-1 sendKeys path unchanged.

### 6. Protocol delta

- **Location**: `packages/protocol/src/entities.ts`, `messages/client.ts`, `messages/server.ts`
- **Data models**:

```ts
// entities.ts — SessionInfoSchema additions (all optional, adapter/backend-generic)
activity: z.enum(['working', 'idle', 'attention']).optional(),
lastOutputAt: z.number().optional(),
```

```ts
// client.ts
{ type: 'session.transcript', requestId: string, sessionId: string, maxBytes?: number }
{ type: 'session.preview',    requestId: string, sessionId: string }

// server.ts
{ type: 'session.transcript.result', requestId, sessionId, text: string, truncated: boolean }
{ type: 'session.preview.result',    requestId, sessionId, text: string }
```

- Absence semantics: fields/replies empty on pty or when transcripts unavailable — the reply
  carries `text: ''` rather than a typed error (absence is normal, not exceptional).

### 7. Server routing

- **Location**: `packages/agent-host/src/server.ts`
- `session.transcript`: resolve session → driver `transcriptPath` → read tail (`maxBytes`
  clamp ≤ 256 KB, default 64 KB) → `stripTerminalSequences` → reply.
- `session.preview`: tmux driver `capturePreview(backendSessionId)` → `capture-pane -p -J` → reply
  raw text (already plain; strip anyway for C0 hygiene).
- Both follow the existing requestId/typed-error routing shape.

### 8. UI

- **StatusDot** (small shared piece in `Sidebar.tsx`/`TeamRoster.tsx` or a tiny component file):
  running+working = pulsing, running+idle = dim, attention = accent, exited = existing rendering.
  Times badge: attention accent when any active member `attention` (red failed still wins — etapa-1
  precedence preserved).
- **Roster thumbnail**: mono `<pre>` block on the card fed by `session.preview`, refreshed every
  3 s only while the roster is mounted/visible; skeleton while first load; absent on pty.
- **Activity drawer**: opens from a dedicated card affordance (icon button — card click remains
  "open terminal", TEAM-07). Content: state + relative last-activity + stripped tail
  (`session.transcript`), refetch on `session.updated` transition frames for that session while open.
- All copy via `translations.ts` (pt-BR + en), matching etapa-1 key structure (`teams.*`,
  `sessions.*`).

## Error Handling Strategy

| Error Scenario | Handling | User Impact |
|---|---|---|
| pipe-pane arm/re-arm fails | log + continue; session runs without transcript | No dot/drawer for that session; terminal unaffected |
| transcript read fails (rotation race, deleted file) | return what exists / empty; never throw | Drawer shows shorter tail once |
| capture-pane fails (session died mid-request) | reply `text: ''` | Thumb shows placeholder |
| BEL scanner misfire risk | OSC-stateful scanner + unit tests; clear-on-output keeps false positives transient | Worst case: brief spurious attention dot |
| fs.watch unavailable/broken | watcher logs once and stays inert (usage-watcher posture) | Activity features absent; core unaffected |
| readiness timeout | send front anyway + log (etapa-1 behavior) | Same as etapa 1, now rare |

## Tech Decisions (non-obvious only)

| Decision | Choice | Rationale |
|---|---|---|
| Signal source | pipe-pane files + fs.watch, NOT control mode | `%output` is per-attached-session → N members = N control clients (wiki); files reuse the proven watcher pattern; transcript is needed anyway, so activity rides the same bytes |
| Re-arm semantics | stop-then-start; `-o` banned repo-wide | `-o` is a toggle (wiki quote) — re-arm after restart would disable piping |
| Activity granularity | session-level on `SessionInfo`, not team-level | A member IS a session (etapa-1 thesis); standalone sessions benefit for free; teams derive member state via `sessionId` |
| Broadcast discipline | transitions only; `lastOutputAt` piggybacks | Streaming agents write continuously — per-event broadcasts would be a storm; UI needs edges, not bytes |
| Idle detection | 2 s sweep over sessions, `IDLE_AFTER_MS = 4000` | One timer total (not N); thresholds hardcoded consts this etapa (Settings = etapa 6) |
| Attention | BEL-not-OSC byte scan, best-effort, P2 | Only signal that needs no TUI text parsing (regex on ANSI output explicitly rejected in proposal); OSC statefulness is the one subtle part → unit-tested pure lib |
| Thumbnails | request/reply + client interval, plain text | Daemon push would need visibility tracking; 3 s pull while visible is trivially cheap (`capture-pane` is fast); `-e` colors deferred (needs ANSI→HTML) |
| Rotation | truncate-to-0 at 16 MB | O_APPEND writer survives truncate; tail-preserving rotation needs copy+rename which breaks the live `cat` fd (inode swap) — not worth it for a recency view |
| Transcript on session end | keep until session record removed | "What was done" must outlive the process (ended-team drawer still works); sweep covers leaks |
| Unit tests | add vitest to agent-host (mirror desktop config) for `lib/term-scan.ts` (+ settle/reducer if extracted pure) | First genuinely test-worthy pure logic in the daemon (stateful escape parsing); desktop already established vitest as the repo runner |
| Readiness heuristic | first-output-then-settle 700 ms, 20 s timeout | No reliable "TUI ready" primitive exists (wiki confirmed); title-change gating is adapter-specific; settle is generic and fails safe to etapa-1 behavior |

## Constants (single home: `lib/config.ts` or the owning module)

| Const | Value | Meaning |
|---|---|---|
| `IDLE_AFTER_MS` | 4000 | quiet time before working→idle |
| `ACTIVITY_SWEEP_MS` | 2000 | idle-demotion sweep interval |
| `READY_SETTLE_MS` | 700 | boot-burst settle window (OBS-06) |
| `READY_TIMEOUT_MS` | 20000 | readiness fallback deadline |
| `TRANSCRIPT_MAX_BYTES` | 16 MB | truncate threshold |
| `TRANSCRIPT_TAIL_DEFAULT` / `_MAX` | 64 KB / 256 KB | `session.transcript` clamp |
| `PREVIEW_REFRESH_MS` (UI) | 3000 | roster thumb pull cadence |
| `WATCH_DEBOUNCE_MS` | 300 | per-file coalescing |
