import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import * as pty from '@lydell/node-pty';
import { TMUX_SOCKET_NAME, tmuxConfigPath } from '../lib/config.js';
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
 *  - create  : `tmux new-session -d -PF '#{session_id}' -s <name> -c <cwd>
 *               -x <cols> -y <rows> -e KEY=VAL ... <command> <args...>`
 *               (detached — no client attached yet; `-PF` prints the
 *               immutable session id), then attach a fresh pty client to it.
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

/** `-L <socket> -f <conf>` — prepended to *every* tmux invocation so the daemon
 * only ever talks to its own **private** server (own socket under
 * `$TMUX_TMPDIR/tmux-<uid>/<socket>`, per-instance so dev/prod never collide)
 * with its own config, never the user's default socket or `~/.tmux.conf`. `-f`
 * is consumed only by the first (server-spawning) call and harmlessly ignored
 * afterwards, so passing it unconditionally removes any ordering sensitivity.
 * Computed per call (not cached) because `tmuxConfigPath()` reads the live
 * config dir. */
function serverFlags(): string[] {
  return ['-L', TMUX_SOCKET_NAME, '-f', tmuxConfigPath()];
}

function sessionName(id: string): string {
  return `${SESSION_PREFIX}${id}`;
}

async function run(args: string[]): Promise<string> {
  const { stdout } = await execFileP('tmux', [...serverFlags(), ...args], {
    timeout: 10_000,
    env: CLIENT_ENV,
  });
  return stdout;
}

function attachClient(name: string, cols: number, rows: number): pty.IPty {
  // `-E` skips `update-environment`, so the agent's env stays exactly what the
  // session was created with across every reattach (research §3.8) instead of
  // being partially overwritten from the attaching client's environment.
  return pty.spawn('tmux', [...serverFlags(), 'attach-session', '-E', '-t', name], {
    name: 'xterm-256color',
    cols,
    rows,
    env: CLIENT_ENV,
    // The session's own `-c`/`-e` at creation time are what actually matter
    // for the command running inside it — this cwd/env is only for the
    // `tmux` client binary itself.
  });
}

