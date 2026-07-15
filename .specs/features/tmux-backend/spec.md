# Feature: TmuxBackend Hardening (fase 2 completion)

**Research**: `.specs/features/tmux-backend/research.md` (repo state, web findings, sources)
**Status**: Draft — awaiting approval

## Problem Statement

The tmux driver is already implemented and wired (commit `b68b811`), but it runs on the
**user's own tmux server with the user's own config**. That makes sessions visibly broken
under tmux: status bar appears inside panes, `Ctrl+B` is stolen from Claude Code, session
titles stop updating (title-watcher goes silent), scrollback is capped at 2000 lines, and
exited sessions report the attach-client's exit code instead of the real one. The feature
"works" only on a machine with no tmux customization — i.e., not real users.

## Goals

- [ ] A tmux-backed session is **indistinguishable** from a pty session in the UI (chrome, keys, titles).
- [ ] Session lifecycle is accurate: real exit codes, no sessions stuck "running".
- [ ] `caps.externalAttach` becomes user-visible (copyable attach command).
- [ ] User can opt out of tmux without uninstalling it.

## Out of Scope

| Feature | Reason |
|---|---|
| Reboot resurrection (re-create sessions from metadata) | Separate feature; zellij-style, needs its own spec (research §3.7) |
| Control mode (`tmux -CC`) integration | Rejected with rationale (research §3.6) |
| Windows / `wsl.exe` bridging | Distinct feature; daemon inside WSL already works |
| Read-only observer attach variant in UI | v1 ships one collaborative command; observer documented in research §3.3 |
| systemd linger auto-setup on Linux | Docs-only caveat for now (research §3.7) |

## User Stories

### P1: Invisible embedding ⭐ MVP

**User Story**: As a user with tmux installed (possibly with my own `~/.tmux.conf`), I want
moIDE sessions to look and behave exactly like before, so that persistence is a free upgrade
— not a visual/behavioral regression.

**Acceptance Criteria**:
1. WHEN a session spawns on the tmux backend THEN it SHALL run on a private tmux server
   (dedicated socket, daemon-owned config) — never the user's server. (TMX-01)
2. WHEN the user has any `~/.tmux.conf` THEN it SHALL have zero effect on moIDE sessions. (TMX-01)
3. WHEN a session renders THEN no tmux status bar SHALL appear. (TMX-01)
4. WHEN the user presses `Ctrl+B` in Claude Code THEN it SHALL reach the agent on first press. (TMX-01)
5. WHEN the agent emits an OSC 0/2 title THEN the sidebar title SHALL update, same as pty. (TMX-01)
6. WHEN installed tmux is < 3.2 THEN detect SHALL fall back to `pty` (never spawn-and-fail). (TMX-02)
7. WHEN a session env is passed THEN only the session-specific allow-list SHALL go through `-e`. (TMX-05)

**Independent Test**: with a deliberately hostile `~/.tmux.conf` (status on, prefix C-b,
history-limit 100), create a Claude Code session → no bar, Ctrl+B works, title updates,
`tmux -L <socket> ls` shows the session on the private server.

### P1: Accurate lifecycle ⭐ MVP

**User Story**: As a user, I want an exited session to show its real exit code, so that a
failed agent run is distinguishable from a clean exit.

**Acceptance Criteria**:
1. WHEN the command inside a tmux session exits with code N THEN `SessionInfo.exitCode` SHALL be N. (TMX-03)
2. WHEN the command exits THEN the session SHALL transition to `exited` (never stuck `running` under `remain-on-exit`). (TMX-03)
3. WHEN the command exits while the daemon is down THEN the next daemon boot SHALL reconcile it as `exited` with its code. (TMX-03)
4. WHEN the daemon restarts THEN reattach SHALL use the last known cols/rows (not 80x24) and replay history. (TMX-04)

**Independent Test**: run `sh -c "exit 42"` as a shell session → UI shows exited (42).
Kill daemon, exit the command, restart daemon → session shows exited with code.

### P2: External attach

**User Story**: As a tmux-literate user, I want to grab a session from a real terminal, so
that I can keep working outside the app (SSH, other terminal, app closed).

**Acceptance Criteria**:
1. WHEN a session is tmux-backed THEN `SessionInfo` SHALL carry its external attach command. (TMX-06)
2. WHEN the user clicks "copy attach command" on a session row THEN the exact working
   command SHALL land on the clipboard (private socket included). (TMX-06)
3. WHEN a session is pty-backed THEN no attach affordance SHALL appear. (TMX-06)

**Independent Test**: copy command, paste in Terminal.app → attached to the same live session.

### P2: Backend choice

**User Story**: As a user who has tmux but doesn't want moIDE using it, I want a setting to
force the pty backend, so that auto-detect isn't unilateral.

**Acceptance Criteria**:
1. WHEN `backendPreference = 'pty'` THEN the daemon SHALL skip tmux detection entirely. (TMX-07)
2. WHEN the preference changes THEN the UI SHALL state a daemon restart is required (existing sessions keep their backend). (TMX-07)
3. WHEN settings predate the field THEN `settings.json` SHALL still parse (`.default('auto')`). (TMX-07)

### P3: Truthful docs

**Acceptance Criteria**:
1. README/CLAUDE.md SHALL describe the driver as implemented (not "stub — throws"),
   including: brew prerequisite on macOS, tmux ≥ 3.2 floor, "survives daemon crash,
   not logout/reboot", Linux logind caveat. (TMX-08)

## Edge Cases

- WHEN the tmux binary is a shim/wrapper that fails a real `new-session -e` probe THEN detect SHALL fall back to pty (already the case on this dev machine).
- WHEN dev (`moide-dev`) and prod (`moide`) daemons run simultaneously THEN each SHALL use its own socket name (derived from `APP_DIR_NAME`) — no shared server.
- WHEN the private server dies between boots (reboot/logout) THEN `reconcile()` SHALL drop persisted sessions cleanly (existing `has-session` path).
- WHEN a leftover `.exit` status file exists at boot THEN it SHALL be consumed exactly once (no double-exit events).
- WHEN `kill-session` races the pane-died hook THEN the daemon SHALL tolerate both orders (record-once semantics).

## Requirement Traceability

| ID | Story | Phase | Status |
|---|---|---|---|
| TMX-01 | P1 Invisible embedding | Tasks | Implemented |
| TMX-02 | P1 Invisible embedding | Tasks | Implemented |
| TMX-03 | P1 Accurate lifecycle | Tasks | Implemented |
| TMX-04 | P1 Accurate lifecycle | Tasks | Implemented |
| TMX-05 | P1 Invisible embedding | Tasks | Implemented |
| TMX-06 | P2 External attach | Tasks | Implemented |
| TMX-07 | P2 Backend choice | Tasks | Implemented |
| TMX-08 | P3 Docs | Tasks | Implemented |

**Coverage:** 8 total, 8 mapped to tasks, 0 unmapped.

## Success Criteria

- [ ] Hostile-config test (P1 story) passes on macOS with brew tmux.
- [ ] `sh -c "exit 42"` shows exit code 42; daemon-restart variant too.
- [ ] Copied attach command works verbatim in an external terminal.
- [ ] `pnpm -r typecheck` green; daemon smoke test green on both backends.
