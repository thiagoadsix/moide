import fs from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import {
  ensureTranscriptsDir,
  TRANSCRIPT_MAX_BYTES,
  WATCH_DEBOUNCE_MS,
} from '../lib/config.js';

/**
 * Watches transcript files and forwards each session's newly appended bytes
 * to `onActivity`, keyed by the tmux session name (the filename stem).
 * Hybrid watch scheme: a per-FILE fs.watch drives content flushes — on macOS
 * a directory watch (kqueue) sees NO events when a process holding the fd
 * open appends, and pipe-pane's `cat >>` holds its fd for the session's
 * entire life — while the directory fs.watch handles membership only (new
 * `.log` → track at offset 0, file gone → drop). Existing files are adopted
 * at their CURRENT size on start, so a daemon restart never replays history
 * (boot mtime seeding in the session manager covers downtime output).
 * Reads are stat/offset-driven, never event-counted — fs.watch may coalesce
 * many writes into one event — and debounced per file (WATCH_DEBOUNCE_MS).
 * This watcher is the single owner of rotation: a file past
 * TRANSCRIPT_MAX_BYTES is truncated to zero, which the `cat >>` writer
 * survives (its fd is O_APPEND, so it keeps writing at the new EOF) and the
 * per-file watch survives too (ftruncate keeps the inode). Returns a
 * disposer that closes every watcher and clears pending timers.
 */
export function startTranscriptWatcher(
  onActivity: (backendSessionName: string, appended: Buffer, at: number) => void,
): () => void {
  const dir = ensureTranscriptsDir();
  const timers = new Map<string, NodeJS.Timeout>();
  const offsets = new Map<string, number>();
  const fileWatchers = new Map<string, fs.FSWatcher>();
  const inFlight = new Set<string>();
  const dirty = new Set<string>();

  const filePath = (name: string): string => path.join(dir, `${name}.log`);

  /** A shrunken file means rotation/external truncation → offset resets to 0.
   * The delta is read BEFORE enforcing rotation so boundary bytes still reach
   * `onActivity`, and it is capped at TRANSCRIPT_MAX_BYTES to bound memory.
   * Short reads (file truncated between stat and read) are tolerated: only
   * what was actually read is emitted and the offset advances by that much. */
  const readDelta = async (name: string): Promise<void> => {
    const handle = await open(filePath(name), 'r+');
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

  /** Drops one file's tracking state: per-file watcher, timer, offset. The
   * directory watcher re-registers the name if the file reappears. */
  const untrack = (name: string): void => {
    const pending = timers.get(name);
    if (pending) clearTimeout(pending);
    timers.delete(name);
    fileWatchers.get(name)?.close();
    fileWatchers.delete(name);
    offsets.delete(name);
    dirty.delete(name);
  };

  /** Serializes flushes per file — overlapping reads would emit the same delta
   * twice — re-running once after if events arrived mid-read. A missing file
   * is untracked so a recreated same-name transcript starts clean via the
   * directory watcher; every other fs error is swallowed (the next event
   * retries from stat). */
  const flush = (name: string): void => {
    if (inFlight.has(name)) {
      dirty.add(name);
      return;
    }
    inFlight.add(name);
    void readDelta(name)
      .catch((err: unknown) => {
        if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
          untrack(name);
        }
      })
      .finally(() => {
        inFlight.delete(name);
        if (dirty.delete(name)) flush(name);
      });
  };

  /** Debounce anchored to the FIRST unflushed event, not the last: resetting
   * per event would starve the flush under sustained output (per-file watches
   * fire continuously while an agent streams), delaying the first `working`
   * frame until the burst pauses. Later events coalesce into the same flush. */
  const scheduleFlush = (name: string): void => {
    if (timers.has(name)) return;
    timers.set(
      name,
      setTimeout(() => {
        timers.delete(name);
        flush(name);
      }, WATCH_DEBOUNCE_MS),
    );
  };

  /** Arms the per-file fs.watch — the only trigger that fires on macOS for
   * held-open-fd appends — and seeds the read offset. A failed arm (file
   * vanished mid-race) leaves the name untracked for the dir watcher. */
  const track = (name: string, initialOffset: number): void => {
    if (fileWatchers.has(name)) return;
    try {
      const watcher = fs.watch(filePath(name), () => scheduleFlush(name));
      watcher.on('error', () => untrack(name));
      fileWatchers.set(name, watcher);
      offsets.set(name, initialOffset);
      scheduleFlush(name);
    } catch {
      offsets.delete(name);
    }
  };

  let dirWatcher: fs.FSWatcher | null = null;
  try {
    dirWatcher = fs.watch(dir, (_event, filename) => {
      if (!filename || !filename.endsWith('.log')) return;
      const name = filename.slice(0, -'.log'.length);
      if (!fs.existsSync(filePath(name))) {
        untrack(name);
        return;
      }
      if (fileWatchers.has(name)) {
        scheduleFlush(name);
        return;
      }
      track(name, 0);
    });
  } catch (err) {
    console.error('[transcript-watcher] failed to watch', dir, err);
  }

  try {
    for (const entry of fs.readdirSync(dir)) {
      if (!entry.endsWith('.log')) continue;
      const name = entry.slice(0, -'.log'.length);
      if (fileWatchers.has(name)) continue;
      let size: number;
      try {
        size = fs.statSync(filePath(name)).size;
      } catch {
        continue;
      }
      track(name, size);
    }
  } catch (err) {
    console.error('[transcript-watcher] failed to scan', dir, err);
  }

  return () => {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    for (const watcher of fileWatchers.values()) watcher.close();
    fileWatchers.clear();
    dirWatcher?.close();
  };
}
