/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #13708 review: an upper batch whose merges were all no-ops shares the lower batch's SHA, and the planner
// matches runs by SHA. When either tip's run listing fails, the other tip's listing must not stand in:
// a stale green run with no branch, or green runs on the lower ref alone, would let a red batch merge.

import { expect, it } from 'vitest';

import { recordBuild } from '../src/core/memory.js';
import { step } from '../src/core/plan.js';
import { executeAction, prepareActions } from '../src/github/apply.js';
import { readRuns } from '../src/github/read-runs.js';
import { API, REPO, harness } from './github/fake-github.js';
import { REQUIRED, T0, admitted, batch, memory, pr, world } from './helpers.js';

/** A lower testing batch and an upper batch built on it with only a no-op merge, so both tips are one SHA. */
async function sharedTip() {
  const { gh, client } = harness();
  const p1 = pr(1);
  const lower = batch('b-0001', p1);
  const tip = lower.refSha!;
  const p2 = pr(2, { headSha: tip });
  const upper = batch('b-0002', p2, { baseSha: tip, status: 'building', refSha: null });
  const before = memory((m) => {
    admitted(m, p1);
    admitted(m, p2);
    m.batches = [lower, upper];
    m.counters.batchSeq = 2;
  });
  const prs = [p1, p2];
  // Building the upper batch: its only merge is a no-op (204), so its tip is the lower tip.
  gh.on('GET', `${API}/git/commits/${tip}`, { status: 200, body: { sha: tip, tree: { sha: lower.entries[0].tree } } });
  gh.on('POST', `${API}/git/refs`, { status: 201 });
  gh.on('POST', `${API}/merges`, { status: 204 });
  gh.on('DELETE', /\/git\/refs\/heads\//, { status: 204 });
  const [build] = prepareActions([{ kind: 'buildBatch', batchId: upper.id, ref: upper.ref, base: tip, prs: [2] }], world({ prs, memory: before }), new Map(), before);
  const built = await executeAction(build, { client, repo: REPO, controlIssue: 0 });
  const effect = built.effects?.[0];
  if (effect?.kind !== 'build') throw new Error('expected a build effect');
  const after = recordBuild(before, upper.id, effect.result, T0);
  expect(after.batches.map((b) => b.refSha)).toEqual([tip, tip]);
  return { gh, client, prs, lower, tip, after };
}

it.each([false, true])('a newer red run on the lower batch prevents its merge, whether its run listing fails (%s) or not', async (listingFails) => {
  const { gh, client, prs, lower, tip, after } = await sharedTip();
  const runsPage = {
    status: 200,
    body: {
      workflow_runs: [
        { id: 32, head_sha: tip, head_branch: lower.ref, status: 'completed', run_attempt: 1 },
        { id: 31, head_sha: tip, head_branch: null, status: 'completed', run_attempt: 1 },
      ],
    },
  };
  // A failed lower listing spends the first try and all 3 retries; the upper listing then reads the page.
  gh.on('GET', `${API}/actions/runs`, ...(listingFails ? Array(4).fill({ status: 502 }) : []), runsPage);
  gh.on('GET', `${API}/actions/runs/31/attempts/1/jobs`, { status: 200, body: { jobs: REQUIRED.map((name) => ({ name, status: 'completed', conclusion: 'success' })) } });
  gh.on('GET', `${API}/actions/runs/32/attempts/1/jobs`, { status: 200, body: { jobs: [{ name: REQUIRED[0], status: 'completed', conclusion: 'failure' }] } });
  const runs = await readRuns(client, API, after, REQUIRED);
  // The upper listing was read, so its stale green run had the chance to stand in.
  expect(gh.calls('GET', `${API}/actions/runs/31/attempts/1/jobs`).length).toBeGreaterThan(0);
  expect(step(world({ prs, memory: after, runs })).actions.filter((a) => a.kind === 'mergeEntry')).toEqual([]);
});

it('a failed upper listing on the shared SHA holds the lower batch, though the lower lists only green runs', async () => {
  const { gh, client, prs, lower, tip, after } = await sharedTip();
  // The lower listing reads a green run; the upper listing fails on every try, so a red run on the upper ref may go unseen.
  const green = { status: 200, body: { workflow_runs: [{ id: 33, head_sha: tip, head_branch: lower.ref, status: 'completed', run_attempt: 1 }] } };
  gh.on('GET', `${API}/actions/runs`, green, ...Array(4).fill({ status: 502 }));
  gh.on('GET', `${API}/actions/runs/33/attempts/1/jobs`, { status: 200, body: { jobs: REQUIRED.map((name) => ({ name, status: 'completed', conclusion: 'success' })) } });
  const runs = await readRuns(client, API, after, REQUIRED);
  expect(step(world({ prs, memory: after, runs })).actions.filter((a) => a.kind === 'mergeEntry')).toEqual([]);
});
