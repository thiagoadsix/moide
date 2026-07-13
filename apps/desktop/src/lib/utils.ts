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

/** Pass to a `radix-ui` `Dialog`/`AlertDialog` Content's `onInteractOutside`
 * whenever it contains a `Combobox` (`@base-ui/react`, a separate primitives
 * library) — its popup is portaled to `document.body`, outside the Radix
 * Content's own DOM subtree, so Radix's outside-interaction detection sees a
 * click inside it as "outside the dialog" and starts closing the dialog
 * mid-click, which reads as the click falling through to whatever's behind
 * the popup instead of landing on the option. */
export function ignoreComboboxOutsideInteraction(event: {
  target: EventTarget | null;
  preventDefault: () => void;
}): void {
  if (event.target instanceof Element && event.target.closest('[data-slot="combobox-content"]')) {
    event.preventDefault();
  }
}
