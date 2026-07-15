# TmuxBackend (fase 2) — research & hardening plan

> Status: the driver is **already implemented and wired** (commit `b68b811`), contrary to
> README/CLAUDE.md which still call it a "stub that throws". This doc records (1) what
> exists, (2) what web research says about doing tmux embedding right, (3) the real
> remaining gaps and how to close them.

## 1. What this feature is

Sessions on the `pty` backend die with the daemon. The tmux driver moves the real
process into tmux's own server (independent of the daemon), giving:

- `survivesDaemonRestart: true` — daemon crash/restart reattaches instead of losing work;
- `externalAttach: true` — a plain terminal can attach the same session (`tmux attach`).

Unix-only (macOS/Linux/WSL-native). Windows always falls back to `pty`.

## 2. What is already implemented (repo state)

`packages/agent-host/src/backends/tmux.ts` + wiring:

| Piece | Where | Behavior |
|---|---|---|
| Driver selection | `index.ts:43` | `detectTmux()` at boot: spawns+kills a real probe session; picks `tmuxDriver` else `ptyDriver` |
| spawn | `tmux.ts` | `tmux new-session -d -s moide-<uuid> -c cwd -x -y -e K=V ... cmd args`, then attach-client inside node-pty |
| attach client | `tmux.ts` | `tmux attach-session -t <name>` in `@lydell/node-pty` — rest of daemon sees plain bytes, same as pty driver |
| kill | `tmux.ts` | `tmux kill-session` |
| daemon shutdown | `SessionManager.disposeAll()` | deliberately does NOT kill tmux sessions — clients die, sessions live |
| persistence | `SessionManager.persist()` | running sessions with `backendSessionId` written to disk |
| restore | `SessionManager.reconcile()` (called in `index.ts` before the WS server starts) | `has-session` → reattach → `capture-pane -p -e -S -2000` seeds the replay buffer |
| env hygiene | `cleanEnv()` | strips inherited `TMUX`/`TMUX_PANE` everywhere |

Note (this machine): `which tmux` resolves to a shim (`~/.orca/claude-agent-teams-bin/tmux`)
that fails the probe, so the dev daemon runs `backend=pty`. A real `brew install tmux`
activates the driver today.

## 3. Research findings (sources at the end)

### 3.1 Version floor: **tmux ≥ 3.2**

- `new-session -e` (env vars) exists only since **3.2**; `-x/-y` since 1.5; `attach -f ignore-size` since 3.2.
- Shipping versions (2026): Homebrew 3.7b, Ubuntu 22.04 = 3.2a, 24.04 = 3.4, Debian 12 = 3.3a, 13 = 3.5a → floor costs nothing.
- macOS ships **no** system tmux — brew is a hard prerequisite (doctor-screen item, fase 3).
- ⚠ Current `detectTmux()` probe does not exercise `-e`: tmux 3.0/3.1 passes detect but every real spawn fails.

### 3.2 Dedicated socket + owned config (the big one)

Run a **private tmux server**: `tmux -L moide -f <daemon-owned.conf> ...`.

- `-L moide` → own socket under `$TMUX_TMPDIR/tmux-<UID>/moide` (dir chmod 700 by tmux); zero interference with the user's personal tmux server/sessions.
- `-f` is read **once at server start** — pass it on every call (only the first, server-spawning call consumes it). `-f /dev/null` skips `/etc/tmux.conf` + `~/.tmux.conf`; better: point at a config we write ourselves (below).
- Server env is frozen from the daemon's env at first spawn and inherited by all future sessions — keep spawn env clean, rely on `-e` per session.
- `exit-empty on` (default) — private server auto-exits when the last session closes. Good.
- Prior art: iTerm2 best-practices wiki and mitsuhiko's agent tmux skill both use private socket + clean config.

Config to ship (written to the daemon config dir, referenced via `-f`):

