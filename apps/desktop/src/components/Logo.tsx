interface LogoProps {
  className?: string;
  /** When set, tints the badge with this instance accent color instead of the
   * theme foreground — used to tell git-worktree dev instances apart at a
   * glance. Injected by scripts/dev-instance.sh; unset in a normal build. */
  color?: string;
}

/** The moIDE brand mark — a rounded-square badge with a smaller rounded
 * square set into its center (matching `src-tauri/icons`). Reproduced as a
 * two-tone inline SVG rather than a downscaled PNG so it stays crisp at
 * title-bar size, and it adapts to the active theme: the badge takes the
 * foreground color while the inner square takes the page background, so it
 * reads as cut out of the badge — showing the bar behind it — and always
 * contrasts, whether the app is in dark or light mode. */
export function Logo({ className, color }: LogoProps) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <rect
        x="2"
        y="2"
        width="20"
        height="20"
        rx="5.5"
        className={color ? undefined : 'fill-foreground'}
        style={color ? { fill: color } : undefined}
      />
      <rect x="8.5" y="8.5" width="7" height="7" rx="2" className="fill-background" />
    </svg>
  );
}
