import { describe, expect, it } from 'vitest';
import { parseSuggestion, TeamSuggestError } from './team-suggest.js';

const worker = (n: number) => ({ name: `worker-${n}`, front: `does task ${n}` });

describe('parseSuggestion', () => {
  it('parses a clean JSON object', () => {
    const result = parseSuggestion(
      JSON.stringify({ workers: [worker(1), worker(2)], lead: 'brief', reviewer: 'check' }),
    );
    expect(result.workers).toHaveLength(2);
    expect(result.lead).toBe('brief');
    expect(result.reviewer).toBe('check');
  });

  it('drops a malformed worker entry instead of failing the whole suggestion', () => {
    const result = parseSuggestion(
      JSON.stringify({
        workers: [worker(1), worker(2), worker(3), worker(4), { role: 'stray' }],
        lead: 'brief',
        reviewer: 'check',
      }),
    );
    expect(result.workers).toHaveLength(4);
    expect(result.workers.map((w) => w.name)).toEqual([
      'worker-1',
      'worker-2',
      'worker-3',
      'worker-4',
    ]);
  });

  it('extracts the first balanced object out of surrounding prose with braces', () => {
    const json = JSON.stringify({ workers: [worker(1)], lead: 'go', reviewer: 'verify' });
    const result = parseSuggestion(`Here is the plan:\n${json}\nNote: {braces} in prose.`);
    expect(result.workers).toHaveLength(1);
    expect(result.lead).toBe('go');
  });

  it('reads a fenced ```json block', () => {
    const json = JSON.stringify({ workers: [worker(1)], lead: 'go', reviewer: 'verify' });
    const result = parseSuggestion('```json\n' + json + '\n```');
    expect(result.workers).toHaveLength(1);
  });

  it('ignores braces inside string values while balancing', () => {
    const json = JSON.stringify({
      workers: [{ name: 'w', front: 'own {app}/{page}.tsx' }],
      lead: 'l',
      reviewer: 'r',
    });
    const result = parseSuggestion(`${json} trailing prose }`);
    expect(result.workers[0].front).toBe('own {app}/{page}.tsx');
  });

  it('defaults missing lead/reviewer to empty strings', () => {
    const result = parseSuggestion(JSON.stringify({ workers: [worker(1)] }));
    expect(result.lead).toBe('');
    expect(result.reviewer).toBe('');
  });

  it('caps salvaged workers at 6', () => {
    const result = parseSuggestion(
      JSON.stringify({ workers: [1, 2, 3, 4, 5, 6, 7, 8].map(worker), lead: 'l', reviewer: 'r' }),
    );
    expect(result.workers).toHaveLength(6);
  });

  it('throws a typed error when no worker survives', () => {
    const attempt = () =>
      parseSuggestion(JSON.stringify({ workers: [{ nope: 1 }], lead: 'l', reviewer: 'r' }));
    expect(attempt).toThrowError(TeamSuggestError);
    expect(attempt).toThrowError(/no valid worker entries/);
  });

  it('throws a typed error on syntactically broken JSON', () => {
    const attempt = () => parseSuggestion('{"workers": [{"name": "a" "front": "b"}]}');
    expect(attempt).toThrowError(TeamSuggestError);
  });

  it('throws a typed error when the reply carries no JSON at all', () => {
    expect(() => parseSuggestion('sorry, I cannot do that')).toThrowError(TeamSuggestError);
  });

  it('round-trips a worker ownedPaths field', () => {
    const result = parseSuggestion(
      JSON.stringify({
        workers: [{ name: 'host', front: 'own the daemon', ownedPaths: 'packages/agent-host/**' }],
        lead: 'l',
        reviewer: 'r',
      }),
    );
    expect(result.workers[0].ownedPaths).toBe('packages/agent-host/**');
  });

  it('tolerates a mistyped ownedPaths, keeping the worker with ownedPaths undefined', () => {
    const result = parseSuggestion(
      JSON.stringify({
        workers: [{ name: 'host', front: 'own the daemon', ownedPaths: 42 }],
        lead: 'l',
        reviewer: 'r',
      }),
    );
    expect(result.workers).toHaveLength(1);
    expect(result.workers[0].ownedPaths).toBeUndefined();
  });

  it('caps salvaged workers at an explicit maxWorkers', () => {
    const result = parseSuggestion(
      JSON.stringify({ workers: [1, 2, 3, 4].map(worker), lead: 'l', reviewer: 'r' }),
      2,
    );
    expect(result.workers).toHaveLength(2);
  });

  it('tags the parsed suggestion source as planner', () => {
    const result = parseSuggestion(JSON.stringify({ workers: [worker(1)], lead: 'l', reviewer: 'r' }));
    expect(result.source).toBe('planner');
  });
});
