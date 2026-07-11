import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import * as pty from '@lydell/node-pty';
import type { BackendSession, SessionBackendDriver, SpawnOptions } from './types.js';

const execFileP = promisify(execFile);

/**
 * FASE 2 — TmuxBackend (macOS/Linux; WSL works too when run natively inside
 * it, since it just sees `process.platform === 'linux'`).
 *
 * The actual session (and the command running inside it) lives in tmux's
 * own server process, which is independent of — and outlives — whatever
 * process happened to start it. We only ever talk to a session through a
 * `tmux attach-session` *client*, itself run inside a `node-pty` handle so
 * the rest of the daemon keeps seeing plain terminal bytes, same as the
 * `pty` driver:
 *
 *  - create  : `tmux new-session -d -s <name> -c <cwd> -x <cols> -y <rows>
 *               -e KEY=VAL ... <command> <args...>` (detached — no client
 *               attached yet), then attach a fresh pty client to it.
 *  - attach  : `tmux attach-session -t <name>` inside a `node-pty` handle —
 *               reused both for the initial spawn and for `reattach()`.
 *  - kill    : `tmux kill-session -t <name>` — actually ends the session,
 *               as opposed to just disconnecting our client from it.
 *  - restart : `has-session` to check it's still there, `capture-pane` to
 *               recover its on-screen scrollback so a reattach isn't a
 *               blank terminal.
 *
 * On daemon shutdown, `SessionManager.disposeAll()` deliberately does NOT
 * call `kill()` for this driver — the attach-client pty processes just die
 * with the daemon (their default, non-detached behavior), which only
 * detaches; the session and its command keep running on the tmux server.
 */

const SESSION_PREFIX = 'moide-';
/** Lines of on-screen scrollback pulled via `capture-pane` on reattach, so
 * picking a session back up isn't a blank terminal — not a full replay of
 * everything that was ever printed (tmux doesn't keep that either, only
 * `history-limit` lines), just what's reasonably still in its buffer. */
const CAPTURE_LINES = 2000;
/** `TMUX`/`TMUX_PANE` mark "this process is already running inside a tmux
 * client, connected to server at this socket" — if the daemon itself
 * happens to be running inside a tmux session (common enough for tmux
 * users), that pair leaks into `process.env` and, left alone, gets
 * inherited by every `tmux` client command we spawn (they default to
 * inheriting our full env) and — worse — baked directly into the new
 * session's own environment via `-e`. Either one hands the *new* session a
 * stale pointer to an unrelated server, actively wrong rather than merely
 * redundant (tmux sets a correct `TMUX` for processes inside the new
 * session automatically; ours would clobber that with garbage). Stripped
 * everywhere a `tmux` client gets spawned below. */
function cleanEnv(env: Record<string, string | undefined>): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || k === 'TMUX' || k === 'TMUX_PANE') continue;
    cleaned[k] = v;
  }
  return cleaned;
}

const CLIENT_ENV = cleanEnv(process.env);

function sessionName(id: string): string {
  return `${SESSION_PREFIX}${id}`;
}

async function run(args: string[]): Promise<string> {
  const { stdout } = await execFileP('tmux', args, { timeout: 10_000, env: CLIENT_ENV });
  return stdout;
}

function attachClient(name: string, cols: number, rows: number): pty.IPty {
  return pty.spawn('tmux', ['attach-session', '-t', name], {
    name: 'xterm-256color',
    cols,
    rows,
    env: CLIENT_ENV,
    // The session's own `-c`/`-e` at creation time are what actually matter
    // for the command running inside it — this cwd/env is only for the
    // `tmux` client binary itself.
  });
}

function toBackendSession(name: string, client: pty.IPty): BackendSession {
  return {
    backendSessionId: name,
    write: (data) => client.write(data),
    resize: (c, r) => {
      try {
        client.resize(c, r);
      } catch {
        // resizing after the client's own exit throws — ignorable
      }
    },
    kill: () => {
      try {
        execFileSync('tmux', ['kill-session', '-t', name], { timeout: 5000, env: CLIENT_ENV });
      } catch {
        // already gone
      }
    },
    onData: (cb) => {
      const d = client.onData(cb);
      return () => d.dispose();
    },
    onExit: (cb) => {
      const d = client.onExit(({ exitCode }) => cb(exitCode ?? null));
      return () => d.dispose();
    },
  };
}

export const tmuxDriver: SessionBackendDriver = {
  id: 'tmux',
  caps: { survivesDaemonRestart: true, externalAttach: true },

  spawn({ command, args, cwd, env, cols, rows }: SpawnOptions) {
    const name = sessionName(randomUUID());
    const envFlags = Object.entries(cleanEnv(env)).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
    execFileSync(
      'tmux',
      [
        'new-session',
        '-d',
        '-s',
        name,
        '-c',
        cwd,
        '-x',
        String(cols),
        '-y',
        String(rows),
        ...envFlags,
        command,
        ...args,
      ],
      { timeout: 10_000, env: CLIENT_ENV },
    );
    const client = attachClient(name, cols, rows);
    return toBackendSession(name, client);
  },

  reattach(backendSessionId) {
    try {
      execFileSync('tmux', ['has-session', '-t', backendSessionId], { timeout: 5000, env: CLIENT_ENV });
    } catch {
      return null; // session's gone — ended, machine rebooted, whatever
    }
    const client = attachClient(backendSessionId, 80, 24);
    return toBackendSession(backendSessionId, client);
  },

  async captureScrollback(backendSessionId) {
    try {
      return await run([
        'capture-pane',
        '-t',
        backendSessionId,
        '-p',
        '-e',
        '-S',
        String(-CAPTURE_LINES),
      ]);
    } catch {
      return ''; // best-effort — never load-bearing, see the interface doc
    }
  },
};

/** `tmux` on PATH and a platform where running it makes sense — Windows
 * doesn't ship tmux, and the `wsl.exe -e tmux ...` wrapping a *Windows*
 * daemon would need to reach *WSL's* tmux is a distinct feature from this
 * (a daemon running natively inside WSL already reports
 * `process.platform === 'linux'` and needs no wrapping at all).
 *
 * Actually creates and tears down a real session rather than just checking
 * `tmux -V` — something on `PATH` can answer `-V` without being a real,
 * fully-functional tmux (a wrapper/shim for some other tool of the same
 * name, an ancient or crippled build missing `new-session`, ...). Picking
 * this driver on a false positive is worse than falling back to `pty`: every
 * session creation would fail outright instead of just missing out on
 * surviving a restart. */
export async function detectTmux(): Promise<boolean> {
  if (process.platform === 'win32') return false;
  const probeName = sessionName(`probe-${randomUUID()}`);
  try {
    await execFileP(
      'tmux',
      ['new-session', '-d', '-s', probeName, '-x', '80', '-y', '24', 'true'],
      { timeout: 5000, env: CLIENT_ENV },
    );
  } catch {
    return false;
  }
  await execFileP('tmux', ['kill-session', '-t', probeName], { timeout: 5000, env: CLIENT_ENV }).catch(
    () => {},
  );
  return true;
}
