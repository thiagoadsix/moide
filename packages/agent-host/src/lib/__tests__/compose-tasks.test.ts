import { describe, expect, it } from 'vitest';
import { composeFromTasks } from '../compose-tasks.js';

const CLEAN_TWO_FRONTS = `
### T1: Session manager work
**Where**: \`packages/agent-host/src/managers/session-manager.ts\`
**Depends on**: none

### T2: Backend driver
**Where**: \`packages/agent-host/src/backends/pty.ts\`
**Depends on**: none

### T3: Sidebar UI
**Where**: \`apps/desktop/src/components/Sidebar.tsx\`
**Depends on**: none

### T4: Terminal UI
**Where**: \`apps/desktop/src/components/Terminal.tsx\`
**Depends on**: none
`;

const SHARED_ROOT = `
### T1: Session manager
**Where**: \`packages/agent-host/src/managers/session-manager.ts\`
**Depends on**: T5

### T2: Backend driver
**Where**: \`packages/agent-host/src/backends/tmux.ts\`
**Depends on**: T5

### T3: Sidebar UI
**Where**: \`apps/desktop/src/components/Sidebar.tsx\`
**Depends on**: T5

### T4: Terminal UI
**Where**: \`apps/desktop/src/components/Terminal.tsx\`
**Depends on**: T5

### T5: Protocol schema
**Where**: \`packages/protocol/src/entities.ts\`
**Depends on**: none
`;

const ALL_ONE_AREA = `
### T1: Alpha
**Where**: \`packages/agent-host/src/a.ts\`
**Depends on**: none

### T2: Bravo
**Where**: \`packages/agent-host/src/b.ts\`
**Depends on**: none

### T3: Charlie
**Where**: \`packages/agent-host/src/c.ts\`
**Depends on**: none
`;

const DEPS_DRIVEN_ROOTS = `
### T3: Agent host core  [P]
**Where**: \`packages/agent-host/src/index.ts\`
**Depends on**: T1, T9

### T5: Desktop shell  [P]
**Where**: \`apps/desktop/src/App.tsx\`
**Depends on**: T1, T9

### T1: Protocol contract
**Where**: \`packages/protocol/src/entities.ts\`
**Depends on**: none

### T9: Shared config
**Where**: \`packages/config/src/index.ts\`
**Depends on**: none
`;

const ACCENTED_LABELS = `
### T1: Núcleo core
**Where**: \`packages/núcleo/src/index.ts\`
**Depends on**: none

### T2: Núcleo helpers
**Where**: \`packages/núcleo/src/helpers.ts\`
**Depends on**: none

### T3: Painel geral
**Where**: \`apps/painel geral/src/App.tsx\`
**Depends on**: none

### T4: Painel widgets
**Where**: \`apps/painel geral/src/Widgets.tsx\`
**Depends on**: none
`;

const FOUR_FRONTS = `
### T1: Agent host A
**Where**: \`packages/agent-host/src/a.ts\`
**Depends on**: none

### T2: Agent host B
**Where**: \`packages/agent-host/src/b.ts\`
**Depends on**: none

### T3: Agent host C
**Where**: \`packages/agent-host/src/c.ts\`
**Depends on**: none

### T4: Desktop A
**Where**: \`apps/desktop/src/A.tsx\`
**Depends on**: none

### T5: Desktop B
**Where**: \`apps/desktop/src/B.tsx\`
**Depends on**: none

### T6: Protocol only
**Where**: \`packages/protocol/src/entities.ts\`
**Depends on**: none

### T7: Adapters only
**Where**: \`packages/adapters/src/index.ts\`
**Depends on**: none
`;

const SINGLE_WHERE = `
### T1: Only one with a where
**Where**: \`packages/agent-host/src/a.ts\`
**Depends on**: none

### T2: No where line at all
**Depends on**: none

### T3: Where without any code token
**Where**: somewhere vague, no backticks
**Depends on**: none
`;

