import fs from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import {
  ensureTranscriptsDir,
  TRANSCRIPT_MAX_BYTES,
  WATCH_DEBOUNCE_MS,
} from '../lib/config.js';

/**
 * Watches the transcripts directory and forwards each session's newly appended
 * bytes to `onActivity`, keyed by the tmux session name (the filename stem).
 * Reads are stat/offset-driven, never event-counted — fs.watch may coalesce
 * many writes into one event — and debounced per file (WATCH_DEBOUNCE_MS).
 * This watcher is the single owner of rotation: a file past
 * TRANSCRIPT_MAX_BYTES is truncated to zero, which the pipe-pane `cat >>`
 * writer survives (its fd is O_APPEND, so it keeps writing at the new EOF).
 * Returns a disposer that stops watching and clears pending timers.
 */
export function startTranscriptWatcher(
  onActivity: (backendSessionName: string, appended: Buffer, at: number) => void,
): () => void {
  const dir = ensureTranscriptsDir();
  const timers = new Map<string, NodeJS.Timeout>();
  const offsets = new Map<string, number>();
  const inFlight = new Set<string>();
  const dirty = new Set<string>();

  /** A shrunken file means rotation/external truncation → offset resets to 0.
   * The delta is read BEFORE enforcing rotation so boundary bytes still reach
   * `onActivity`, and it is capped at TRANSCRIPT_MAX_BYTES to bound memory.
   * Short reads (file truncated between stat and read) are tolerated: only
   * what was actually read is emitted and the offset advances by that much. */
  const readDelta = async (name: string): Promise<void> => {
    const handle = await open(path.join(dir, `${name}.log`), 'r+');
    try {
      const { size } = await handle.stat();
      let offset = offsets.get(name) ?? 0;
      if (size < offset) offset = 0;
      if (size > offset) {
        const delta = Buffer.allocUnsafe(
          Math.min(size - offset, TRANSCRIPT_MAX_BYTES),
        );
        const { bytesRead } = await handle.read(delta, 0, delta.length, offset);
        offset += bytesRead;
        if (bytesRead > 0) {
          onActivity(name, delta.subarray(0, bytesRead), Date.now());
        }
      }
      if (size > TRANSCRIPT_MAX_BYTES) {
        await handle.truncate(0);
        offset = 0;
      }
      offsets.set(name, offset);
    } finally {
      await handle.close();
    }
  };

  /** Serializes flushes per file — overlapping reads would emit the same delta
   * twice — re-running once after if events arrived mid-read. A missing file
   * drops its stale offset so a recreated same-name transcript starts clean;
   * every other fs error is swallowed (the next event retries from stat). */
  const flush = (name: string): void => {
    if (inFlight.has(name)) {
      dirty.add(name);
      return;
    }
    inFlight.add(name);
    void readDelta(name)
      .catch((err: unknown) => {
        if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
          offsets.delete(name);
        }
      })
      .finally(() => {
        inFlight.delete(name);
        if (dirty.delete(name)) flush(name);
      });
  };

  let watcher: fs.FSWatcher | null = null;
  try {
    watcher = fs.watch(dir, (_event, filename) => {
      if (!filename || !filename.endsWith('.log')) return;
      const name = filename.slice(0, -'.log'.length);
      const pending = timers.get(name);
      if (pending) clearTimeout(pending);
      timers.set(
        name,
        setTimeout(() => {
          timers.delete(name);
          flush(name);
        }, WATCH_DEBOUNCE_MS),
      );
    });
  } catch (err) {
    console.error('[transcript-watcher] failed to watch', dir, err);
  }

  return () => {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    watcher?.close();
  };
}
