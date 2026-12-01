/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import { globToRegExp, matchesAny } from '../src/core/glob.js';
import { answerDecision, pauseQueue, recordBuild, recordMerge, resumeQueue, setPriority } from '../src/core/memory.js';
import { T0, batch, memory, pr, sha } from './helpers.js';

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

  it('pause, resume and priority', () => {
    const paused = pauseQueue(memory(), 'tree-mismatch', 'tree differs', T0);
    expect(paused.paused).toEqual({ kind: 'tree-mismatch', reason: 'tree differs', since: T0 });
    expect(pauseQueue(paused, 'manual', 'later', T0 + 1).paused?.kind).toBe('tree-mismatch');
    const resumed = resumeQueue(paused, sha('new'));
    expect(resumed.paused).toBeNull();
    expect(resumed.baseSha).toBe(sha('new'));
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
  });
});
