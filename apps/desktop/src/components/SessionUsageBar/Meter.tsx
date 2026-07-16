import { cn } from '../../lib/utils';
import { ctxBarColor } from '../../lib/usage';

export function Meter({ pct, className }: { pct: number; className?: string }) {
  return (
    <span className={cn('inline-flex overflow-hidden rounded-full bg-muted', className)}>
      <span
        className={cn('h-full rounded-full transition-[width,background-color] duration-300', ctxBarColor(pct))}
        style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
      />
    </span>
  );
}
