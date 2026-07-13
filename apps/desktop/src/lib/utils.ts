import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** POSIX single-quoting — wraps `value` in `'...'` and escapes any embedded
 * `'` as `'\''`. For text that ends up typed as literal PTY input (a
 * dropped file's path, say) rather than passed through a real shell API —
 * without this, a path containing `'`, `$`, backticks, etc. would be
 * interpreted by the shell instead of treated as plain text. */
export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** Strips the leading activity/spinner glyph an agent prefixes onto its
 * terminal title while busy (`✳ crisp-prairie` → `crisp-prairie`). The
 * daemon's title-watcher already does this before storing a title, so this
 * is a defensive second pass for the one place a stored title is fed back
 * out as an agent launch name (`-n`) — see `PaneView`'s "New session" on an
 * ended pane. Mirrors the daemon's `LEADING_STATUS_RE`. */
export function stripStatusGlyph(title: string): string {
  return title.replace(/^[\s*·•●○◐◓◑◒✢✳✶✻✽∗＊]+/u, '').trim();
}

/** Pass to a `radix-ui` `Dialog`/`AlertDialog` Content's `onInteractOutside`.
 * Keeps the dialog open when the interaction actually lands inside another
 * layer that is portaled outside the Radix Content's DOM subtree — Radix's
 * outside-interaction detection is DOM-tree based, so a click inside such a
 * layer looks "outside the dialog" and closes it mid-click:
 *   - a `Combobox` popup (`@base-ui/react`, portaled to `document.body`), and
 *   - the guided-tour overlay (`[data-tour-overlay]`), whose popover buttons
 *     ("Next"/"Prev") drive a tour that runs on top of a settings dialog.
 * Without this, clicking the tour's "Next" over the open Settings dialog
 * closes the dialog instead of advancing the step. */
export function ignoreComboboxOutsideInteraction(event: {
  target: EventTarget | null;
  preventDefault: () => void;
}): void {
  if (
    event.target instanceof Element &&
    event.target.closest('[data-slot="combobox-content"], [data-tour-overlay]')
  ) {
    event.preventDefault();
  }
}
