import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_DIR_NAME, DAEMON_INFO_FILE, type DaemonInfo } from '@moide/protocol';

/**
 * Diretório de configuração por SO. PRECISA espelhar `dirs::config_dir()`
 * usado no lado Rust (apps/desktop/src-tauri/src/lib.rs):
 *   - Linux  : $XDG_CONFIG_HOME ou ~/.config
 *   - macOS  : ~/Library/Application Support
 *   - Windows: %APPDATA% (Roaming)
 */
/** The instance's directory/name token, by precedence: `MOIDE_DIR_NAME` when a
 * git-worktree dev instance isolated itself (scripts/dev-instance.sh) — an
 * explicit name always wins; else `<app>-dev` when `MOIDE_DEV` is set (the
 * dev/daemon npm scripts set the FLAG, not the name, precisely so they never
 * clobber an instance's explicit name — that clobbering once broke
 * dev-instance.sh); else the base app name (production). Sole source of the
 * config-dir leaf *and* the tmux socket name, so both always agree per
 * instance. Read live (not cached) so it mirrors `configDir()`'s own
 * resolution. Must match the Rust side (`daemon_info` in lib.rs) and
 * vite.config.ts's `daemonInfoPath`. */
function instanceDirName(): string {
  return (
    process.env.MOIDE_DIR_NAME?.trim() ||
    (process.env.MOIDE_DEV?.trim() ? `${APP_DIR_NAME}-dev` : APP_DIR_NAME)
  );
}

export function configDir(): string {
  const home = os.homedir();
  const dirName = instanceDirName();
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), dirName);
  }
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', dirName);
  }
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'), dirName);
}

export function daemonInfoPath(): string {
  return path.join(configDir(), DAEMON_INFO_FILE);
}

/** chmod 0600 keeps the WS token user-readable only; best-effort because
 * Windows lacks POSIX chmod (the user-profile ACL already covers it there). */
export function writeDaemonInfo(info: DaemonInfo): string {
  const dir = configDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = daemonInfoPath();
  fs.writeFileSync(file, JSON.stringify(info, null, 2));
  try {
    fs.chmodSync(file, 0o600);
  } catch {}
  return file;
}

export function removeDaemonInfo(): void {
  try {
    fs.unlinkSync(daemonInfoPath());
  } catch {}
}

const WORKSPACES_FILE = 'workspaces.json';
const PROJECTS_FILE = 'projects.json';
const SESSIONS_FILE = 'sessions.json';
const SETTINGS_FILE = 'settings.json';

export function workspacesFilePath(): string {
  return path.join(configDir(), WORKSPACES_FILE);
}

export function projectsFilePath(): string {
  return path.join(configDir(), PROJECTS_FILE);
}

export function sessionsFilePath(): string {
  return path.join(configDir(), SESSIONS_FILE);
}

export function settingsFilePath(): string {
  return path.join(configDir(), SETTINGS_FILE);
}

/** Directory where each session's live usage snapshot is written by the agent
 * (via the env vars the daemon injects) and watched by the daemon — one
 * `<sessionId>.json` per session. Ensures the dir exists (the agent's write,
 * e.g. Claude's `tee`, would fail if the parent were missing) and returns it. */
