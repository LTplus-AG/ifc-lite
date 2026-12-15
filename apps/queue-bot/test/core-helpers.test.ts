/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import { batchSize } from '../src/core/batching.js';
import { globToRegExp, matchesAny } from '../src/core/glob.js';
import { answerDecision, pauseQueue, recordBuild, recordMerge, resumeQueue, setPriority } from '../src/core/memory.js';
import { activePause } from '../src/core/world.js';
import { T0, batch, memory, outcomes, policy, pr, sha } from './helpers.js';

describe('batchSize', () => {
  const adaptive = policy((p) => { p.batching.minSize = 3; });
  it.each([
    ['above the threshold', 7, 13, 3],
    ['at the threshold', 6, 14, 3],
    ['unknown', 0, 4, 3],
    ['below the threshold', 5, 15, 5],
  ] as const)('caps batches when the failure rate is %s', (_rate, failed, merged, expected) => {
    const mem = memory((m) => { m.recentOutcomes = outcomes(merged, failed); });
    expect(batchSize(mem, adaptive)).toBe(expected);
  });

  it('returns one when max_size is one', () => {
    const single = policy((p) => { p.batching = { ...p.batching, maxSize: 1, minSize: 1 }; });
    expect(batchSize(memory(), single)).toBe(1);
  });
});

describe('glob', () => {
  it('matches ** across segments and * within one', () => {
    expect(matchesAny('tests/perf-ratchets/ceilings.json', ['tests/perf-ratchets/**'])).toBe(true);
    expect(matchesAny('tests/perf-ratchets/a/b/c.json', ['tests/perf-ratchets/**'])).toBe(true);
    expect(matchesAny('tests/perf-ratchets-old/x', ['tests/perf-ratchets/**'])).toBe(false);
    expect(matchesAny('tests/other/x', ['tests/perf-ratchets/**'])).toBe(false);
    expect(globToRegExp('src/*.ts').test('src/a.ts')).toBe(true);
    expect(globToRegExp('src/*.ts').test('src/a/b.ts')).toBe(false);
    expect(globToRegExp('**/x.json').test('x.json')).toBe(true);
    expect(globToRegExp('a.b?').test('a.bc')).toBe(true);
    expect(globToRegExp('a.b').test('axb')).toBe(false);
  });
});

describe('memory reducers', () => {
  const p1 = pr(1);

  it('recordBuild stores the tip and per-entry trees and starts testing', () => {
    const m = memory((x) => (x.batches = [batch('b-0001', p1, { status: 'building', refSha: null, testingSince: null, entries: [{ pr: 1, headSha: p1.headSha, tree: null, merged: false }] })]));
    const next = recordBuild(m, 'b-0001', { ok: true, refSha: sha('tip'), trees: ['t1'] }, T0);
    expect(next.batches[0]).toMatchObject({ status: 'testing', refSha: sha('tip'), testingSince: T0, entries: [{ tree: 't1' }] });
    expect(m.batches[0].refSha).toBeNull();
    expect(() => recordBuild(m, 'b-0001', { ok: true, refSha: sha('tip'), trees: [] }, T0)).toThrow(/trees/);
  });

  it('recordBuild records a conflict', () => {
    const m = memory((x) => (x.batches = [batch('b-0001', p1, { status: 'building', refSha: null })]));
    const next = recordBuild(m, 'b-0001', { ok: false, conflictPr: 1, detail: '409' }, T0);
    expect(next.batches[0].conflict).toEqual({ pr: 1, detail: '409' });
  });

  it('recordMerge moves main, remembers the equivalent tip and drops the batch', () => {
    const m = memory((x) => {
      x.batches = [batch('b-0001', p1)];
      x.lastCheck['1'] = { headSha: p1.headSha, status: 'testing', title: 't' };
    });
    const next = recordMerge(m, 'b-0001', 1, sha('main2'));
    expect(next.baseSha).toBe(sha('main2'));
    expect(next.baseEquivalent).toBe(sha('tip-b-0001'));
    expect(next.batches).toEqual([]);
    expect(next.lastCheck['1']).toBeUndefined();
  });

  it('manual and safety pauses are tracked apart and keep their first reason', () => {
    const safety = pauseQueue(memory(), { kind: 'safety', cause: 'tree-mismatch', reason: 'tree differs' }, T0);
    expect(safety.pause).toEqual({ manual: null, safety: { kind: 'safety', cause: 'tree-mismatch', reason: 'tree differs', since: T0 } });
    expect(activePause(safety)?.kind).toBe('safety');
    const both = pauseQueue(safety, { kind: 'manual', source: 'command', reason: 'freeze' }, T0 + 1);
    expect(both.pause.manual).toEqual({ kind: 'manual', source: 'command', reason: 'freeze', since: T0 + 1 });
    expect(activePause(both)?.kind).toBe('safety');
    const again = pauseQueue(both, { kind: 'safety', cause: 'merge-unknown', reason: 'later' }, T0 + 2);
    expect(again.pause.safety).toEqual(safety.pause.safety);
    expect(pauseQueue(both, { kind: 'manual', source: 'grok', reason: 'x' }, T0 + 3).pause.manual?.since).toBe(T0 + 1);
  });

  it('a manual resume lifts only the manual pause; the safety resume lifts safety and adopts main', () => {
    const both = memory((x) => {
      x.pause.manual = { kind: 'manual', source: 'command', reason: 'freeze', since: T0 };
      x.pause.safety = { kind: 'safety', cause: 'base-moved', reason: 'moved', since: T0 };
      x.baseEquivalent = sha('eq');
    });
    const manual = resumeQueue(both, { scope: 'manual' });
    expect(manual.pause).toEqual({ manual: null, safety: both.pause.safety });
    expect(manual.baseSha).toBe(both.baseSha);
    expect(activePause(manual)?.kind).toBe('safety');
    const safety = resumeQueue(both, { scope: 'safety', baseSha: sha('new') });
    expect(safety.pause).toEqual({ manual: both.pause.manual, safety: null });
    expect(safety.baseSha).toBe(sha('new'));
    expect(safety.baseEquivalent).toBeNull();
    expect(activePause(resumeQueue(safety, { scope: 'manual' }))).toBeNull();
  });

  it('priority overrides', () => {
    expect(setPriority(memory(), 5, 'high').priorities).toEqual({ '5': 'high' });
    expect(setPriority(setPriority(memory(), 5, 'high'), 5, 'normal').priorities).toEqual({});
  });

  it('answerDecision accepts in time and ignores late answers', () => {
    const m = memory((x) => {
      x.decisions = [{ id: 'd-1', hook: 'admit', subject: 1, headSha: null, requestedAt: T0, deadline: T0 + 100, default: 'admit', answer: null }];
    });
    expect(answerDecision(m, 'd-1', 'hold', T0 + 50)).toMatchObject({ accepted: true });
    expect(answerDecision(m, 'd-1', 'hold', T0 + 100)).toMatchObject({ accepted: false });
    expect(answerDecision(m, 'nope', 'hold', T0)).toMatchObject({ accepted: false });
    // No deadline is not a deadline at time 0: an answer is in time whenever it comes.
    const open = memory((x) => {
      x.decisions = [{ id: 'd-2', hook: 'admit_high_risk', subject: 1, headSha: null, requestedAt: T0, deadline: null, default: 'hold', answer: null }];
    });
    expect(answerDecision(open, 'd-2', 'admit', T0 + 86_400_000)).toMatchObject({ accepted: true });
  });
});
