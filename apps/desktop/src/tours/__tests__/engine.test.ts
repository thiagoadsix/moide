import { describe, it, expect } from 'vitest';
import type { TourDefinition, TourStep } from '../core/types';
import {
  isTourCompleted,
  markTourCompleted,
  firstVisibleStepFrom,
  lastVisibleStepUpTo,
  hasNoVisibleSteps,
} from '../core/engine';

// Minimal step factory — only `target` matters for the engine's visibility logic.
function step(target: string): TourStep {
  return { target, titleKey: `${target}.title`, bodyKey: `${target}.body` };
}

// Build a fixture tour with the given id/version and one step per target.
function tour(id: string, version: number, targets: string[]): TourDefinition {
  return {
    id,
    version,
    nameKey: `${id}.name`,
    descriptionKey: `${id}.desc`,
    steps: targets.map(step),
  };
}

// A hasTarget predicate that only reports the listed targets as present.
function only(...present: string[]) {
  const set = new Set(present);
  return (target: string) => set.has(target);
}

describe('isTourCompleted', () => {
  it('returns true when the persisted version equals the definition version', () => {
    const def = tour('welcome', 2, ['a']);
    expect(isTourCompleted({ welcome: 2 }, def)).toBe(true);
  });

  it('returns true when the persisted version is greater than the definition version', () => {
    const def = tour('welcome', 2, ['a']);
    expect(isTourCompleted({ welcome: 3 }, def)).toBe(true);
  });

  it('returns false when the persisted version is less than the definition version', () => {
    const def = tour('welcome', 3, ['a']);
    expect(isTourCompleted({ welcome: 2 }, def)).toBe(false);
  });

  it('returns false when the tour id is absent from the map', () => {
    const def = tour('welcome', 1, ['a']);
    expect(isTourCompleted({}, def)).toBe(false);
    expect(isTourCompleted({ other: 5 }, def)).toBe(false);
  });
});

describe('markTourCompleted', () => {
  it('returns a new map with id -> version and does not mutate the input', () => {
    const def = tour('welcome', 4, ['a']);
    const input = { other: 1 };
    const result = markTourCompleted(input, def);

    expect(result).toEqual({ other: 1, welcome: 4 });
    // Input must be untouched (no mutation).
    expect(input).toEqual({ other: 1 });
    expect(result).not.toBe(input);
  });

  it('overwrites an existing lower version for the same id', () => {
    const def = tour('welcome', 5, ['a']);
    const input = { welcome: 2 };
    const result = markTourCompleted(input, def);

    expect(result.welcome).toBe(5);
    expect(input.welcome).toBe(2);
  });
});

describe('firstVisibleStepFrom', () => {
  it('skips a missing middle target and returns the next visible step (TOUR-01 AC5)', () => {
    const def = tour('t', 1, ['a', 'b', 'c']);
    // Start at index 1 (b), but b is missing while c is present.
    expect(firstVisibleStepFrom(def, 1, only('a', 'c'))).toBe(2);
  });

  it('returns `from` itself when that step is visible', () => {
    const def = tour('t', 1, ['a', 'b', 'c']);
    expect(firstVisibleStepFrom(def, 1, only('b'))).toBe(1);
  });

  it('returns -1 when all targets from `from` onward are missing', () => {
    const def = tour('t', 1, ['a', 'b', 'c']);
    expect(firstVisibleStepFrom(def, 1, only('a'))).toBe(-1);
  });
});

describe('lastVisibleStepUpTo', () => {
  it('skips missing targets going backward and returns the nearest visible <= from', () => {
    const def = tour('t', 1, ['a', 'b', 'c']);
    // from = 2 (c) missing, b missing, a present -> 0.
    expect(lastVisibleStepUpTo(def, 2, only('a'))).toBe(0);
  });

  it('returns `from` itself when that step is visible', () => {
    const def = tour('t', 1, ['a', 'b', 'c']);
    expect(lastVisibleStepUpTo(def, 2, only('c'))).toBe(2);
  });

  it('returns -1 when no target in [0, from] exists', () => {
    const def = tour('t', 1, ['a', 'b', 'c']);
    expect(lastVisibleStepUpTo(def, 2, only('never'))).toBe(-1);
  });
});

describe('hasNoVisibleSteps', () => {
  it('returns true when every step target is missing', () => {
    const def = tour('t', 1, ['a', 'b', 'c']);
    expect(hasNoVisibleSteps(def, only())).toBe(true);
  });

  it('returns false when at least one step target is present', () => {
    const def = tour('t', 1, ['a', 'b', 'c']);
    expect(hasNoVisibleSteps(def, only('b'))).toBe(false);
  });
});