const SESSION_USAGE_DIR = 'session-usage';
export function ensureSessionUsageDir(): string {
  const dir = path.join(configDir(), SESSION_USAGE_DIR);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function sessionUsageFilePath(sessionId: string): string {
  return path.join(configDir(), SESSION_USAGE_DIR, `${sessionId}.json`);
}

/** Best-effort JSON read: a missing file, unreadable file, or malformed
 * JSON all just fall back to `fallback` — the caller shouldn't have to tell
 * "never written yet" apart from "corrupted somehow". */
export function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export function writeJsonFile(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
}

/** Name of the *private* tmux socket the daemon runs its own server on
 * (`tmux -L <name> ...`). Per-instance (dev = `moide-dev`, prod = `moide`) so
 * two daemons never share a server, and distinct from anything the user's
 * personal tmux uses — the private server lives under
 * `$TMUX_TMPDIR/tmux-<uid>/<name>` and never touches `~/.tmux.conf` or the
 * default socket. */
export const TMUX_SOCKET_NAME = instanceDirName();

const TMUX_CONFIG_FILE = 'tmux.conf';
const TMUX_EXIT_STATUS_DIR = 'exit-status';

/** Path to the daemon-owned tmux config, passed via `-f` on every invocation
 * (only the server-spawning call actually consumes it; harmless afterwards). */
export function tmuxConfigPath(): string {
  return path.join(configDir(), TMUX_CONFIG_FILE);
}

/** Directory where the `pane-died` hook drops one `<session_name>.exit` file
 * holding the dead pane's real exit code — watched by the exit-watcher, same
 * fs-based, poll-free shape as the usage dir. Ensures it exists (the hook's
 * `run-shell` redirect would fail if the parent were missing) and returns it. */
export function ensureTmuxExitStatusDir(): string {
  const dir = path.join(configDir(), TMUX_EXIT_STATUS_DIR);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function tmuxExitStatusFilePath(sessionName: string): string {
  return path.join(configDir(), TMUX_EXIT_STATUS_DIR, `${sessionName}.exit`);
}

const TRANSCRIPTS_DIR = 'transcripts';

/** Directory where `pipe-pane` appends one `<session_name>.log` transcript per
 * tmux session — watched by the transcript-watcher, same fs-based shape as the
 * usage and exit-status dirs. Ensures it exists (the pane-side `cat >>`
 * redirect would fail if the parent were missing) and returns it. */
export function ensureTranscriptsDir(): string {
  const dir = path.join(configDir(), TRANSCRIPTS_DIR);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function transcriptFilePath(sessionName: string): string {
  return path.join(configDir(), TRANSCRIPTS_DIR, `${sessionName}.log`);
}

/** Quiet time on a session's transcript before working→idle demotion. */
export const IDLE_AFTER_MS = 4000;

/** Interval of the sweep that demotes quiet sessions to idle. */
export const ACTIVITY_SWEEP_MS = 2000;

/** Settle window after the boot burst before a session counts as ready. */
export const READY_SETTLE_MS = 700;

/** Fallback deadline: a session is considered ready even without settling. */
export const READY_TIMEOUT_MS = 20000;

/** Transcript size threshold that triggers truncation. */
export const TRANSCRIPT_MAX_BYTES = 16 * 1024 * 1024;

/** Default tail size served by `session.transcript`. */
export const TRANSCRIPT_TAIL_DEFAULT = 64 * 1024;

/** Hard cap on the tail size a `session.transcript` request may ask for. */
export const TRANSCRIPT_TAIL_MAX = 256 * 1024;

/** Per-file debounce coalescing fs.watch events on transcript files. */
export const WATCH_DEBOUNCE_MS = 300;

/** At/above this length, or for any multiline text, detached delivery uses the
 * bracketed-paste buffer path instead of literal keys. */
export const SENDTEXT_BUFFER_THRESHOLD = 500;

/** Hard cap on a sendText/broadcast payload — a message channel, not a file
 * transfer; larger payloads are rejected with a typed error. */
export const SENDTEXT_MAX_BYTES = 32 * 1024;

/**
 * Writes the daemon-owned `tmux.conf` idempotently at boot (like
 * `writeDaemonInfo`), the config referenced by `-f` on every `tmux -L` call.
 * Running a private server with our own config (rather than `-f /dev/null`)
 * lets us fix, in one place, everything that would otherwise break terminal
 * embedding under a user's arbitrary `~/.tmux.conf` (research §3.2):
 *
 *  - `status off`        — no tmux status bar stealing a row inside our panes.
 *  - `prefix/prefix2 None` — free `Ctrl+B` so it reaches the agent (Claude
 *                          Code binds it for background tasks); tmux command
 *                          mode is unnecessary here, we drive it via the CLI.
 *  - `escape-time 10`    — default is 500ms before tmux 3.5; a long delay
 *                          makes the agent's own ESC-based keys feel laggy.
 *  - `history-limit 50000` — default 2000 (~10s of agent output); the
 *                          `capture-pane` reattach seed needs more depth.
 *  - `set-titles on` + `set-titles-string "#{pane_title}"` — REQUIRED: tmux
 *                          only re-emits an OSC title to the attached client
 *                          when this is on (default off), otherwise the
 *                          title-watcher goes silent under tmux.
 *  - `allow-passthrough on` — OSC passthrough (default off since 3.3), so an
 *                          app's escape sequences reach the client.
 *  - `remain-on-exit on` + the `pane-died` hook — the pane survives the
 *                          program's exit long enough for the hook to record
 *                          its *real* exit code (tmux doesn't propagate it to
 *                          the attach client); the daemon then `kill-session`s.
 *                          ⚠ These two ship together: `remain-on-exit` without
 *                          the hook would leave the attach client hanging and
 *                          the session forever "running".
 *
 * The `pane-died` hook bakes in the absolute exit-status dir. It is wrapped in
 * single quotes so tmux stores the `#{...}` formats literally and expands them
 * only when the hook fires (double quotes would expand them at parse time,
 * when no pane exists); the shell redirect target is double-quoted so an
 * exit-status path containing spaces (macOS: `.../Application Support/...`)
 * survives word-splitting.
 */
export function ensureTmuxConfig(): string {
  const dir = configDir();
  fs.mkdirSync(dir, { recursive: true });
  const exitDir = ensureTmuxExitStatusDir();
  const hook = `set-hook -g pane-died 'run-shell "echo #{pane_dead_status} > \\"${exitDir}/#{session_name}.exit\\""'`;
  const conf =
    [
      'set -g status off',
      'set -g prefix None',
      'set -g prefix2 None',
      'set -s escape-time 10',
      'set -g history-limit 50000',
      'set -g set-titles on',
      'set -g set-titles-string "#{pane_title}"',
      'set -g allow-passthrough on',
      'set -g remain-on-exit on',
      hook,
    ].join('\n') + '\n';
  const file = tmuxConfigPath();
  fs.writeFileSync(file, conf);
  return file;
}