```tmux
set -g status off                     # no tmux status bar inside our panes
set -g prefix None                    # Ctrl+B reaches the agent (Claude Code binds it!)
set -g prefix2 None
set -s escape-time 10                 # default is 500ms before tmux 3.5
set -g history-limit 50000            # default 2000; ~250KB/1000 lines @80col
set -g set-titles on                  # REQUIRED: re-emit pane title to client (default off)
set -g set-titles-string "#{pane_title}"
set -g allow-passthrough on           # OSC passthrough (default off since 3.3)
set -g remain-on-exit on              # exit-code capture, see 3.4
```

- **Prefix conflict is real**: Claude Code binds `Ctrl+B` (background tasks); its docs tell tmux users to press it twice. `prefix None` removes tmux command mode entirely.
- **Title flow breaks without `set-titles on`**: OSC 0/2 from the app sets the *pane title* inside tmux, but tmux only re-emits a title escape to the attached client if `set-titles on` (default **off**) — i.e. with today's code (user config or defaults) the moIDE title-watcher goes silent under tmux. `set-titles-string "#{pane_title}"` forwards the app's own title verbatim.
- usage-watcher (statusline → file) is filesystem-based, tmux-agnostic — unaffected.

### 3.3 Multiple clients & sizing

- `window-size latest` is the default since tmux 3.1 — most-recently-active client wins; the old "smallest client wins" shrink can't happen with our owned config.
- External attach modes: collaborative = plain `attach`; observer = `attach -f read-only,ignore-size` (never fights the IDE for geometry); steal = `attach -d`.
- Current `reattach()` hardcodes 80x24 then relies on the next resize — fine, but pass real cols/rows through when available.

### 3.4 Exit codes

Today `onExit` reports the **attach client's** exit code, not the command's (tmux does not propagate it). Correct pattern:

- `remain-on-exit on` — the pane survives program exit;
- hook `pane-died` fires exactly then → `run-shell` notifies the daemon (or daemon polls `#{pane_dead_status}` via `display-message -p`);
- daemon records the real exit code, then `kill-session`.
- `pane_dead_status` / `pane_dead_signal` format vars; hooks exist since 2.2, pane options since 3.2.

### 3.5 Scrollback / replay

- Keep the daemon's byte-accurate ring buffer as the **primary** replay source (it already is); `capture-pane` reconstructs from the cell grid (re-synthesized SGR, no cursor/OSC history) and is only for rebuilding after a daemon crash — exactly how the current `reconcile()` uses it. shpool does the same.
- Improvements: add `-J` (join wrapped lines, keep trailing spaces) to the capture; raise `history-limit` in the owned config (default 2000 lines ≈ ~10s of agent output).
- A fresh attach triggers a full client redraw, so the live TUI screen recovers for free — capture matters only for history above the fold.

### 3.6 Control mode (`tmux -CC`): **skip it**

iTerm2's integration path — text protocol, `%output` notifications, per-pane streams, flow control. Verdict: large protocol/state-machine cost, no maintained Node client exists, and it breaks moIDE's "1 session = 1 PTY = 1 xterm.js" contract. Attach-in-node-pty (current approach) is right. Optionally, later: one passive `tmux -C` client as an *event feed* (pane-died, renames) — composes without touching the data path.

### 3.7 Crash / logout / reboot semantics

- Daemon crash → only attach clients die; sessions live. ✅ (the point of the feature)
- **Linux logout**: systemd-logind `KillUserProcesses=yes` kills tmux with the session — known failure in a directly comparable product (agent-deck #958). Mitigation to document: `loginctl enable-linger` or spawn server via `systemd-run --user --scope` (what shpool does).
- macOS: survives app/daemon exit; logout/reboot kills everything. Document as "survives daemon crash, not logout/reboot".
- Nothing survives reboot (tmux keeps no state) — recreating sessions from moIDE's own persisted metadata is a separate, later feature (zellij-style resurrection; gate auto-run behind a confirm, like zellij's "press ENTER").

### 3.8 Env & secrets

- `-e` values are readable by any same-UID process via `tmux show-environment` — same trust boundary as `daemon.json`; fine, but pass an **allow-list** (mirror `AgentAdapter.authEnvVars`), never the whole parent env.
- Attach with `-E` (skip `update-environment`) for deterministic agent env across reattaches.
- Size limits irrelevant for keys (Linux 128KiB/arg, macOS 1MiB total).

