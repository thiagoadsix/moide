/**
 * Watches a PTY's raw output for OSC 0/2 "set terminal title" escape
 * sequences (`\x1b]0;<title>\x07` / `\x1b]2;<title>\x1b\\`) — the same
 * convention terminal emulators use, and the one Claude Code relies on to
 * reflect `-n/--name` and the interactive `/rename` command. Debounced so a
 * program that updates its title rapidly (e.g. a spinner) settles into one
 * call instead of firing on every tick.
 */

const OSC_TITLE_RE = /\x1b\](?:0|2);([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
/** Claude Code (and similar agents) prefix the terminal title with an
 * activity/spinner glyph while busy — `✳ brave-heron` becomes plain
 * `brave-heron` once idle. That leading marker (rendered as a bare `*` in
 * some fonts) is status noise, not part of the session name, so strip any
 * leading run of known spinner/status glyphs before storing the title. */
const LEADING_STATUS_RE = /^[\s*·•●○◐◓◑◒✢✳✶✻✽∗＊]+/u;
/** Defensive cap on the unterminated tail we carry across chunks — protects
 * against an OSC sequence that never closes (or binary garbage) growing
 * unbounded. Regular output with no OSC prefix is never retained at all. */
const MAX_TAIL_CHARS = 4096;
const DEBOUNCE_MS = 500;

export interface TitleWatcher {
  feed(chunk: string): void;
  dispose(): void;
}

export function createTitleWatcher(onTitle: (title: string) => void): TitleWatcher {
  let tail = '';
  let pending: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    timer = null;
    if (pending !== null) {
      onTitle(pending);
      pending = null;
    }
  };

  const feed = (chunk: string) => {
    const buffer = tail + chunk;
    OSC_TITLE_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    let consumedThrough = 0;
    while ((match = OSC_TITLE_RE.exec(buffer)) !== null) {
      const title = match[1].trim().replace(LEADING_STATUS_RE, '').trim();
      // Ignore empty titles — some programs clear the title on their own
      // exit, and we don't want that to blank out our default title.
      if (title) pending = title;
      consumedThrough = OSC_TITLE_RE.lastIndex;
    }

    // Only the unconsumed remainder can possibly be a still-incomplete OSC
    // sequence — keep from its last `\x1b]` onward (if any), never the
    // ordinary output preceding it.
    const remainder = buffer.slice(consumedThrough);
    const oscStart = remainder.lastIndexOf('\x1b]');
    tail = oscStart === -1 ? '' : remainder.slice(oscStart);
    if (tail.length > MAX_TAIL_CHARS) tail = '';

    if (pending !== null) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, DEBOUNCE_MS);
    }
  };

  const dispose = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  return { feed, dispose };
}