describe('composeFromTasks — clean split', () => {
  it('splits two disjoint ownership fronts into two workers', () => {
    const plan = composeFromTasks(CLEAN_TWO_FRONTS, 5);
    expect(plan).not.toBeNull();
    expect(plan?.source).toBe('deterministic');
    expect(plan?.workers).toHaveLength(2);

    const host = plan?.workers.find((w) => w.name === 'agent-host');
    const desktop = plan?.workers.find((w) => w.name === 'desktop');

    expect(host?.front).toBe('packages/agent-host');
    expect(host?.taskRefs).toEqual(['T1', 'T2']);
    expect(host?.ownedPaths).toBe(
      'packages/agent-host/src/managers/session-manager.ts packages/agent-host/src/backends/pty.ts',
    );
    expect(host?.rationale).toBe(
      'owns packages/agent-host (T1, T2); disjoint from other fronts',
    );

    expect(desktop?.front).toBe('apps/desktop');
    expect(desktop?.taskRefs).toEqual(['T3', 'T4']);
    expect(desktop?.ownedPaths).toBe(
      'apps/desktop/src/components/Sidebar.tsx apps/desktop/src/components/Terminal.tsx',
    );

    expect(plan?.reviewer).toContain('agent-host (T1, T2)');
    expect(plan?.reviewer).toContain('desktop (T3, T4)');
    expect(plan?.lead).toBe('Coordinate 2 fronts. Split work, serialize commits.');
  });
});

describe('composeFromTasks — shared root', () => {
  it('lifts a doubly-depended root to the lead, not a third worker', () => {
    const plan = composeFromTasks(SHARED_ROOT, 5);
    expect(plan).not.toBeNull();
    expect(plan?.workers).toHaveLength(2);

    const names = plan?.workers.map((w) => w.name).sort();
    expect(names).toEqual(['agent-host', 'desktop']);
    expect(plan?.workers.some((w) => w.front === 'packages/protocol')).toBe(false);
    expect(plan?.workers.some((w) => w.ownedPaths?.includes('protocol'))).toBe(false);

    expect(plan?.lead).toContain('You own shared roots:');
    expect(plan?.lead).toContain('packages/protocol/src/entities.ts');
  });
});

describe('composeFromTasks — confidence gate', () => {
  it('returns null when every task owns the same area', () => {
    expect(composeFromTasks(ALL_ONE_AREA, 5)).toBeNull();
  });

  it('returns null when fewer than two tasks carry parseable Where paths', () => {
    expect(composeFromTasks(SINGLE_WHERE, 5)).toBeNull();
  });
});

describe('composeFromTasks — parsing tolerance', () => {
  it('parses [P] headings and comma-separated deps that drive lead roots', () => {
    const plan = composeFromTasks(DEPS_DRIVEN_ROOTS, 4);
    expect(plan).not.toBeNull();
    expect(plan?.workers).toHaveLength(2);

    const names = plan?.workers.map((w) => w.name).sort();
    expect(names).toEqual(['agent-host', 'desktop']);

    expect(plan?.lead).toContain('packages/protocol/src/entities.ts');
    expect(plan?.lead).toContain('packages/config/src/index.ts');
  });

  it('slugs accented and spaced dominant labels into safe front names', () => {
    const plan = composeFromTasks(ACCENTED_LABELS, 5);
    expect(plan).not.toBeNull();
    expect(plan?.workers).toHaveLength(2);

    for (const worker of plan?.workers ?? []) {
      expect(worker.name).not.toMatch(/\s/);
      expect(worker.name).toMatch(/^[A-Za-z0-9._-]+$/);
    }
    expect(plan?.workers.some((w) => w.name === 'painel-geral')).toBe(true);
  });
});

describe('composeFromTasks — worker cap', () => {
  it('merges the two smallest fronts until maxWorkers is met', () => {
    const plan = composeFromTasks(FOUR_FRONTS, 2);
    expect(plan).not.toBeNull();
    expect(plan?.workers).toHaveLength(2);

    const merged = plan?.workers.find((w) => w.rationale?.startsWith('merged:'));
    const solo = plan?.workers.find((w) => !w.rationale?.startsWith('merged:'));

    expect(merged).toBeDefined();
    expect(merged?.taskRefs).toEqual(['T4', 'T5', 'T6', 'T7']);
    expect(solo?.taskRefs).toEqual(['T1', 'T2', 'T3']);
    expect(merged?.rationale).toContain('merged:');
  });
});
