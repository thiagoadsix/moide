import { describe, expect, it } from 'vitest';
import { builtinRoleTemplates, resolveRoleTemplate } from '@moide/protocol';

describe('resolveRoleTemplate — precedence', () => {
  it('prefers a non-blank per-team override over global and built-in', () => {
    expect(resolveRoleTemplate('worker', { worker: 'TEAM' }, { worker: 'GLOBAL' })).toBe('TEAM');
  });

  it('falls back to a non-blank global when per-team is undefined', () => {
    expect(resolveRoleTemplate('worker', undefined, { worker: 'GLOBAL' })).toBe('GLOBAL');
  });

  it('falls back to a non-blank global when per-team is an empty bag', () => {
    expect(resolveRoleTemplate('worker', {}, { worker: 'GLOBAL' })).toBe('GLOBAL');
  });

  it('falls back to the built-in when both per-team and global are absent', () => {
    expect(resolveRoleTemplate('lead')).toBe(builtinRoleTemplates.lead);
  });
});

describe('resolveRoleTemplate — blank tiers fall through', () => {
  it('treats whitespace-only per-team and global as blank and uses the built-in', () => {
    expect(resolveRoleTemplate('lead', { lead: '   ' }, { lead: '\n\t' })).toBe(
      builtinRoleTemplates.lead,
    );
  });

  it('skips a whitespace-only per-team but keeps a non-blank global', () => {
    expect(resolveRoleTemplate('reviewer', { reviewer: '  ' }, { reviewer: 'G' })).toBe('G');
  });
});

describe('resolveRoleTemplate — fidelity', () => {
  it('returns the chosen value verbatim without trimming padding', () => {
    expect(resolveRoleTemplate('lead', { lead: '  # lead\n' })).toBe('  # lead\n');
  });
});

describe('resolveRoleTemplate — per-role independence', () => {
  it('resolves each role from its own key, not a sibling role in the same bag', () => {
    expect(resolveRoleTemplate('lead', { lead: 'L' })).toBe('L');
    expect(resolveRoleTemplate('worker', { lead: 'L' })).toBe(builtinRoleTemplates.worker);
  });
});
