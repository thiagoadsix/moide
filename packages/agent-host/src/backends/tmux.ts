import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { promisify } from 'node:util';
import * as pty from '@lydell/node-pty';
import {
  ensureTranscriptsDir,
  SENDTEXT_BUFFER_THRESHOLD,
  TMUX_SOCKET_NAME,
  transcriptFilePath,
  tmuxConfigPath,
} from '../lib/config.js';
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
 *  - observe : `pipe-pane 'cat >> "<transcript>"'` armed right after create
 *               and re-armed on every reattach (stop-then-start, never the
 *               `-o` toggle form).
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

/** `-E` skips `update-environment`, so the agent's env stays exactly what the
 * session was created with across every reattach (research §3.8). The env/cwd
 * here only affect the `tmux` client binary, not the session's command. */
function attachClient(name: string, cols: number, rows: number): pty.IPty {
  return pty.spawn('tmux', [...serverFlags(), 'attach-session', '-E', '-t', name], {
    name: 'xterm-256color',
    cols,
    rows,
    env: CLIENT_ENV,
  });
}

/** Stop-then-start `pipe-pane` arming — never the `-o` toggle, which would
 * silently disarm a pipe still alive across a daemon restart. Double quotes in
 * the command keep config-dir paths with spaces ("Application Support") intact. */
function armTranscript(target: string, name: string): void {
  const file = transcriptFilePath(name);
  try {
    ensureTranscriptsDir();
    fs.closeSync(fs.openSync(file, 'a', 0o600));
  } catch (err) {
    console.error('[tmux] transcript pre-create failed:', file, err);
  }
  try {
    execFileSync('tmux', [...serverFlags(), 'pipe-pane', '-t', target], {
      timeout: 10_000,
      env: CLIENT_ENV,
    });
    execFileSync('tmux', [...serverFlags(), 'pipe-pane', '-t', target, `cat >> "${file}"`], {
      timeout: 10_000,
      env: CLIENT_ENV,
    });
  } catch (err) {
    console.error('[tmux] transcript arming failed:', name, err);
  }
}

/**
 * Opt-in (`MOIDE_GATE_PANEDIED_HOOK=1`) latency accelerator: a per-session
 * `pane-died` hook that drops the team's durable `failed-<slug>` marker the
 * instant a member's program exits non-zero (with `remain-on-exit` on the pane
 * dies but stays respawnable). The daemon's own exit path
 * (`GateManager.onMemberExit`) remains the source of truth — this only lowers
 * latency, needs the injected `MOIDE_MEMBER_SLUG`/`MOIDE_GATES_DIR`, and is a
 * no-op without them. Best-effort: a hook failure must never break spawn.
 */
function armPaneDiedHook(nativeId: string, sessionEnv: Record<string, string>): void {
  if (process.env.MOIDE_GATE_PANEDIED_HOOK !== '1') return;
  const slug = sessionEnv.MOIDE_MEMBER_SLUG;
  const dir = sessionEnv.MOIDE_GATES_DIR;
  if (!slug || !dir) return;
  const marker = `${dir}/failed-${slug}`;
  if (!/^[A-Za-z0-9_\-./ ]+$/.test(marker)) {
    console.error('[tmux] pane-died hook skipped — unsafe marker path:', marker);
    return;
  }
  const hook = `run-shell -b 'test #{pane_dead_status} -ne 0 && : > "${marker}"'`;
  try {
    execFileSync('tmux', [...serverFlags(), 'set-hook', '-t', nativeId, 'pane-died', hook], {
      timeout: 10_000,
      env: CLIENT_ENV,
    });
  } catch (err) {
    console.error('[tmux] pane-died hook arming failed:', nativeId, err);
  }
}

