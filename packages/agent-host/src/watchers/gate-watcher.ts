import fs from 'node:fs';
import { parseMarker } from '../lib/gates.js';

/** How long to wait after the last write before forwarding a marker. A gate
 * marker is a single `touch`/write, so debouncing is mostly defensive
 * (coalesces the create + any editor-style rename events on the same filename)
 * rather than smoothing a write storm. */
const DEBOUNCE_MS = 50;

/**
 * Watches a single team's gate directory (`<worktree>/.moide/gates/`) and
 * forwards each KNOWN marker filename to `onMarker`. The presence of a marker
 * file IS the truth for a gate — provider-agnostic (works on pty and tmux
 * alike), no tmux primitives involved.
 *
 * Only filenames that `parseMarker` recognizes are forwarded (`build-*.done`,
 * `review.done`, `reject-*`, `plan.done`); anything else (temp files, garbage)
 * is ignored. The GateManager (T6) re-parses the name and acts on it.
 *
 * This watcher is PER-TEAM — one instance per team's `gatesDir`, not a shared
 * global dir. The caller ensures the dir exists (`ensureGatesDir`) before
 * starting, but watching a non-existent dir is guarded here too and degrades
 * to a no-op rather than crashing.
 *
 * Returns a disposer that stops watching and clears pending timers.
 */
export function startGateWatcher(
  gatesDir: string,
  onMarker: (markerName: string) => void,
): () => void {
  const timers = new Map<string, NodeJS.Timeout>();

  let watcher: fs.FSWatcher | null = null;
  try {
    watcher = fs.watch(gatesDir, (_event, filename) => {
      // Only react to filenames that map to a known gate action; drop temp
      // files and garbage. Debounce per-filename so the create + any rename
      // events coalesce into a single forward.
      if (!filename || parseMarker(filename) === null) return;
      const name = filename.toString();
      const pending = timers.get(name);
      if (pending) clearTimeout(pending);
      timers.set(
        name,
        setTimeout(() => {
          timers.delete(name);
          onMarker(name);
        }, DEBOUNCE_MS),
      );
    });
  } catch (err) {
    console.error('[gate-watcher] failed to watch', gatesDir, err);
  }

  return () => {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    watcher?.close();
  };
}
