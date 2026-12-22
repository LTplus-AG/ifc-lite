/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A required name reports through check runs, commit statuses, or both.
 * ifc-lite's `CLA` is a commit status (set by `cla.yml` through
 * github-actions[bot]); its check runs named `CLA` are often only skipped.
 * Shape read live on #12207's head (2026-12-01): status `CLA` success, check
 * runs `CLA` one skipped and one success. The C-10 replay of 2026-11-24..12-01
 * found 102 of 276 merged heads where the status was the only green `CLA`.
 */

import { describe, expect, it } from 'vitest';

import { foldContexts } from '../../src/github/check-run-fold.js';
import { readiness } from '../../src/core/readiness.js';
import { combineSources, toPrState, type RawContext, type RawPr } from '../../src/github/read-world-query.js';
import { POLICY } from '../helpers.js';
import { headCommit, rawPr } from './github-fixture.js';

type Node = RawContext;

it('#14086 accepts only the fence-aware Actions commit status for a release', () => {
  const name = 'Version Packages freshness v2';
  const valid = { __typename: 'StatusContext', context: name, state: 'SUCCESS', description: 'Base ' + 'a'.repeat(40), creator: { __typename: 'Bot', login: 'github-actions', databaseId: 41898282 } } as const;
  expect(foldContexts([valid])[name]).toBe('success');
  expect(toPrState(withCla(valid)).releaseFreshnessBase).toBe('a'.repeat(40));
  for (const description of [null, 'Base aaaaaaa', 'Base ' + 'z'.repeat(40)]) {
    expect(toPrState(withCla({ ...valid, description })).releaseFreshnessBase).toBeNull();
  }
  expect(toPrState(withCla(valid, valid)).releaseFreshnessBase).toBeNull();
  for (const creator of [{ ...valid.creator, __typename: 'User' }, { ...valid.creator, databaseId: 1 }, { login: 'github-actions[bot]' }]) {
    expect(foldContexts([{ ...valid, creator }])[name]).toBe('failure');
  }
  expect(foldContexts([{ ...valid, context: 'Version Packages freshness' }])[name]).toBeUndefined();
  for (const conclusion of ['NEUTRAL', 'SUCCESS']) {
    expect(foldContexts([{ __typename: 'CheckRun', name, status: 'COMPLETED', conclusion }])[name]).toBeUndefined();
  }
  expect(foldContexts([{ ...valid, creator: null }])[name]).toBe('failure');
  expect(foldContexts([{ ...valid, creator: { login: 'other' } }])[name]).toBe('failure');
});

const run = (conclusion: string | null, status = 'COMPLETED'): Node => ({ __typename: 'CheckRun', name: 'CLA', status, conclusion });
const status = (state: string): Node => ({ __typename: 'StatusContext', context: 'CLA', state });

/** rawPr with every `CLA` context replaced by `cla`. */
function withCla(...cla: Node[]): RawPr {
  const pr = rawPr(1);
  const contexts = headCommit(pr).statusCheckRollup?.contexts;
  if (!contexts) throw new Error('fixture has no rollup');
  contexts.nodes = [...contexts.nodes.filter((n) => n !== null && !('name' in n && n.name === 'CLA') && !('context' in n && n.context === 'CLA')), ...cla];
  return pr;
}

const cases: Array<{ name: string; cla: Node[]; state: string; ready: boolean }> = [
  { name: 'status success only (no CLA check run at all)', cla: [status('SUCCESS')], state: 'success', ready: true },
  { name: 'status success + skipped check run', cla: [run('SKIPPED'), status('SUCCESS')], state: 'success', ready: true },
  { name: '#12207 live shape: status success + skipped and successful check runs', cla: [run('SKIPPED'), run('SUCCESS'), status('SUCCESS')], state: 'success', ready: true },
  { name: 'check run success only (the earlier duplicate-CLA fix)', cla: [run('SKIPPED'), run('SUCCESS')], state: 'success', ready: true },
  { name: 'status failure + check run success: red (conservative)', cla: [run('SUCCESS'), status('FAILURE')], state: 'failure', ready: false },
  { name: 'status error + skipped check run: red', cla: [run('SKIPPED'), status('ERROR')], state: 'failure', ready: false },
  { name: 'status success + failed check run: red', cla: [run('FAILURE'), status('SUCCESS')], state: 'failure', ready: false },
  { name: 'status pending + check run success: waits', cla: [run('SUCCESS'), status('PENDING')], state: 'pending', ready: false },
  { name: 'skipped check run only: not green', cla: [run('SKIPPED')], state: 'skipped', ready: false },
  { name: 'nothing at all: not green', cla: [], state: 'missing', ready: false },
];

describe('required checks read from check runs and commit statuses', () => {
  for (const c of cases) {
    it(c.name, () => {
      const pr = toPrState(withCla(...c.cla));
      expect(pr.checks.CLA ?? 'missing').toBe(c.state);
      const r = readiness(pr, POLICY);
      expect(r.ready).toBe(c.ready);
      if (!r.ready) expect(r.reason).toMatch(/^CLA /);
    });
  }

  it('a failing status is never pending and names the failure', () => {
    const r = readiness(toPrState(withCla(run('SUCCESS'), status('FAILURE'))), POLICY);
    expect(r).toMatchObject({ ready: false, rule: 'required-check', reason: 'CLA failed', pending: false });
  });

  it('combines the two sources: failure > pending > success > skipped > missing', () => {
    expect(combineSources(undefined, undefined)).toBe('missing');
    expect(combineSources('skipped', undefined)).toBe('skipped');
    expect(combineSources('skipped', 'success')).toBe('success');
    expect(combineSources(undefined, 'success')).toBe('success');
    expect(combineSources('success', 'pending')).toBe('pending');
    expect(combineSources('success', 'failure')).toBe('failure');
    expect(combineSources('failure', 'success')).toBe('failure');
  });
});