function toBackendSession(name: string, client: pty.IPty, nativeId?: string): BackendSession {
  return {
    backendSessionId: name,
    nativeId,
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
        execFileSync('tmux', [...serverFlags(), 'kill-session', '-t', name], {
          timeout: 5000,
          env: CLIENT_ENV,
        });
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

  spawn({ command, args, cwd, sessionEnv, cols, rows, sessionName: requestedName, tags }: SpawnOptions) {
    // Caller-supplied name (team members) or a random one — either way it
    // goes through the same prefix: that's the daemon's namespace, and
    // reconcile/orphan sweeps key off it.
    const name = sessionName(requestedName ?? randomUUID());
    // Only the per-session allow-list goes through `-e` — the base env is the
    // private server's global env, frozen from the daemon at first spawn
    // (research §3.8). `env` (the full base) is deliberately ignored here.
    const envFlags = Object.entries(cleanEnv(sessionEnv)).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
    // `-PF '#{session_id}'` prints the immutable session id ("$5") — the
    // canonical target for detached server operations; the name remains the
    // human/attachCommand handle (see `BackendSession.nativeId`).
    const nativeId = execFileSync(
      'tmux',
      [
        ...serverFlags(),
        'new-session',
        '-d',
        '-P',
        '-F',
        '#{session_id}',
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
      { timeout: 10_000, env: CLIENT_ENV, encoding: 'utf8' },
    ).trim();
    // Metadata rides on the session itself as `@`-prefixed user options,
    // targeted at the immutable id so a later rename can't misdirect them.
    for (const [key, value] of Object.entries(tags ?? {})) {
      execFileSync('tmux', [...serverFlags(), 'set-option', '-t', nativeId, `@${key}`, value], {
        timeout: 10_000,
        env: CLIENT_ENV,
      });
    }
    const client = attachClient(name, cols, rows);
    return toBackendSession(name, client, nativeId);
  },

  reattach(backendSessionId, cols, rows) {
    try {
      execFileSync('tmux', [...serverFlags(), 'has-session', '-t', backendSessionId], {
        timeout: 5000,
        env: CLIENT_ENV,
      });
    } catch {
      return null; // session's gone — ended, machine rebooted, whatever
    }
    // Real cols/rows come from the persisted entry; the manager falls back to
    // 80x24 only for pre-existing entries saved before size was tracked.
    const client = attachClient(backendSessionId, cols, rows);
    return toBackendSession(backendSessionId, client);
  },

  async captureScrollback(backendSessionId) {
    try {
      // `-J` joins wrapped lines and preserves trailing spaces so the seeded
      // scrollback matches what was actually on screen (research §3.5).
      return await run([
        'capture-pane',
        '-t',
        backendSessionId,
        '-p',
        '-e',
        '-J',
        '-S',
        String(-CAPTURE_LINES),
      ]);
    } catch {
      return ''; // best-effort — never load-bearing, see the interface doc
    }
  },

  killSession(backendSessionId) {
    try {
      execFileSync('tmux', [...serverFlags(), 'kill-session', '-t', backendSessionId], {
        timeout: 5000,
        env: CLIENT_ENV,
      });
    } catch {
      // already gone / server not running — nothing to clean up
    }
  },

  externalAttachCommand(backendSessionId) {
    // What a user types in a plain terminal to attach the same live session.
    // No `-f` — the private server already exists by the time this is shown,
    // so its config is loaded; `-L` alone selects the right socket.
    return `tmux -L ${TMUX_SOCKET_NAME} attach -t ${backendSessionId}`;
  },

  async sendKeys(target, text) {
    if (text.length > 500) {
      // Long text goes through a named buffer instead of `send-keys` argv:
      // argv is world-readable via `ps`, so the content is fed to
      // `load-buffer -` over **stdin**, then pasted server-side. `-d` frees
      // the buffer after pasting, `-p` uses bracketed paste (agent TUIs
      // treat it as one paste, not N keystrokes), `-r` keeps line endings
      // as-is instead of translating LF to CR.
      const buf = `sendkeys-${randomUUID()}`;
      execFileSync('tmux', [...serverFlags(), 'load-buffer', '-b', buf, '-'], {
        input: text,
        timeout: 10_000,
        env: CLIENT_ENV,
      });
      await run(['paste-buffer', '-d', '-p', '-r', '-b', buf, '-t', target]);
    } else {
      // `-l` sends the text literally — without it tmux key-name-interprets
      // substrings like "Enter" or "C-c" embedded in the text.
      await run(['send-keys', '-t', target, '-l', text]);
    }
    // Enter as a SEPARATE call: appended to the `-l` invocation above it
    // would arrive as the literal string "Enter", not the key.
    await run(['send-keys', '-t', target, 'Enter']);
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
 * surviving a restart.
 *
 * The probe also gates the tmux **version floor of 3.2**: `new-session -e`
 * (per-session env) landed in 3.2, and the whole driver depends on it (spawn
 * passes the session's env via `-e`, research §3.1). Exercising `-e
 * MOIDE_PROBE=1` here makes a 3.0/3.1 tmux fail detect and fall back to pty,
 * instead of passing detect and then failing every real spawn. Runs against
 * the same private server (`serverFlags()`), which also validates our config
 * file loads. */
export async function detectTmux(): Promise<boolean> {
  if (process.platform === 'win32') return false;
  const probeName = sessionName(`probe-${randomUUID()}`);
  try {
    await execFileP(
      'tmux',
      [...serverFlags(), 'new-session', '-d', '-s', probeName, '-x', '80', '-y', '24', '-e', 'MOIDE_PROBE=1', 'true'],
      { timeout: 5000, env: CLIENT_ENV },
    );
  } catch {
    return false;
  }
  await execFileP('tmux', [...serverFlags(), 'kill-session', '-t', probeName], {
    timeout: 5000,
    env: CLIENT_ENV,
  }).catch(() => {});
  return true;
}
