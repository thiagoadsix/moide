import type { TourDefinition } from './types';

// Pure, DOM-free tour rules. Target presence is injected as a `hasTarget`
// predicate so this module never touches the DOM and stays trivially testable.
// The React provider (a later task) is a thin wrapper over these functions.

// A tour counts as completed once the persisted version is at or above the
// definition's current version. Bumping `def.version` re-offers the tour.
export function isTourCompleted(
  completedTours: Record<string, number>,
  def: TourDefinition,
): boolean {
  const seen = completedTours[def.id];
  return seen !== undefined && seen >= def.version;
}

// Return a NEW map recording this tour as completed at its current version.
// Never mutates the input.
export function markTourCompleted(
  completedTours: Record<string, number>,
  def: TourDefinition,
): Record<string, number> {
  return { ...completedTours, [def.id]: def.version };
}

// First step index at or after `from` (inclusive) whose target exists.
// Returns -1 when no visible step remains in [from, steps.length).
export function firstVisibleStepFrom(
  def: TourDefinition,
  from: number,
  hasTarget: (target: string) => boolean,
): number {
  for (let i = Math.max(0, from); i < def.steps.length; i++) {
    if (hasTarget(def.steps[i].target)) return i;
  }
  return -1;
}

// Last visible step index at or before `from` (inclusive), for Prev navigation.
// Returns -1 when no visible step exists in [0, from].
export function lastVisibleStepUpTo(
  def: TourDefinition,
  from: number,
  hasTarget: (target: string) => boolean,
): number {
  for (let i = Math.min(from, def.steps.length - 1); i >= 0; i--) {
    if (hasTarget(def.steps[i].target)) return i;
  }
  return -1;
}

// True when NO step's target exists — the provider ends such a tour as completed.
export function hasNoVisibleSteps(
  def: TourDefinition,
  hasTarget: (target: string) => boolean,
): boolean {
  return firstVisibleStepFrom(def, 0, hasTarget) === -1;
}
