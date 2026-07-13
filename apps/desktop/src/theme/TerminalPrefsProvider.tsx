import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { APP_DIR_NAME } from '@moide/protocol';

/** Terminal appearance preferences — UI-only, per-window, persisted straight
 * to `localStorage` (same posture as theme/locale, never through the daemon's
 * `AppSettings`; these describe how *this* window renders, not shared state).
 * Consumed by `TerminalView`, which applies them to its live xterm instance. */

/** Selectable xterm font sizes (px). Discrete steps keep the control a simple
 * segmented picker rather than a free number input. */
export const TERMINAL_FONT_SIZES = [12, 13, 14, 15, 16] as const;
export type TerminalFontSize = (typeof TERMINAL_FONT_SIZES)[number];

const DEFAULT_FONT_SIZE: TerminalFontSize = 13;
const DEFAULT_CURSOR_BLINK = true;

const FONT_SIZE_STORAGE_KEY = `${APP_DIR_NAME}.terminal.fontSize`;
const CURSOR_BLINK_STORAGE_KEY = `${APP_DIR_NAME}.terminal.cursorBlink`;

function detectFontSize(): TerminalFontSize {
  const stored = Number(localStorage.getItem(FONT_SIZE_STORAGE_KEY));
  return (TERMINAL_FONT_SIZES as readonly number[]).includes(stored)
    ? (stored as TerminalFontSize)
    : DEFAULT_FONT_SIZE;
}

function detectCursorBlink(): boolean {
  const stored = localStorage.getItem(CURSOR_BLINK_STORAGE_KEY);
  if (stored === null) return DEFAULT_CURSOR_BLINK;
  return stored === 'true';
}

interface TerminalPrefsContextValue {
  fontSize: TerminalFontSize;
  cursorBlink: boolean;
  setFontSize(size: TerminalFontSize): void;
  setCursorBlink(blink: boolean): void;
}

const TerminalPrefsContext = createContext<TerminalPrefsContextValue | null>(null);

export function TerminalPrefsProvider({ children }: { children: ReactNode }) {
  const [fontSize, setFontSize] = useState<TerminalFontSize>(detectFontSize);
  const [cursorBlink, setCursorBlink] = useState<boolean>(detectCursorBlink);

  useEffect(() => {
    localStorage.setItem(FONT_SIZE_STORAGE_KEY, String(fontSize));
  }, [fontSize]);

  useEffect(() => {
    localStorage.setItem(CURSOR_BLINK_STORAGE_KEY, String(cursorBlink));
  }, [cursorBlink]);

  const value = useMemo<TerminalPrefsContextValue>(
    () => ({ fontSize, cursorBlink, setFontSize, setCursorBlink }),
    [fontSize, cursorBlink],
  );

  return <TerminalPrefsContext.Provider value={value}>{children}</TerminalPrefsContext.Provider>;
}

export function useTerminalPrefs(): TerminalPrefsContextValue {
  const ctx = useContext(TerminalPrefsContext);
  if (!ctx) throw new Error('useTerminalPrefs must be used within TerminalPrefsProvider');
  return ctx;
}
