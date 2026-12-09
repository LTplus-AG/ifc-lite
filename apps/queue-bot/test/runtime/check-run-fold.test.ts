/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import { checkRunState } from '../../src/github/check-run-fold.js';
import { toPrState } from '../../src/github/read-world-query.js';
import { rawPr } from './github-fixture.js';

// Check-context folding (src/github/check-run-fold.ts), driven through
// toPrState so the fixture's full rollup is folded as the reader does.
describe('check-run folding', () => {
  it('folds duplicate check contexts to the worst state', () => {
    const pr = rawPr(1);
    pr.head.nodes[0].commit.statusCheckRollup?.contexts.nodes.push(
      { __typename: 'CheckRun', name: 'CLA', status: 'COMPLETED', conclusion: 'FAILURE' },
      { __typename: 'CheckRun', name: 'PR review signal', status: 'IN_PROGRESS', conclusion: null },
    );
    const s = toPrState(pr);
    expect(s.checks.CLA).toBe('failure');
    expect(s.checks['PR review signal']).toBe('pending');
  });

  it('a skipped duplicate never hides a success: CLA reports SKIPPED and SUCCESS on every ifc-lite head', () => {
    // Read live from ifc-lite PR heads (2026-12-01): two CLA check runs, one
    // SKIPPED and one SUCCESS. GitHub's required-check rule passes this; so must we.
    const pr = rawPr(1);
    const nodes = pr.head.nodes[0].commit.statusCheckRollup?.contexts.nodes ?? [];
    nodes.unshift({ __typename: 'CheckRun', name: 'CLA', status: 'COMPLETED', conclusion: 'SKIPPED' });
    expect(toPrState(pr).checks.CLA).toBe('success');
    const onlySkipped = rawPr(2);
    const n2 = onlySkipped.head.nodes[0].commit.statusCheckRollup?.contexts.nodes ?? [];
    n2.splice(0, 1, { __typename: 'CheckRun', name: 'CLA', status: 'COMPLETED', conclusion: 'SKIPPED' });
    // Skipped alone is not green: readiness reports it as not reported.
    expect(toPrState(onlySkipped).checks.CLA).toBe('skipped');
  });

  it('reads a check run with a conclusion as finished even when GitHub left it IN_PROGRESS (#12410)', () => {
    // Live on ifc-lite 2026-12-04, GraphQL and REST alike: CLA check run at
    // 0c0bcd2 with status in_progress, conclusion success, completed_at set.
    // Mergify and the main ruleset took it as green; the shadow bot showed
    // "Waiting: CLA pending" until Mergify merged the PR.
    expect(checkRunState('IN_PROGRESS', 'SUCCESS')).toBe('success');
    expect(checkRunState('IN_PROGRESS', 'FAILURE')).toBe('failure');
    expect(checkRunState('IN_PROGRESS', null)).toBe('pending');
    const pr = rawPr(1);
    const nodes = pr.head.nodes[0].commit.statusCheckRollup?.contexts.nodes ?? [];
    nodes.splice(0, 1, { __typename: 'CheckRun', name: 'CLA', status: 'IN_PROGRESS', conclusion: 'SUCCESS' });
    nodes.push({ __typename: 'StatusContext', context: 'CLA', state: 'SUCCESS' });
    expect(toPrState(pr).checks.CLA).toBe('success');
  });

  it('drops a cancelled check run that a newer run of the same name replaced (#12441)', () => {
    // Live on ifc-lite 2026-12-04, head fc5c32c: `PR review signal` started
    // 23:33:29 and was cancelled by concurrency; the run started 23:35:43 passed.
    const pr = rawPr(1);
    const nodes = pr.head.nodes[0].commit.statusCheckRollup?.contexts.nodes ?? [];
    nodes.splice(1, 1,
      { __typename: 'CheckRun', name: 'PR review signal', status: 'COMPLETED', conclusion: 'CANCELLED', startedAt: '2026-12-03T23:33:29Z' },
      { __typename: 'CheckRun', name: 'PR review signal', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: '2026-12-03T23:35:43Z' },
    );
    expect(toPrState(pr).checks['PR review signal']).toBe('success');
  });

  it('keeps a cancelled check run that nothing newer replaced, and never lets a cancel hide a newer failure', () => {
    const alone = rawPr(1);
    const a = alone.head.nodes[0].commit.statusCheckRollup?.contexts.nodes ?? [];
    a.splice(1, 1, { __typename: 'CheckRun', name: 'PR review signal', status: 'COMPLETED', conclusion: 'CANCELLED', startedAt: '2026-12-03T23:33:29Z' });
    expect(toPrState(alone).checks['PR review signal']).toBe('failure');

    // The green run is OLDER than the cancelled one: the cancel stands.
    const older = rawPr(2);
    const o = older.head.nodes[0].commit.statusCheckRollup?.contexts.nodes ?? [];
    o.splice(1, 1,
      { __typename: 'CheckRun', name: 'PR review signal', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: '2026-12-03T23:30:00Z' },
      { __typename: 'CheckRun', name: 'PR review signal', status: 'COMPLETED', conclusion: 'CANCELLED', startedAt: '2026-12-03T23:33:29Z' },
    );
    expect(toPrState(older).checks['PR review signal']).toBe('failure');

    // The newer run is still queued (no start time yet; its higher id proves it newer): wait for it.
    const queued = rawPr(3);
    const q = queued.head.nodes[0].commit.statusCheckRollup?.contexts.nodes ?? [];
    q.splice(1, 1,
      { __typename: 'CheckRun', name: 'PR review signal', status: 'COMPLETED', conclusion: 'CANCELLED', databaseId: 100, startedAt: '2026-12-03T23:33:29Z' },
      { __typename: 'CheckRun', name: 'PR review signal', status: 'QUEUED', conclusion: null, databaseId: 101, startedAt: null },
    );
    expect(toPrState(queued).checks['PR review signal']).toBe('pending');
    // Without ids a queued run's missing start proves nothing: the cancel stands.
    const noIds = rawPr(5);
    const ni = noIds.head.nodes[0].commit.statusCheckRollup?.contexts.nodes ?? [];
    ni.splice(1, 1,
      { __typename: 'CheckRun', name: 'PR review signal', status: 'COMPLETED', conclusion: 'CANCELLED', startedAt: '2026-12-03T23:33:29Z' },
      { __typename: 'CheckRun', name: 'PR review signal', status: 'QUEUED', conclusion: null, startedAt: null },
    );
    expect(toPrState(noIds).checks['PR review signal']).toBe('failure');

    // A newer failure is still a failure.
    const failed = rawPr(4);
    const f = failed.head.nodes[0].commit.statusCheckRollup?.contexts.nodes ?? [];
    f.splice(1, 1,
      { __typename: 'CheckRun', name: 'PR review signal', status: 'COMPLETED', conclusion: 'CANCELLED', startedAt: '2026-12-03T23:33:29Z' },
      { __typename: 'CheckRun', name: 'PR review signal', status: 'COMPLETED', conclusion: 'FAILURE', startedAt: '2026-12-03T23:35:43Z' },
    );
    expect(toPrState(failed).checks['PR review signal']).toBe('failure');
  });

  it('two cancelled runs never drop each other, so a green status cannot paper over them (review r4801616140)', () => {
    // Same name, same start: under the old ">=" rule each superseded the other,
    // both vanished, and the green CLA commit status reported success.
    const pr = rawPr(1);
    const nodes = pr.head.nodes[0].commit.statusCheckRollup?.contexts.nodes ?? [];
    nodes.splice(0, 1,
      { __typename: 'CheckRun', name: 'CLA', status: 'COMPLETED', conclusion: 'CANCELLED', startedAt: '2026-12-03T23:33:29Z' },
      { __typename: 'CheckRun', name: 'CLA', status: 'COMPLETED', conclusion: 'CANCELLED', startedAt: '2026-12-03T23:33:29Z' },
    );
    nodes.push({ __typename: 'StatusContext', context: 'CLA', state: 'SUCCESS' });
    expect(toPrState(pr).checks.CLA).toBe('failure');

    // A newer cancelled run does not replace an older cancelled one either.
    const later = rawPr(2);
    const l = later.head.nodes[0].commit.statusCheckRollup?.contexts.nodes ?? [];
    l.splice(1, 1,
      { __typename: 'CheckRun', name: 'PR review signal', status: 'COMPLETED', conclusion: 'CANCELLED', startedAt: '2026-12-03T23:33:29Z' },
      { __typename: 'CheckRun', name: 'PR review signal', status: 'COMPLETED', conclusion: 'CANCELLED', startedAt: '2026-12-03T23:35:43Z' },
    );
    expect(toPrState(later).checks['PR review signal']).toBe('failure');

    // A green run that started at the same instant is not "newer": the cancel stands, in either order.
    for (const order of [0, 1]) {
      const tie = rawPr(3 + order);
      const t = tie.head.nodes[0].commit.statusCheckRollup?.contexts.nodes ?? [];
      const runs = [
        { __typename: 'CheckRun' as const, name: 'PR review signal', status: 'COMPLETED', conclusion: 'CANCELLED', startedAt: '2026-12-03T23:33:29Z' },
        { __typename: 'CheckRun' as const, name: 'PR review signal', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: '2026-12-03T23:33:29Z' },
      ];
      t.splice(1, 1, ...(order ? runs.reverse() : runs));
      expect(toPrState(tie).checks['PR review signal']).toBe('failure');
    }
  });

  it('a run cancelled before it started is not superseded by an older success (review r4801734224)', () => {
    // Queued, then cancelled without starting: startedAt is null. The older
    // green run must not count as newer than a missing time.
    const noIds = rawPr(1);
    const a = noIds.head.nodes[0].commit.statusCheckRollup?.contexts.nodes ?? [];
    a.splice(1, 1,
      { __typename: 'CheckRun', name: 'PR review signal', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: '2026-12-03T23:30:00Z', completedAt: '2026-12-03T23:31:00Z' },
      { __typename: 'CheckRun', name: 'PR review signal', status: 'COMPLETED', conclusion: 'CANCELLED', startedAt: null, completedAt: null },
    );
    expect(toPrState(noIds).checks['PR review signal']).toBe('failure');

    // With ids, creation order decides: the cancelled run (higher id) is the newer one.
    const ids = rawPr(2);
    const b = ids.head.nodes[0].commit.statusCheckRollup?.contexts.nodes ?? [];
    b.splice(1, 1,
      { __typename: 'CheckRun', name: 'PR review signal', status: 'COMPLETED', conclusion: 'SUCCESS', databaseId: 10, startedAt: '2026-12-03T23:30:00Z' },
      { __typename: 'CheckRun', name: 'PR review signal', status: 'COMPLETED', conclusion: 'CANCELLED', databaseId: 11, startedAt: null, completedAt: '2026-12-03T23:32:00Z' },
    );
    expect(toPrState(ids).checks['PR review signal']).toBe('failure');

    // completedAt stands in for a missing startedAt: a later green run still replaces it.
    const later = rawPr(3);
    const c = later.head.nodes[0].commit.statusCheckRollup?.contexts.nodes ?? [];
    c.splice(1, 1,
      { __typename: 'CheckRun', name: 'PR review signal', status: 'COMPLETED', conclusion: 'CANCELLED', startedAt: null, completedAt: '2026-12-03T23:32:00Z' },
      { __typename: 'CheckRun', name: 'PR review signal', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: '2026-12-03T23:35:43Z' },
    );
    expect(toPrState(later).checks['PR review signal']).toBe('success');

    // Tie on completedAt: not provably newer, the cancel stands.
    const tie = rawPr(4);
    const d = tie.head.nodes[0].commit.statusCheckRollup?.contexts.nodes ?? [];
    d.splice(1, 1,
      { __typename: 'CheckRun', name: 'PR review signal', status: 'COMPLETED', conclusion: 'CANCELLED', startedAt: null, completedAt: '2026-12-03T23:32:00Z' },
      { __typename: 'CheckRun', name: 'PR review signal', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: null, completedAt: '2026-12-03T23:32:00Z' },
    );
    expect(toPrState(tie).checks['PR review signal']).toBe('failure');
  });

  it('maps check-run conclusions', () => {
    expect(checkRunState('COMPLETED', 'NEUTRAL')).toBe('success');
    expect(checkRunState('COMPLETED', 'SKIPPED')).toBe('skipped');
    expect(checkRunState('COMPLETED', 'STARTUP_FAILURE')).toBe('failure');
    expect(checkRunState('QUEUED', null)).toBe('pending');
  });
});
