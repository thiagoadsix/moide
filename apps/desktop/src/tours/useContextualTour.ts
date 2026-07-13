import { useEffect, useRef } from 'react';
import { useTour } from './TourProvider';

/**
 * Offers a feature-area tour exactly once, and only when the feature area is
 * actually usable. The `enabled` flag is the caller's promise that the tour's
 * targets exist right now — without it, starting a tour whose targets are
 * absent makes the engine immediately mark it completed (empty tour), burning
 * the one chance to ever show it.
 *
 * Onboarding wins: a contextual tour never pre-empts or collides with the
 * first-run onboarding flow, and never starts while another tour is active.
 */
export function useContextualTour(tourId: string, enabled: boolean): void {
  const { activeTour, start, isCompleted } = useTour();
  // Latched once we fire, so deps churn (activeTour flipping, etc.) can never
  // start the same contextual tour a second time.
  const fired = useRef(false);

  useEffect(() => {
    if (fired.current) return;
    if (!enabled) return;
    if (activeTour != null) return;
    // Onboarding must finish before any contextual tour may run.
    if (!isCompleted('onboarding')) return;
    if (isCompleted(tourId)) return;
    fired.current = true;
    start(tourId);
  }, [enabled, tourId, activeTour, isCompleted, start]);
}