function toBackendSession(name: string, client: pty.IPty, nativeId?: string): BackendSession {
  return {
    backendSessionId: name,
    nativeId,
    write: (data) => client.write(data),
    /** Resizing after the client's own exit throws — ignorable. */
    resize: (c, r) => {
      try {
        client.resize(c, r);
      } catch {}
    },
    kill: () => {
      try {
        execFileSync('tmux', [...serverFlags(), 'kill-session', '-t', name], {
          timeout: 5000,
          env: CLIENT_ENV,
        });
      } catch {}
    },
    /** Kills only our attach-client pty; the tmux session (dead pane kept by
     * `remain-on-exit`) survives, staying respawnable. */
    detachClient: () => {
      try {
        client.kill();
      } catch {}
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
    const name = sessionName(requestedName ?? randomUUID());
    const envFlags = Object.entries(cleanEnv(sessionEnv)).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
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
    armTranscript(nativeId, name);
    for (const [key, value] of Object.entries(tags ?? {})) {
      execFileSync('tmux', [...serverFlags(), 'set-option', '-t', nativeId, `@${key}`, value], {
        timeout: 10_000,
        env: CLIENT_ENV,
      });
    }
    armPaneDiedHook(nativeId, sessionEnv);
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
      return null;
    }
    armTranscript(backendSessionId, backendSessionId);
    const client = attachClient(backendSessionId, cols, rows);
    return toBackendSession(backendSessionId, client);
  },

  /** `-J` joins wrapped lines and preserves trailing spaces so the seeded
   * scrollback matches what was actually on screen (research §3.5). */
  async captureScrollback(backendSessionId) {
    try {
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
      return '';
    }
  },

  /** No `-S`: visible screen only. No `-e`: plain text, colors are future
   * work. `-J` joins wrapped lines and preserves trailing spaces. */
  async capturePreview(backendSessionId) {
    try {
      return await run(['capture-pane', '-t', backendSessionId, '-p', '-J']);
    } catch {
      return '';
    }
  },

  transcriptPath(backendSessionId) {
    return transcriptFilePath(backendSessionId);
  },

  killSession(backendSessionId) {
    try {
      execFileSync('tmux', [...serverFlags(), 'kill-session', '-t', backendSessionId], {
        timeout: 5000,
        env: CLIENT_ENV,
      });
    } catch {}
  },

  /** Names of the daemon's own live sessions (its prefix); `[]` when the private
   * server isn't running yet. */
  listSessions() {
    try {
      const out = execFileSync(
        'tmux',
        [...serverFlags(), 'list-sessions', '-F', '#{session_name}'],
        { timeout: 5000, env: CLIENT_ENV, encoding: 'utf8' },
      );
      return out
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.startsWith(SESSION_PREFIX));
    } catch {
      return [];
    }
  },

  /** No `-f`: by the time this is shown the private server already exists with
   * its config loaded — `-L` alone selects the right socket. */
  externalAttachCommand(backendSessionId) {
    return `tmux -L ${TMUX_SOCKET_NAME} attach -t ${backendSessionId}`;
  },

  /** Long OR multiline text rides a named buffer fed over stdin (argv is
   * world-readable via `ps`), pasted bracketed so a TUI receives one block
   * instead of N submitted lines; short single-line text goes `-l` literal.
   * Enter submits either way (separate call: after `-l` it would be text).
   * Callers pass already-sanitized text (see `sanitizeTextPayload`). */
  async sendKeys(target, text) {
    if (text.length >= SENDTEXT_BUFFER_THRESHOLD || text.includes('\n')) {
      const buf = `moide-send-${randomUUID()}`;
      execFileSync('tmux', [...serverFlags(), 'load-buffer', '-b', buf, '-'], {
        input: text,
        timeout: 10_000,
        env: CLIENT_ENV,
      });
      await run(['paste-buffer', '-d', '-p', '-r', '-b', buf, '-t', target]);
    } else {
      await run(['send-keys', '-t', target, '-l', text]);
    }
    await run(['send-keys', '-t', target, 'Enter']);
  },

  /** Raw control bytes to a pane, hex-encoded per `send-keys -H` (one token per
   * byte). Deliberately NOT sanitized — interrupt sequences are the point. */
  async sendBytes(target, bytes) {
    const buf = typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : Buffer.from(bytes);
    const hex = Array.from(buf, (b) => b.toString(16).padStart(2, '0'));
    await run(['send-keys', '-t', target, '-H', ...hex]);
  },

  /** Resurrects an EXITED pane in place: no command passed, so tmux reruns the
   * pane's ORIGINAL argv (scrollback kept), then re-arms the name-keyed
   * transcript — STRICTLY after respawn, since tmux rejects `pipe-pane` on a
   * dead pane. Rejects if the pane is gone (killed / server died). */
  async respawn(backendSessionId) {
    await run(['respawn-pane', '-k', '-t', backendSessionId]);
    armTranscript(backendSessionId, backendSessionId);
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
