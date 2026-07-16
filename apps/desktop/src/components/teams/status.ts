import type { SessionInfo } from '@moide/protocol';

/** Status by lightness and motion, never hue (DESIGN.md) — the shared dot
 * vocabulary for roster panels and the activity drawer; mirrors the sidebar's
 * `railToneClass` for a real element instead of a `before:` pseudo. */
export const dotToneClass = (running: boolean, activity?: SessionInfo['activity']) => {
  if (!running) return 'bg-dim';
  if (activity === 'idle') return 'bg-muted-foreground';
  if (activity === 'attention')
    return 'bg-foreground animate-[rail-pulse_1.2s_steps(2,end)_infinite] motion-reduce:animate-none';
  return 'bg-foreground animate-[rail-pulse_2.4s_ease-in-out_infinite] motion-reduce:animate-none';
};
