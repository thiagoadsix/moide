# Design: TmuxBackend Hardening

**Spec**: `spec.md` · **Research**: `research.md` (all decisions below cite its sections)

Everything here is a delta on the existing, working driver (`backends/tmux.ts`) — no
architectural change to `SessionBackendDriver` beyond two signature extensions.

## Private server (TMX-01)

```
every tmux invocation:  tmux -L <SOCKET> -f <CONF> <command...>
SOCKET = APP_DIR_NAME          # "moide" prod, "moide-dev" dev → dev/prod servers never collide
CONF   = <configDir>/tmux.conf # rewritten idempotently at daemon boot (like daemon.json)
```

Config content: research §3.2 (`status off`, `prefix None` + `prefix2 None`,
`escape-time 10`, `history-limit 50000`, `set-titles on` + `set-titles-string
"#{pane_title}"`, `allow-passthrough on`). **`remain-on-exit on` + the `pane-died` hook
ship only with the exit-code plumbing** (coupling: with `remain-on-exit` but without the
hook, the attach client never exits and sessions stay "running" forever).

`-f` is consumed only by the call that spawns the server; passing it on every call is
harmless and removes ordering sensitivity.

## Exit codes (TMX-03)

Reuse the usage-watcher pattern (fs-based, no polling):

```
tmux.conf:  set-hook -g pane-died 'run-shell "echo #{pane_dead_status} > <EXIT_DIR>/#{session_name}.exit"'
            set -g remain-on-exit on
                     │ (fires when the program dies; pane/session stay alive)
daemon ExitWatcher (fs.watch EXIT_DIR, same shape as watchers/usage-watcher.ts)
            reads <name>.exit → SessionManager.applyBackendExit(name, code)
                     → mark exited(code), broadcast, tmux kill-session, unlink file
```

- `EXIT_DIR = <configDir>/exit-status/`, baked into the conf at boot (absolute path).
- Record-once: `applyBackendExit` is a no-op if the session is already `exited`.
- Boot reconcile order: process leftover `*.exit` files **before** reattaching, so a
  command that died while the daemon was down reconciles as exited-with-code instead of
  reattaching to a dead pane.
- The attach client's own `onExit` stays as a fallback signal (e.g. session killed
  externally) but no longer sources the exit *code*.

Rejected: polling `display-message -p '#{pane_dead_status}'` (busy-loop); a passive
`tmux -C` event client (works, but a whole protocol for one event — research §3.6).

## Driver signature deltas (TMX-04, TMX-05)

```ts
// backends/types.ts
reattach?(backendSessionId: string, cols: number, rows: number): BackendSession | null;
interface SpawnOptions { ...; env: Record<string, string>; sessionEnv: Record<string, string>; }
```

- `sessionEnv` = the allow-list delta (adapter launch env + `MOIDE_SESSION_ID` +
  `MOIDE_STATUS_DIR`), computed where it already exists today: `SessionManager.create`.
  tmux passes **only** `sessionEnv` via `-e` (the base env comes from the private server's
  global env, frozen from the daemon at first spawn — research §3.2/§3.8). pty driver:
  `env = { ...env, ...sessionEnv }`, behavior unchanged.
- `reattach` gets real cols/rows from the persisted session entry (fallback 80x24 stays).
- `attach-session` gains `-E` (skip `update-environment` — deterministic env across
  reattaches); `capture-pane` gains `-J` (join wrapped lines).

## Protocol delta (TMX-06)

```ts
// entities.ts — SessionInfo
attachCommand: z.string().optional(),   // e.g. `tmux -L moide attach -t moide-<uuid>`
```

Adapter/backend-generic by the same rule as `usage`: any backend that supports external
attach fills it; pty leaves it `undefined`; UI shows the affordance only when present.
Daemon composes it in `SessionManager` from driver id + socket + `backendSessionId`
(driver exposes `externalAttachCommand(backendSessionId)` so the manager stays
tmux-agnostic). UI: copy button on the session row (Sidebar), i18n pt-BR/en.

## Settings delta (TMX-07)

```ts
// entities.ts — AppSettings
backendPreference: z.enum(['auto', 'pty']).default('auto'),
```

Boot-order change in `index.ts`: today the driver is chosen (line ~43) *before*
`SettingsManager` exists. New order: construct `SettingsManager` first → read
`backendPreference` → `'pty'` skips `detectTmux()` entirely. Changing it later only
affects the next daemon start (UI copy states this; sessions never migrate backends).

## Version gate (TMX-02)

`detectTmux()` probe adds `-e MOIDE_PROBE=1` to its real `new-session` — tmux < 3.2
fails the probe and falls back to pty. (Probe already creates/destroys a real session;
this just makes it exercise the one 3.2-only flag we depend on.)

## Testing reality (no TESTING.md)

- No unit framework in `agent-host`; gates are `pnpm -r typecheck` (quick) and the
  daemon smoke test over WS (full; requires running daemon).
- tmux behavior is machine-dependent → each task carries explicit manual `Verify`
  commands (real brew tmux + hostile `~/.tmux.conf`). Desktop UI tasks can additionally
  use the browser e2e route (`MOIDE_PORT=X pnpm dev:ui` + Playwright) if wanted.
