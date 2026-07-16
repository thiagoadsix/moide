import { describe, expect, it } from 'vitest';
import { createBelScanner, stripTerminalSequences } from '../term-scan.js';

describe('createBelScanner', () => {
  it('fires on a naked BEL', () => {
    const scan = createBelScanner();
    expect(scan(Buffer.from('done\x07'))).toBe(true);
  });

  it('does not fire on a full OSC title sequence terminated by BEL', () => {
    const scan = createBelScanner();
    expect(scan(Buffer.from('\x1b]0;my title\x07'))).toBe(false);
  });

  it('does not fire when the OSC is split across two chunks', () => {
    const scan = createBelScanner();
    expect(scan(Buffer.from('\x1b]0;my ti'))).toBe(false);
    expect(scan(Buffer.from('tle\x07'))).toBe(false);
  });

  it('treats ESC-backslash (ST) as OSC terminator, so a BEL after it fires', () => {
    const scan = createBelScanner();
    expect(scan(Buffer.from('\x1b]0;my title\x1b\\\x07'))).toBe(true);
  });

  it('keeps OSC state across an ESC split at a chunk boundary', () => {
    const scan = createBelScanner();
    expect(scan(Buffer.from('\x1b'))).toBe(false);
    expect(scan(Buffer.from(']0;title\x07'))).toBe(false);
    expect(scan(Buffer.from('\x07'))).toBe(true);
  });

  it('resets after an OSC closes, then fires on later naked BELs', () => {
    const scan = createBelScanner();
    expect(scan(Buffer.from('\x1b]0;t\x07plain'))).toBe(false);
    expect(scan(Buffer.from('ring\x07'))).toBe(true);
  });
});

describe('stripTerminalSequences', () => {
  it('strips CSI color codes', () => {
    expect(stripTerminalSequences('\x1b[31mred\x1b[0m text')).toBe('red text');
  });

  it('preserves plain text and newlines exactly', () => {
    const text = 'line one\nline two\n\nline four';
    expect(stripTerminalSequences(text)).toBe(text);
  });

  it('normalizes \\r\\n to \\n', () => {
    expect(stripTerminalSequences('a\r\nb\r\nc')).toBe('a\nb\nc');
  });

  it('drops lone \\r', () => {
    expect(stripTerminalSequences('progress 10%\rprogress 99%')).toBe(
      'progress 10%progress 99%',
    );
  });

  it('strips OSC sequences terminated by BEL or ST', () => {
    expect(stripTerminalSequences('\x1b]0;title\x07visible')).toBe('visible');
    expect(stripTerminalSequences('\x1b]0;title\x1b\\visible')).toBe('visible');
  });

  it('strips other ESC-prefixed sequences and non-newline C0 controls', () => {
    expect(stripTerminalSequences('\x1b(Bhello\x00\x08 world\x1b7')).toBe(
      'hello world',
    );
  });

  it('tolerates an unterminated sequence at end of input', () => {
    expect(stripTerminalSequences('text\x1b[38;5')).toBe('text');
    expect(stripTerminalSequences('text\x1b]0;half')).toBe('text');
  });
});
