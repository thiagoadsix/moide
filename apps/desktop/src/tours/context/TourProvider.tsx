import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { TourActions, TourDefinition } from '../core/types';
import {
  firstVisibleStepFrom,
  hasNoVisibleSteps,
  isTourCompleted,
  lastVisibleStepUpTo,
} from '../core/engine';

// Thin React wrapper over the pure tour engine. All navigation rules live in
// `engine.ts`; this provider only holds the active-tour state, injects DOM
// target detection, and runs each step's optional `before` side effect.
// The tour registry is injected by App so the engine/provider never import
// tour content.

interface TourProviderProps {
  // Registry injected by App (engine/provider never import content).
  tours: TourDefinition[];
  completedTours: Record<string, number>;
  // App persists via settings.
  onComplete: (tourId: string, version: number) => void;
  actions: TourActions;
  children: ReactNode;
}

interface TourContextValue {
  activeTour: TourDefinition | null;
  // Index into activeTour.steps.
  stepIndex: number;
  // Passthrough for the overlay if needed.
  actions: TourActions;
  start: (tourId: string) => void;
  next: () => void;
  prev: () => void;
  skip: () => void;
  // Mark a tour completed WITHOUT running it (e.g. "Pular" on the welcome
  // dialog, or dismissing a contextual offer).
  dismiss: (tourId: string) => void;
  isCompleted: (tourId: string) => boolean;
}

// A target is present when a matching `data-tour` element exists in the DOM.
// CSS.escape guards against selector-breaking characters in the target value.
function hasTarget(target: string): boolean {
  return (
    typeof document !== 'undefined' &&
    !!document.querySelector(`[data-tour="${CSS.escape(target)}"]`)
  );
}

const TourContext = createContext<TourContextValue | null>(null);

export function TourProvider({
  tours,
  completedTours,
  onComplete,
  actions,
  children,
}: TourProviderProps) {
  const [activeTour, setActiveTour] = useState<TourDefinition | null>(null);
  const [stepIndex, setStepIndex] = useState(0);

  // Run a step's optional `before` side effect, tolerating both sync throws
  // and rejected promises — the overlay re-queries the DOM on an interval, so
  // exact timing of these effects isn't critical.
  const runBefore = useCallback(
    async (def: TourDefinition, index: number) => {
      try {
        await def.steps[index].before?.(actions);
      } catch {
        // Swallow: a failed `before` just means we advance as if the target
        // were missing; the caller has already picked a visible step.
      }
    },
    [actions],
  );

  const isCompleted = useCallback(
    (tourId: string): boolean => {
      const def = tours.find((t) => t.id === tourId);
      return def ? isTourCompleted(completedTours, def) : false;
    },
    [tours, completedTours],
  );

  const start = useCallback(
    (tourId: string) => {
      const def = tours.find((t) => t.id === tourId);
      if (!def) return;
      // No visible steps: mark completed instead of opening an empty tour
      // (avoids a retrigger loop).
      if (hasNoVisibleSteps(def, hasTarget)) {
        onComplete(def.id, def.version);
        return;
      }
      const index = firstVisibleStepFrom(def, 0, hasTarget);
      setActiveTour(def);
      setStepIndex(index);
      void runBefore(def, index);
    },
    [tours, onComplete, runBefore],
  );

  const next = useCallback(() => {
    if (!activeTour) return;
    const index = firstVisibleStepFrom(activeTour, stepIndex + 1, hasTarget);
    if (index === -1) {
      // No further visible step: the tour is finished.
      activeTour.onEnd?.(actions);
      onComplete(activeTour.id, activeTour.version);
      setActiveTour(null);
      setStepIndex(0);
      return;
    }
    setStepIndex(index);
    void runBefore(activeTour, index);
  }, [activeTour, stepIndex, onComplete, runBefore, actions]);

  const prev = useCallback(() => {
    if (!activeTour) return;
    const index = lastVisibleStepUpTo(activeTour, stepIndex - 1, hasTarget);
    // No earlier visible step: stay on the current one.
    if (index === -1) return;
    setStepIndex(index);
    void runBefore(activeTour, index);
  }, [activeTour, stepIndex, runBefore]);

  const skip = useCallback(() => {
    if (!activeTour) return;
    // Skip marks the tour completed (spec TOUR-01 AC4).
    activeTour.onEnd?.(actions);
    onComplete(activeTour.id, activeTour.version);
    setActiveTour(null);
    setStepIndex(0);
  }, [activeTour, onComplete, actions]);

  const dismiss = useCallback(
    (tourId: string) => {
      const def = tours.find((t) => t.id === tourId);
      if (def) onComplete(def.id, def.version);
    },
    [tours, onComplete],
  );

  const value = useMemo<TourContextValue>(
    () => ({ activeTour, stepIndex, actions, start, next, prev, skip, dismiss, isCompleted }),
    [activeTour, stepIndex, actions, start, next, prev, skip, dismiss, isCompleted],
  );

  return <TourContext.Provider value={value}>{children}</TourContext.Provider>;
}

export function useTour(): TourContextValue {
  const ctx = useContext(TourContext);
  if (!ctx) throw new Error('useTour must be used within TourProvider');
  return ctx;
}