### 3.9 Prior art map

| Tool | Approach | Lesson |
|---|---|---|
| iTerm2 | full `-CC` mirror | complexity ceiling; don't |
| VS Code | own pty-host, "revive" = relaunch + restored scrollback | our daemon already beats it locally; tmux adds true process survival |
| shpool (Meta) | Rust, private sessions, vt100 re-render on reattach, systemd linger | closest cousin; validates ring-buffer-primary design |
| zellij | 1s layout serialization, resurrection re-runs commands gated by ENTER | model for the (later) reboot-resurrection feature |
| agent-deck | tmux-backed agent manager | logind kill bug = our §3.7 warning |

## 4. Gap list → implementation plan

Ordered; each is small and independently shippable.

1. **Private socket + owned config** — write `tmux.conf` (content §3.2) to the daemon config dir; every tmux invocation gains `-L moide -f <conf>` (constant socket name; config flag harmless after server start). Fixes: user-config interference, status bar, Ctrl+B conflict, history-limit 2000, **title-watcher silence** (`set-titles on`), OSC passthrough.
2. **Version gate in `detectTmux()`** — probe must exercise `new-session ... -e X=y` (or parse `tmux -V` ≥ 3.2) so tmux 3.0/3.1 falls back to pty instead of failing every spawn.
3. **Real exit codes** — `remain-on-exit on` (already in config) + `pane-died` hook → daemon callback with `#{pane_dead_status}` → record → `kill-session`. Replaces the attach-client exit code currently reported.
4. **Reattach size** — thread actual cols/rows into `reattach()` (drop the 80x24 hardcode); add `-E` to `attach-session`; add `-J` to `capture-pane`.
5. **Env allow-list** — spawn passes only adapter-declared vars (`authEnvVars`) + the moIDE session vars via `-e`, not the full env.
6. **External-attach UX** — surface `tmux -L moide attach -t moide-<id>` in the UI (copy button on the session row); offer observer variant (`-f read-only,ignore-size`). This is the user-visible half of `caps.externalAttach`.
7. **Settings** — `AppSettings` backend preference (`auto | pty | tmux-off`) so a tmux user can opt out; today detect() decides unilaterally.
8. **Docs** — fix README "Roadmap fase 2" + CLAUDE.md ("stub — throws" → implemented; add §3.7 logout caveats + brew prerequisite); doctor screen (fase 3) checks `tmux ≥ 3.2`.
9. **Later / separate feature** — reboot resurrection from persisted metadata (zellij model).

## 5. Sources

- tmux CHANGES: https://raw.githubusercontent.com/tmux/tmux/master/CHANGES · man: https://man.openbsd.org/tmux
- Control mode wiki: https://github.com/tmux/tmux/wiki/Control-Mode · Advanced use: https://github.com/tmux/tmux/wiki/Advanced-Use
- iTerm2 tmux integration: https://iterm2.com/documentation-tmux-integration.html · best practices: https://gitlab.com/gnachman/iterm2/-/wikis/tmux-Integration-Best-Practices
- VS Code terminal persistence: https://code.visualstudio.com/docs/terminal/advanced
- shpool: https://github.com/shell-pool/shpool · zellij resurrection: https://zellij.dev/documentation/session-resurrection.html
- logind KillUserProcesses: https://www.freedesktop.org/software/systemd/man/latest/logind.conf.html · agent-deck failure: https://github.com/asheshgoplani/agent-deck/issues/958
- Claude Code: Ctrl+B/tmux note: https://code.claude.com/docs/en/interactive-mode · statusline/OSC: https://code.claude.com/docs/en/statusline
- Packages: https://formulae.brew.sh/formula/tmux · https://packages.ubuntu.com/noble/tmux · https://packages.debian.org/trixie/tmux
- mitsuhiko agent tmux skill: https://claude-plugins.dev/skills/@mitsuhiko/agent-commands/tmux
