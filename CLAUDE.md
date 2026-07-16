# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

**moIDE** (`app.config.json` `displayName`; npm scope `@moide/*`) is a multi-OS desktop IDE/cockpit for terminal-based coding agents (Claude Code first, extensible to Codex, Gemini CLI, Aider, etc.). Tauri 2 + React frontend, talking over a local WebSocket to a Node/TS daemon (`agent-host`) that owns the PTY sessions.

Code comments in this repo are written in English. User-facing strings inside the app (UI copy, CLI log messages) are pt-BR — match whichever convention the file you're editing already uses. Written responses to the user should stay in English per top-level instructions.

## Commands

Run from the repo root (pnpm workspace):

```bash
pnpm install                                     # install all workspace deps
pnpm tauri dev                                    # full app: daemon + vite + Tauri window
pnpm dev                                          # alias for `pnpm --filter @moide/desktop dev` (= tauri dev)
pnpm daemon                                       # daemon only, headless (tsx watch)
pnpm typecheck                                    # tsc --noEmit across all packages (pnpm -r typecheck)
pnpm build                                        # tauri build (per-OS bundle)
pnpm --filter @moide/agent-host smoke     # headless smoke test of the daemon over WS (see below)
```

There is no lint config. Automated checks: `pnpm typecheck`, vitest unit tests (`pnpm --filter @moide/desktop test` for the tours logic, `pnpm --filter @moide/agent-host test` for the terminal escape-sequence scanner `lib/term-scan.ts` — pure daemon libs get unit tests, everything else relies on typecheck/smoke/manual), and the daemon smoke test. The smoke test (`packages/agent-host/scripts/smoke.mjs`) requires the daemon to already be running (`pnpm daemon` or `pnpm tauri dev` in another terminal); it connects over the real WebSocket, opens a `shell` session, writes an echo command, and asserts the output round-trips through the PTY.

