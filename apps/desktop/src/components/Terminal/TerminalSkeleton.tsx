import { Skeleton } from '../ui/skeleton';

/** Placeholder shown over the terminal while a session attaches — a few
 * pulsing, staggered lines that read as "content loading" without pretending
 * to be real output. `bg-card` (one step lighter than the terminal's
 * `bg-muted`) keeps the bars visible against the dark background. */
export function TerminalSkeleton() {
  const widths = [46, 72, 34, 61, 52, 40, 66];
  return (
    <div
      className="pointer-events-none absolute inset-0 flex flex-col gap-2.5 bg-muted px-3 py-2.5"
      aria-hidden
    >
      {widths.map((w, i) => (
        <Skeleton
          key={i}
          className="h-3 flex-none rounded bg-card"
          style={{ width: `${w}%`, animationDelay: `${i * 90}ms` }}
        />
      ))}
    </div>
  );
}
