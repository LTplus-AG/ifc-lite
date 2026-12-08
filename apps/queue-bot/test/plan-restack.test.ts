/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import { recordBuild } from '../src/core/memory.js';
import { step } from '../src/core/plan.js';
import { MAIN, REQUIRED, T0, admitted, batch, greenRun, job, memory, policy, pr, run, sha, world } from './helpers.js';

describe('restacking discarded batches', () => {
  const first = pr(1);
  const removed = pr(2);
  const third = pr(3);
  const fourth = pr(4);
  const lower = batch('b-0001', first);
  const invalidated = batch('b-0002', removed, { baseSha: lower.refSha! });
  const upper = batch('b-0003', third, { baseSha: invalidated.refSha! });
  const top = batch('b-0004', fourth, { baseSha: upper.refSha! });
  const queuePolicy = policy((p) => {
    p.batching.parallel = 4;
    p.batching.maxSize = 1;
  });

  it.each(['failure', 'push', 'label removal', 'readiness loss'] as const)(
    '%s preserves the unaffected lower batch and schedules the replacements in one tick',
    (cause) => {
      const changed = {
        failure: removed,
        push: { ...removed, headSha: sha('new-head'), draft: true },
        'label removal': { ...removed, labels: [] },
        'readiness loss': { ...removed, draft: true },
      }[cause];
      const runs = [
        greenRun(lower.refSha!, { runId: 1 }),
        ...(cause === 'failure'
          ? [run(invalidated.refSha!, [job(REQUIRED[0], 'failure')], { runId: 2 })]
          : []),
        greenRun(upper.refSha!, { runId: 3 }),
      ];
      const result = step(world({
        policy: queuePolicy,
        switches: { queueEnabled: true, grokKill: 'on' },
        prs: [first, changed, third, fourth],
        runs,
        memory: memory((m) => {
          for (const p of [first, removed, third, fourth]) admitted(m, p);
          m.batches = [lower, invalidated, upper, top];
          m.counters.batchSeq = 4;
        }),
      }));
      expect(result.actions.filter((a) => a.kind === 'cancelRuns').map((a) => a.batchId))
        .toEqual([invalidated.id, upper.id, top.id]);
      expect(result.memory.batches.map((b) => b.id)).toEqual([lower.id, 'b-0005', 'b-0006']);
      expect(result.actions.filter((a) => a.kind === 'buildBatch')).toMatchObject([
        { batchId: 'b-0005', base: lower.refSha, prs: [third.number] },
        { batchId: 'b-0006', afterBatchId: 'b-0005', prs: [fourth.number] },
      ]);
      expect(result.actions.filter((a) => a.kind === 'mergeEntry').map((a) => a.pr)).toEqual([first.number]);
    },
  );

  it('keeps an upper run when the discarded batch added no commit to its base', () => {
    const result = step(world({
      prs: [third],
      memory: memory((m) => {
        admitted(m, third);
        m.batches = [
          batch('b-0001', removed, { refSha: MAIN }),
          batch('b-0002', third, { baseSha: MAIN }),
        ];
      }),
    }));
    expect(result.memory.batches.map((b) => b.id)).toEqual(['b-0002']);
    expect(result.actions.filter((a) => a.kind === 'cancelRuns').map((a) => a.batchId)).toEqual(['b-0001']);
    expect(result.actions.some((a) => a.kind === 'buildBatch')).toBe(false);
  });

  it('requires green checks on the replacement SHA and merges with the replacement tree', () => {
    const discarded = batch('b-0001', removed);
    const old = batch('b-0002', third, { baseSha: discarded.refSha! });
    const oldRun = greenRun(old.refSha!);
    const state = world({
      policy: queuePolicy,
      prs: [third],
      runs: [oldRun],
      memory: memory((m) => {
        admitted(m, third);
        m.batches = [discarded, old];
        m.counters.batchSeq = 2;
      }),
    });
    const restacked = step(state);
    const newTip = sha('replacement-tip');
    const newTree = 'replacement-tree';
    const built = recordBuild(restacked.memory, 'b-0003', { ok: true, refSha: newTip, trees: [newTree], tipTree: newTree }, T0);
    expect(step({ ...state, memory: built }).actions.some((a) => a.kind === 'mergeEntry')).toBe(false);
    const green = step({ ...state, memory: built, runs: [oldRun, greenRun(newTip, { runId: 101 })] });
    expect(green.actions.filter((a) => a.kind === 'mergeEntry')).toMatchObject([
      { batchId: 'b-0003', pr: third.number, expectTree: newTree },
    ]);
  });
});
