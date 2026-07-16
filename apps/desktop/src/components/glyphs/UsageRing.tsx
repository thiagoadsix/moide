import { ctxTextColor } from '../../lib/usage';
import { cn } from '../../lib/utils';

/** Tiny donut showing context-used %, colored by threshold — compact enough for
 * a sidebar list row. Track + value are separate arcs; each carries its own
 * text color so `currentColor` resolves per-arc. */
export function UsageRing({ pct, size = 14, className }: { pct: number; size?: number; className?: string }) {
  const stroke = 2;
  const r = size / 2 - stroke / 2 - 0.5;
  const circ = 2 * Math.PI * r;
  const on = (Math.max(0, Math.min(100, pct)) / 100) * circ;
  const c = size / 2;
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className={cn('flex-none', className)}
      role="img"
      aria-label={`${pct}%`}
    >
      <circle cx={c} cy={c} r={r} fill="none" strokeWidth={stroke} stroke="currentColor" className="text-border" />
      <circle
        cx={c}
        cy={c}
        r={r}
        fill="none"
        strokeWidth={stroke}
        stroke="currentColor"
        strokeLinecap="round"
        strokeDasharray={`${on} ${circ - on}`}
        transform={`rotate(-90 ${c} ${c})`}
        className={cn('transition-[stroke-dasharray] duration-300', ctxTextColor(pct))}
      />
    </svg>
  );
}