To work on just the daemon, run `pnpm daemon` in one terminal and the smoke test in another. To work on just the UI without Tauri, `apps/desktop` has `pnpm dev:ui` (runs the daemon + Vite concurrently, browser only — no Tauri window, so `daemon_info` won't resolve via `invoke`; `isTauriEnv()` gates that path).

## Architecture

```
apps/desktop  (Tauri 2 shell)
  src-tauri/         Rust — minimal: window chrome + one command, `daemon_info`
                      (reads daemon.json from the OS config dir, returns it raw as JSON)
  src/                React + xterm.js UI
    lib/daemon.ts     DaemonClient: discovers daemon.json via `invoke('daemon_info')`,
                       opens ws://127.0.0.1:<port>?token=..., reconnects on drop (800ms loop)
    App.tsx            session list state machine, driven entirely by ServerMessage events
    components/Terminal.tsx   xterm.js instance per session; attach/detach/replay wiring
    components/Sidebar.tsx    adapter picker, session list, cwd input

packages/agent-host  (Node/TS daemon, "agent-host")
  src/index.ts        entrypoint: detects adapters, starts WS server, writes daemon.json,
                       handles SIGINT/SIGTERM cleanup
  src/server.ts        WebSocket server (127.0.0.1 only, port 0 = OS-assigned, token-gated),
                       routes ClientMessage -> SessionManager calls -> ServerMessage replies
  src/managers/        domain state owners; each broadcasts changes to its subscribers
    session-manager.ts   owns all sessions: create/attach/detach/input/resize/kill/remove,
                       per-session ~200KB scrollback ring buffer for replay-on-attach
    project-manager.ts / workspace-manager.ts / settings-manager.ts   persisted state
  src/watchers/        fs watchers: title-watcher (OSC terminal title) + usage-watcher
                       (Claude statusLine context-usage capture -> SessionInfo.usage) +
                       exit-watcher (tmux pane-died exit code -> SessionInfo.exitCode)
  src/lib/             infra: config.ts (OS config dir + daemon.json read/write — must mirror
                       the Rust side's `dirs::config_dir()` exactly; also writes the private
                       tmux.conf) + git.ts (worktree ops)
  src/backends/         SessionBackendDriver abstraction — sessions never talk to node-pty
                       or tmux directly
    types.ts            SessionBackendDriver / BackendSession contracts
    pty.ts              current driver: @lydell/node-pty (portable, prebuilt binaries,
                       ConPTY on Windows). Sessions die with the daemon.
    tmux.ts             Unix driver (macOS/Linux/WSL-native): sessions survive daemon
                       crash/restart + support external terminal attach. Runs a PRIVATE
                       tmux server (own socket `-L <APP_DIR_NAME>` + own `-f` config), so
                       the user's `~/.tmux.conf` never interferes. Needs tmux >= 3.2
                       (`new-session -e`); auto-detected at boot (`detectTmux` probe), pty
                       is the fallback + only option on Windows. Opt out via
                       `AppSettings.backendPreference = 'pty'`. Survives daemon crash, NOT
                       logout/reboot (Linux: systemd-logind `KillUserProcesses`).

packages/adapters   (agent extensibility point)
  src/types.ts        AgentAdapter contract: id, label, authEnvVars, detect(), launch()
  src/claude-code.ts   resolves the `claude` binary cross-platform (which/where + known
                       install paths, since GUI apps can inherit a shorter PATH than a
                       terminal shell)
  src/shell.ts          fallback adapter, always available, launches the user's login shell
  src/index.ts          builtinAdapters registry — this is where a new agent gets registered

packages/protocol   (the contract between UI and daemon)
  src/index.ts             barrel — the single `@moide/protocol` entry point;
                           re-exports the modules below (consumers never deep-import)
  src/constants.ts         PROTOCOL_VERSION, DAEMON_INFO_FILE, APP_* re-exports
  src/entities.ts          domain zod schemas (SessionInfo, WorkspaceInfo, ProjectInfo,
                           AdapterInfo, AppSettings, DaemonInfo…) + slugBranch
  src/messages/            the two discriminated unions: client.ts (ClientMessage),
                           server.ts (ServerMessage)
  src/parse.ts             parseClientMessage / parseServerMessage / safeJsonParse
  src/app-config.generated.ts   generated from app.config.json — do not hand-edit, see below
```

### Key architectural points

- **Daemon is decoupled from the window.** Closing the UI does not kill sessions — they live as long as the daemon process lives. In dev, the daemon starts alongside `tauri dev`; in production it's meant to become a sidecar/service (not yet implemented — see Roadmap in README).
- **Discovery handshake:** UI calls Rust command `daemon_info` → reads `daemon.json` (port + token + pid) from the OS config dir → opens the WebSocket directly from JS (Rust is not in the data path after that point).
- **App name is centralized in `app.config.json`** (root): `dirName` (OS config dir + WS token file location), `displayName` (window title, Sidebar brand, tauri `productName`), `bundleIdentifier` (tauri `identifier`). `scripts/generate-app-config.mjs` derives `packages/protocol/src/app-config.generated.ts` (TS, imported by both the daemon and the UI) and patches `tauri.conf.json`; it runs automatically via `pre*` hooks on the root `package.json` scripts. Rust can't import TS, so `apps/desktop/src-tauri/build.rs` independently regenerates the same constants from the same JSON at compile time (`OUT_DIR/app_config.rs`, `include!`-ed into `lib.rs`) — that's the one genuine duplication, and it's generated, never hand-edited. See "Renaming the app" below.
- **Everything is typed with zod in `packages/protocol`.** Both the UI and the daemon parse every frame through `parseClientMessage`/`parseServerMessage`; malformed frames are dropped or answered with a typed `error` message rather than throwing.
- **Backend driver abstraction (`SessionBackendDriver`)** is the seam for the tmux phase-2 work — `SessionManager` and the WS protocol are already backend-agnostic; only `packages/agent-host/src/backends/*` needs a new implementation.
- **Adding a new terminal agent** = adding one file to `packages/adapters/src/` implementing `AgentAdapter` (`detect()` to check availability/version, `launch()` to return `{ command, args, env? }`) and registering it in `builtinAdapters` (`packages/adapters/src/index.ts`). PTY spawning, output streaming, replay buffering, and the UI are all generic — no other file should need to change.
- **Auth is BYOK by design** (Anthropic policy: third-party products can't present as "Claude"/"Claude Code" or offer claude.ai subscription login). `AgentAdapter.authEnvVars` documents which env vars an adapter recognizes; a future OS-keychain-backed key store (phase 3, not yet built) would inject them at `launch()` time. Never persist keys in plaintext.
- **Security posture:** the daemon binds to `127.0.0.1` only, never the network; every WS connection must present the token from `daemon.json` (chmod 600, best-effort — no-op on Windows) as a query param or it's closed with code 4001.

### Design context

Strategic design context for the desktop UI lives in `apps/desktop/PRODUCT.md` (register: product; platform: web-tech desktop). Read it before UI work. The four principles: (1) the agents are the show — chrome recedes; (2) durability must be legible — session liveness always visible; (3) native to each desk — adapt to each desktop OS's conventions; (4) earned familiarity — standard affordances, consistent component vocabulary. Visual tokens/system: `apps/desktop/DESIGN.md`.

### Renaming the app

Two independent mechanisms, matched to what's safe to automate:

- **Display name / config dir / bundle identifier** — edit `app.config.json` (root) and run the app as usual (`pnpm tauri dev`, `pnpm build`, ...); the `pre*` script hooks regenerate everything downstream. Force it with `pnpm sync-app-config`. Nothing else to touch — `main.tsx` sets `document.title`, `Sidebar.tsx` renders `APP_DISPLAY_NAME`, `App.tsx`'s localStorage key derives from `APP_DIR_NAME`, all imported from `@moide/protocol`.
- **npm scope (`@moide/*`) and Rust crate name (`moide` / `moide_lib`)** — these are literals baked into import specifiers and `Cargo.toml`; regenerating them on every build would silently rewrite source files, so this is a deliberate, one-shot codemod instead: `node scripts/rename-scope.mjs <new-name>` then `pnpm install`. Review the diff before committing.

`apps/desktop/src-tauri/icons/` are binary assets — still manual, out of scope for both scripts above.
