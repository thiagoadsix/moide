import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n/I18nProvider';
import { useTour } from '../context/TourProvider';

// Padding drawn around the highlighted target, in px.
const SPOTLIGHT_PADDING = 8;
// Gap between the spotlight and the popover, in px.
const POPOVER_GAP = 12;
// Popover width used for viewport clamping, in px.
const POPOVER_WIDTH = 320;
// How often we re-measure the target while a tour is active, in ms.
const POLL_INTERVAL = 200;
// Margin kept between the popover and the viewport edges, in px.
const VIEWPORT_MARGIN = 8;

// Locate the current step's target element via its data-tour attribute.
// CSS.escape guards against selector-breaking characters in the target value.
function findTarget(target: string): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  return document.querySelector<HTMLElement>(`[data-tour="${CSS.escape(target)}"]`);
}

export function TourOverlay() {
  const { activeTour, stepIndex, next, prev, skip } = useTour();
  const { t } = useI18n();
  const [rect, setRect] = useState<DOMRect | null>(null);

  const step = activeTour ? activeTour.steps[stepIndex] : null;
  const target = step?.target ?? null;

  // Re-measure the target's bounding rect. Kept in a callback so the polling
  // interval and the resize/scroll listeners all share one implementation.
  const measure = useCallback(() => {
    if (!target) {
      setRect(null);
      return;
    }
    const el = findTarget(target);
    setRect(el ? el.getBoundingClientRect() : null);
  }, [target]);

  // Measure synchronously before paint so the spotlight lands on the target
  // without a visible one-frame flash on step changes.
  useLayoutEffect(() => {
    measure();
  }, [measure]);

  useEffect(() => {
    if (!target) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') skip();
    };

    window.addEventListener('resize', measure);
    // Capture scrolls from nested scroll containers, not just the window.
    window.addEventListener('scroll', measure, true);
    window.addEventListener('keydown', onKeyDown);
    // Follow layout shifts (panels opening, fonts loading) while active.
    const interval = window.setInterval(measure, POLL_INTERVAL);

    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
      window.removeEventListener('keydown', onKeyDown);
      window.clearInterval(interval);
    };
  }, [target, measure, skip]);

  // Nothing to show: no active tour, no current step, or target not in the DOM
  // yet (the provider is responsible for skipping missing-target steps).
  if (!activeTour || !step || !rect) return null;

  const spotlight = {
    top: rect.top - SPOTLIGHT_PADDING,
    left: rect.left - SPOTLIGHT_PADDING,
    width: rect.width + SPOTLIGHT_PADDING * 2,
    height: rect.height + SPOTLIGHT_PADDING * 2,
  };

  const popoverPosition = computePopoverPosition(rect, step.placement ?? 'auto');

  return (
    <div data-tour-overlay className="pointer-events-none fixed inset-0 z-[100]">
      {/* Spotlight: the huge box-shadow dims everything except this cutout. */}
      <div
        className="absolute rounded-lg"
        style={{
          top: spotlight.top,
          left: spotlight.left,
          width: spotlight.width,
          height: spotlight.height,
          boxShadow: '0 0 0 100vmax rgba(0,0,0,0.5)',
        }}
      />

      {/* Popover: re-enable pointer events so its buttons are clickable. */}
      <div
        role="dialog"
        aria-modal="false"
        className={cn(
          'pointer-events-auto absolute flex flex-col gap-3 rounded-lg border border-border',
          'bg-background p-4 text-foreground shadow-lg',
        )}
        style={{
          top: popoverPosition.top,
          left: popoverPosition.left,
          width: POPOVER_WIDTH,
          maxWidth: `calc(100vw - ${VIEWPORT_MARGIN * 2}px)`,
        }}
      >
        <div className="flex flex-col gap-1">
          <h2 className="text-sm font-semibold">{t(step.titleKey)}</h2>
          <p className="text-sm text-muted-foreground">{t(step.bodyKey)}</p>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground tabular-nums">
            {t('tour.control.stepCounter', {
              current: stepIndex + 1,
              total: activeTour.steps.length,
            })}
          </span>
          <div className="flex items-center gap-1.5">
            <Button variant="ghost" size="sm" onClick={skip}>
              {t('tour.control.skip')}
            </Button>
            <Button variant="outline" size="sm" onClick={prev}>
              {t('tour.control.prev')}
            </Button>
            <Button variant="default" size="sm" onClick={next}>
              {t('tour.control.next')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

// Compute a viewport-clamped top-left for the popover given the target rect
// and the requested placement. 'auto' prefers below, then above, then falls
// back to below when neither side has enough room.
function computePopoverPosition(
  rect: DOMRect,
  placement: 'top' | 'bottom' | 'left' | 'right' | 'auto',
): { top: number; left: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  // Approximate popover height for vertical clamping; exact height varies with
  // content, so we keep a generous estimate and clamp against it.
  const estimatedHeight = 160;

  let resolved = placement;
  if (resolved === 'auto') {
    const spaceBelow = vh - rect.bottom;
    const spaceAbove = rect.top;
    resolved = spaceBelow >= estimatedHeight || spaceBelow >= spaceAbove ? 'bottom' : 'top';
  }

  let top: number;
  let left: number;

  switch (resolved) {
    case 'top':
      top = rect.top - estimatedHeight - POPOVER_GAP;
      left = rect.left + rect.width / 2 - POPOVER_WIDTH / 2;
      break;
    case 'left':
      top = rect.top + rect.height / 2 - estimatedHeight / 2;
      left = rect.left - POPOVER_WIDTH - POPOVER_GAP;
      break;
    case 'right':
      top = rect.top + rect.height / 2 - estimatedHeight / 2;
      left = rect.right + POPOVER_GAP;
      break;
    case 'bottom':
    default:
      top = rect.bottom + POPOVER_GAP;
      left = rect.left + rect.width / 2 - POPOVER_WIDTH / 2;
      break;
  }

  // Clamp within the viewport so the popover never renders off-screen.
  const maxLeft = vw - POPOVER_WIDTH - VIEWPORT_MARGIN;
  const maxTop = vh - estimatedHeight - VIEWPORT_MARGIN;
  left = Math.max(VIEWPORT_MARGIN, Math.min(left, Math.max(VIEWPORT_MARGIN, maxLeft)));
  top = Math.max(VIEWPORT_MARGIN, Math.min(top, Math.max(VIEWPORT_MARGIN, maxTop)));

  return { top, left };
}
