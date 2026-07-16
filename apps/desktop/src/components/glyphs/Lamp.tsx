import { cn } from '../../lib/utils';

interface LampProps {
  status: 'running' | 'exited';
  className?: string;
}

/** Status dot — pulses while running via the `lamp-pulse` keyframes defined
 * in styles.css (Tailwind utilities can reference a @keyframes name but
 * can't define one). */
export function Lamp({ status, className }: LampProps) {
  return (
    <span
      aria-hidden
      className={cn(
        'mr-2 inline-block size-[9px] flex-none rounded-[2px] align-baseline transition-[background-color,box-shadow] duration-200 ease-out motion-reduce:animate-none',
        status === 'running'
          ? 'animate-[lamp-pulse_2.4s_ease-in-out_infinite] bg-foreground shadow-[0_0_6px_1px_color-mix(in_srgb,var(--text)_40%,transparent)]'
          : 'bg-dim',
        className,
      )}
    />
  );
}
