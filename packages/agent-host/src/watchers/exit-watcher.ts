import fs from 'node:fs';
import path from 'node:path';
import { ensureTmuxExitStatusDir } from '../lib/config.js';

/** How long to wait after the last write before reading an exit file. The
 * `pane-died` hook does a single `echo … > file`, so debouncing is mostly
 * defensive (coalesces the create + any editor-style rename events) rather
 * than smoothing a write storm like the usage watcher does. */
const DEBOUNCE_MS = 50;

/**
 * Watches the tmux exit-status directory and forwards each dead pane's real
 * exit code to `onExit`, keyed by the tmux session name (the filename stem).
 *
 * The daemon's private `tmux.conf` sets `remain-on-exit on` + a `pane-died`
 * hook that writes `<session_name>.exit` containing `#{pane_dead_status}` the
 * instant a session's program exits. tmux does NOT propagate that code to the
 * `attach-session` client (which, with `remain-on-exit`, doesn't even exit), so
 * this file is the *only* source of the true exit code — mirrors the
 * usage-watcher's fs-based, poll-free shape.
 *
 * `SessionManager.applyBackendExit` records the code and unlinks the file; a
 * malformed/partial read is swallowed (a later event carries the full write).
 *
 * Returns a disposer that stops watching and clears pending timers.
 */
export function startExitWatcher(
  onExit: (backendSessionName: string, code: number | null) => void,
): () => void {
  const dir = ensureTmuxExitStatusDir();
  const timers = new Map<string, NodeJS.Timeout>();

  const read = (name: string): void => {
    fs.readFile(path.join(dir, `${name}.exit`), 'utf8', (err, data) => {
      if (err) return; // file removed (already recorded) or mid-write — ignore
      const parsed = Number.parseInt(data.trim(), 10);
      // A non-numeric/empty read means a partial write; report null (exited,
      // code unknown) rather than a bogus number — the code is best-effort.
      onExit(name, Number.isFinite(parsed) ? parsed : null);
    });
  };

  let watcher: fs.FSWatcher | null = null;
  try {
    watcher = fs.watch(dir, (_event, filename) => {
      if (!filename || !filename.endsWith('.exit')) return;
      const name = filename.slice(0, -'.exit'.length);
      const pending = timers.get(name);
      if (pending) clearTimeout(pending);
      timers.set(
        name,
        setTimeout(() => {
          timers.delete(name);
          read(name);
        }, DEBOUNCE_MS),
      );
    });
  } catch (err) {
    console.error('[exit-watcher] failed to watch', dir, err);
  }

  return () => {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    watcher?.close();
  };
}
