const ESC = 0x1b;
const BEL = 0x07;
const OSC_OPEN = 0x5d;
const ST_BACKSLASH = 0x5c;

/**
 * Strips terminal escape sequences (CSI, OSC, other ESC-prefixed) and
 * non-newline C0 controls for a naive tail view — not a terminal emulator.
 * Keeps \n, normalizes \r\n to \n, drops lone \r.
 */
export function stripTerminalSequences(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (code === ESC) {
      i = skipEscapeSequence(text, i + 1);
      continue;
    }
    if (text[i] === '\r') {
      if (text[i + 1] === '\n') {
        out += '\n';
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    if (text[i] === '\n') {
      out += '\n';
      i += 1;
      continue;
    }
    if (code < 0x20 || code === 0x7f) {
      i += 1;
      continue;
    }
    out += text[i];
    i += 1;
  }
  return out;
}

function skipEscapeSequence(text: string, start: number): number {
  if (start >= text.length) return start;
  const kind = text[start];
  if (kind === '[') return skipCsi(text, start + 1);
  if (kind === ']') return skipOsc(text, start + 1);
  let i = start;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    if (c < 0x20 || c > 0x2f) break;
    i += 1;
  }
  return i < text.length ? i + 1 : i;
}

function skipCsi(text: string, start: number): number {
  let i = start;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    i += 1;
    if (c >= 0x40 && c <= 0x7e) break;
  }
  return i;
}

function skipOsc(text: string, start: number): number {
  let i = start;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    if (c === BEL) return i + 1;
    if (c === ESC && text[i + 1] === '\\') return i + 2;
    i += 1;
  }
  return i;
}

/**
 * Sanitizes a message payload before detached delivery to a pane: normalizes
 * \r\n to \n, drops lone \r, strips C0 controls except \n and \t. Removing the
 * ESC byte stops a pasted `ESC[201~` from escaping a bracketed-paste block and
 * keeps behavior independent of tmux >=3.7 vis(3) paste sanitization. Interrupt
 * bytes deliberately bypass this (they take the raw sendBytes path).
 */
export function sanitizeTextPayload(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === '\r') {
      if (text[i + 1] === '\n') {
        out += '\n';
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    const code = text.charCodeAt(i);
    if (code < 0x20 && code !== 0x0a && code !== 0x09) {
      i += 1;
      continue;
    }
    out += text[i];
    i += 1;
  }
  return out;
}

/**
 * Returns a stateful scanner that reports whether a chunk contains a BEL
 * outside an OSC sequence. OSC-open state persists across chunks, so an OSC
 * title update split across reads never fires.
 */
export function createBelScanner(): (chunk: Buffer) => boolean {
  let inOsc = false;
  let pendingEsc = false;
  return (chunk: Buffer): boolean => {
    let fired = false;
    for (const byte of chunk) {
      if (pendingEsc) {
        pendingEsc = false;
        if (inOsc) {
          if (byte === ST_BACKSLASH) inOsc = false;
        } else if (byte === OSC_OPEN) {
          inOsc = true;
        }
        continue;
      }
      if (byte === ESC) {
        pendingEsc = true;
        continue;
      }
      if (byte === BEL) {
        if (inOsc) inOsc = false;
        else fired = true;
      }
    }
    return fired;
  };
}
