import type { SessionInfo } from '@moide/protocol';
import { cn } from '../../lib/utils';

export const fieldClass = 'flex items-center gap-1.5';
/** Passed to `ui/input`'s `Input` — overrides its default `h-8`/`rounded-lg`/
 * `bg-transparent` (twMerge resolves the conflicts) down to this file's
 * denser look. `dark:bg-muted`/`dark:border-border` are repeated explicitly
 * (not just relying on the plain, unprefixed classes) because `Input` ships
 * its own `dark:bg-input/30`, and without an equally-specific `dark:`
 * override here that would win over the plain `bg-muted` in dark mode. */
export const fieldInputClass =
  'h-auto w-full min-w-0 flex-1 rounded-sm border border-border bg-muted px-[9px] py-[7px] text-[12.5px] text-foreground placeholder:text-dim disabled:cursor-not-allowed disabled:opacity-[0.55] dark:border-border dark:bg-muted';
export const fieldBrowseBtnClass =
  'flex size-[30px] flex-none cursor-pointer items-center justify-center rounded-sm border border-border bg-muted text-muted-foreground transition-colors duration-[120ms] ease hover:bg-card hover:text-foreground dark:hover:bg-card dark:bg-muted';
export const navItemBase =
  'flex w-full cursor-pointer items-center gap-2 rounded-sm border border-transparent bg-transparent px-2 py-[7px] text-left text-[13px] font-medium text-foreground disabled:cursor-not-allowed disabled:opacity-40 enabled:hover:bg-sidebar-accent';
export const navItemLabelClass = 'min-w-0 flex-1 truncate';
const rowXBase =
  'cursor-pointer rounded-[4px] border-0 bg-transparent px-[5px] py-0.5 text-[15px] leading-none text-muted-foreground hover:bg-border hover:text-foreground dark:hover:bg-border';
/** Default: hidden until the row it lives in (`group/row`) is hovered, or
 * the row is already selected — `isSelected` is a plain prop, not a CSS
 * selector, since selection state is already tracked in React state. */
export const rowXClass = (isSelected: boolean) =>
  cn(rowXBase, isSelected ? 'opacity-100' : 'opacity-0 group-hover/row:opacity-100');
/** Project-header actions are always visible — never hover-gated. */
export const rowXAlwaysVisibleClass = cn(rowXBase, 'opacity-100');
export const hintClass = 'mx-1 mt-1 text-[11.5px] leading-[1.45] text-muted-foreground';
/** The actual clickable content (branch/session name) — deliberately
 * heavier than the chrome around it (nav labels, badges, hints) so the
 * thing you'd actually click is what draws the eye first. */
export const sessionTitleClass =
  'min-w-0 flex-1 truncate text-[13px] font-medium text-foreground';
export const workspaceBadgeClass =
  'flex-none rounded-[4px] bg-card px-1 py-px font-mono text-[10px] text-muted-foreground';
export const chevronClass = (collapsed: boolean) =>
  cn(
    'size-3.5 flex-none transition-[transform,color] duration-150 ease',
    collapsed ? '-rotate-180 text-dim' : '-rotate-90 text-foreground',
  );
export const dialogErrorBannerClass =
  'm-0 block break-words rounded-sm border border-destructive/40 bg-destructive/10 px-[9px] py-[7px] text-xs leading-[1.45] font-medium text-destructive';
/** Liveness tone for a session rail (OBS-07) — status by lightness and
 * motion, never hue (DESIGN.md): working keeps the bright pulse, idle holds
 * a static Ash step above the Soot of exited, attention blinks hard (steps).
 * Absent `activity` (pty, or no output yet) keeps the plain running pulse. */
export const railToneClass = (running: boolean, activity?: SessionInfo['activity']) => {
  if (!running) return 'before:bg-dim';
  if (activity === 'idle') return 'before:bg-muted-foreground';
  if (activity === 'attention')
    return 'before:bg-foreground before:animate-[rail-pulse_1.2s_steps(2,end)_infinite] before:motion-reduce:animate-none';
  return 'before:bg-foreground before:animate-[rail-pulse_2.4s_ease-in-out_infinite] before:motion-reduce:animate-none';
};
/** Left-edge liveness rail shared by branch and session rows — replaces the
 * old inline `Lamp` square. Positioned absolutely so it never shifts the
 * row's text column; the host row must be `relative`. */
export const railClass = (running: boolean, activity?: SessionInfo['activity']) =>
  cn(
    'relative before:absolute before:left-[3px] before:top-1.5 before:bottom-1.5 before:w-0.5 before:rounded-full before:content-[\'\']',
    railToneClass(running, activity),
  );
