import fs from 'node:fs';
import path from 'node:path';
import { ensureSessionUsageDir } from '../lib/config.js';

/** How long to wait after the last write before reading a session's status
 * file — the agent may rewrite it several times a second (Claude's statusLine
 * fires on every render), and coalescing avoids a broadcast storm. */
const DEBOUNCE_MS = 150;

/**
 * Watches the per-session usage directory and forwards each session's latest
 * status-file JSON to `onUpdate`, keyed by the filename stem (= session id).
 *
 * Deliberately adapter-agnostic: it neither knows nor cares what shape the JSON
 * is — that's `SessionManager.applyUsage` → the session adapter's `parseUsage`.
 * Writes are debounced per session and JSON parse errors (from a partial write
 * caught mid-flush) are swallowed, since the next event carries the whole file.
 *
 * Returns a disposer that stops watching and clears pending timers.
 */
export function startUsageWatcher(
  onUpdate: (sessionId: string, raw: unknown) => void,
): () => void {
  const dir = ensureSessionUsageDir();
  const timers = new Map<string, NodeJS.Timeout>();

  const read = (sessionId: string): void => {
    fs.readFile(path.join(dir, `${sessionId}.json`), 'utf8', (err, data) => {
      if (err) return; // file removed or mid-write — ignore
      try {
        onUpdate(sessionId, JSON.parse(data));
      } catch {
        // Partial write; a later change event will carry the complete JSON.
      }
    });
  };

  let watcher: fs.FSWatcher | null = null;
  try {
    watcher = fs.watch(dir, (_event, filename) => {
      if (!filename || !filename.endsWith('.json')) return;
      const sessionId = filename.slice(0, -'.json'.length);
      const pending = timers.get(sessionId);
      if (pending) clearTimeout(pending);
      timers.set(
        sessionId,
        setTimeout(() => {
          timers.delete(sessionId);
          read(sessionId);
        }, DEBOUNCE_MS),
      );
    });
  } catch (err) {
    console.error('[usage-watcher] failed to watch', dir, err);
  }

  return () => {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    watcher?.close();
  };
}
