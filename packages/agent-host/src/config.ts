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
export function configDir(): string {
  const home = os.homedir();
  // `MOIDE_DIR_NAME` isolates a git-worktree dev instance into its own config
  // dir (own daemon.json + state) so several instances coexist. Set by
  // scripts/dev-instance.sh; the Rust side (daemon_info) honors the same var
  // so both agree on where daemon.json lives. Empty -> the base app name.
  const dirName = process.env.MOIDE_DIR_NAME?.trim() || APP_DIR_NAME;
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

export function writeDaemonInfo(info: DaemonInfo): string {
  const dir = configDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = daemonInfoPath();
  fs.writeFileSync(file, JSON.stringify(info, null, 2));
  try {
    fs.chmodSync(file, 0o600); // token só legível pelo usuário (no-op no Windows)
  } catch {
    // Windows não suporta chmod POSIX — ACL do perfil do usuário já cobre
  }
  return file;
}

export function removeDaemonInfo(): void {
  try {
    fs.unlinkSync(daemonInfoPath());
  } catch {
    // arquivo já removido
  }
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
