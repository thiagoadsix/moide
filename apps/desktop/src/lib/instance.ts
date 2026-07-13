/**
 * Per-instance dev identity — a short tag and an accent color so two moIDE
 * windows launched from different git worktrees are distinguishable at a
 * glance (tinted logo + a tag pill in the title bar).
 *
 * Values are injected as Vite env vars by `scripts/dev-instance.sh`, which
 * derives them from the current git branch. Both are empty in a normal build
 * or when launched directly with `pnpm tauri dev`, in which case the plain
 * brand mark renders with no marker.
 */
export const INSTANCE_TAG = (import.meta.env.VITE_MOIDE_INSTANCE_TAG ?? '').trim();
export const INSTANCE_COLOR = (import.meta.env.VITE_MOIDE_INSTANCE_COLOR ?? '').trim();

/** True when this window represents an isolated, labeled dev instance. */
export const hasInstanceIdentity = INSTANCE_TAG !== '' || INSTANCE_COLOR !== '';
