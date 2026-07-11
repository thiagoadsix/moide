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
