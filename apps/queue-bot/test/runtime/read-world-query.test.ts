/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import {
  CONTEXTS_PAGE_QUERY,
  buildWorldQuery,
  checkRunState,
  foldMergeable,
  grokCommits,
  grokMarker,
  headAtComment,
  headPushedAt,
  isBotComment,
  isQueueCommand,
  toPrState,
  workflowApproval,
} from '../../src/github/read-world-query.js';
import { rawPr } from './github-fixture.js';

describe('PR mapping', () => {
  it('maps a ready PR', () => {
    const s = toPrState(rawPr(7));
    expect(s).toMatchObject({
      number: 7,
      headRef: 'feat/7',
      headRepoIsFork: false,
      draft: false,
      labels: ['queue'],
      mergeable: 'blocked',
      unresolvedThreads: 0,
      reviewPostedAtHead: true,
      changesFiles: ['packages/x/src/a.ts'],
    });
    expect(s.checks).toEqual({ CLA: 'success', 'PR review signal': 'success', 'Review posted': 'success', 'PR viewer selection': 'success' });
  });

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

  it('asks GitHub for check-run start times in both context queries', () => {
    expect(buildWorldQuery({ labels: ['queue'], extraPrs: [], controlIssue: 0, firstPage: true, pageSize: 5 })).toContain('... on CheckRun { databaseId name status conclusion startedAt completedAt }');
    expect(CONTEXTS_PAGE_QUERY).toContain('... on CheckRun { databaseId name status conclusion startedAt completedAt }');
  });

  it('binds Review posted to the current head only', () => {
    const pr = rawPr(1);
    expect(toPrState(pr).reviewPostedAtHead).toBe(true);
    const failed = rawPr(2);
    const n = failed.head.nodes[0].commit.statusCheckRollup?.contexts.nodes ?? [];
    n.splice(2, 1, { __typename: 'CheckRun', name: 'Review posted', status: 'COMPLETED', conclusion: 'FAILURE' });
    expect(toPrState(failed).reviewPostedAtHead).toBe(false);
  });

  it('ignores a rollup that belongs to an older head', () => {
    const pr = rawPr(1);
    pr.head.nodes[0].commit.oid = 'old'.padEnd(40, '0');
    expect(toPrState(pr).checks).toEqual({});
    expect(toPrState(pr).reviewPostedAtHead).toBe(false);
  });

  it('counts a truncated, all-resolved thread page as one unresolved thread (fail closed)', () => {
    const pr = rawPr(1, { reviewThreads: { pageInfo: { hasNextPage: true }, nodes: [{ isResolved: true }] } });
    expect(toPrState(pr).unresolvedThreads).toBe(1);
    const open = rawPr(1, { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [{ isResolved: false }, { isResolved: false }] } });
    expect(toPrState(open).unresolvedThreads).toBe(2);
  });

  it('folds mergeability', () => {
    expect(foldMergeable('CONFLICTING', 'BLOCKED')).toBe('dirty');
    expect(foldMergeable('MERGEABLE', 'DIRTY')).toBe('dirty');
    expect(foldMergeable('MERGEABLE', 'BEHIND')).toBe('clean');
    expect(foldMergeable('MERGEABLE', 'UNSTABLE')).toBe('clean');
    expect(foldMergeable('UNKNOWN', 'UNKNOWN')).toBe('unknown');
    expect(foldMergeable('MERGEABLE', 'DRAFT')).toBe('clean');
  });

  it('maps check-run conclusions', () => {
    expect(checkRunState('COMPLETED', 'NEUTRAL')).toBe('success');
    expect(checkRunState('COMPLETED', 'SKIPPED')).toBe('skipped');
    expect(checkRunState('COMPLETED', 'STARTUP_FAILURE')).toBe('failure');
    expect(checkRunState('QUEUED', null)).toBe('pending');
  });
});

describe('markers and commands', () => {
  it('reads the grok-bot-run marker and trailer', () => {
    expect(grokMarker('/queue hold\n<!-- grok-bot-run: run-42 -->')).toBe('run-42');
    expect(grokMarker('/queue hold')).toBeNull();
    const pr = rawPr(3, {
      commits: {
        nodes: [
          { commit: { oid: 'a'.repeat(40), message: 'fix: x\n\nGrok-Bot-Run: r-1\nGrok-Bot-Finding: thread 12', committedDate: '2026-12-01T09:00:00Z' } },
          { commit: { oid: 'b'.repeat(40), message: 'fix: y' } },
        ],
      },
    });
    expect(grokCommits(pr)).toEqual([{ sha: 'a'.repeat(40), at: Date.parse('2026-12-01T09:00:00Z'), grokRun: 'r-1', finding: 'thread 12' }]);
    expect(toPrState(pr).grokCommits).toHaveLength(1);
  });

  it('recognises /queue only at the start of a line', () => {
    expect(isQueueCommand('/queue hold')).toBe(true);
    expect(isQueueCommand('thanks\n  /queue release')).toBe(true);
    expect(isQueueCommand('see the /queue docs')).toBe(false);
    expect(isQueueCommand('/queued')).toBe(false);
  });
});

describe('workflow approval and comment heads', () => {
  const comment = (id: number, body: string, at: string, login = 'louistrue', typename = 'User') => ({ databaseId: id, body, createdAt: at, author: { login, __typename: typename } });

  it('binds the latest /queue approve-workflows to the head only when it came after that head was pushed', () => {
    // The fixture head was pushed (first check suite) at 10:00.
    const after = rawPr(4, { comments: { nodes: [comment(1, '/queue approve-workflows', '2026-12-01T10:05:00Z')] } });
    expect(workflowApproval(after, 0)).toEqual({ by: 'louistrue', atHeadSha: after.headRefOid, grokRun: null });
    const before = rawPr(4, { comments: { nodes: [comment(1, '/queue approve-workflows', '2026-12-01T09:55:00Z')] } });
    expect(workflowApproval(before, 0)?.atHeadSha).toBe('');
  });

  it('binds no approval written before the reader saw the PR at this head, even after its oldest suite', () => {
    // The head commit's suite dates from 10:00 (pushed elsewhere first); the PR moved to it at 12:00.
    const pr = rawPr(4, { comments: { nodes: [comment(1, '/queue approve-workflows', '2026-12-01T11:00:00Z')] } });
    const seenAt = Date.parse('2026-12-01T12:00:30Z');
    expect(workflowApproval(pr, seenAt)?.atHeadSha).toBe('');
    expect(headAtComment(pr, Date.parse('2026-12-01T11:00:00Z'), seenAt)).toBeNull();
    expect(headAtComment(pr, Date.parse('2026-12-01T12:05:00Z'), seenAt)).toBe(pr.headRefOid);
    // Without a reader time (the default) nothing binds.
    expect(toPrState(pr).workflowApproval?.atHeadSha).toBe('');
  });

  it('keeps the Grok marker so readiness can refuse a marked approval', () => {
    const pr = rawPr(4, { comments: { nodes: [comment(1, '/queue approve-workflows\n<!-- grok-bot-run: r-9 -->', '2026-12-01T10:05:00Z')] } });
    expect(workflowApproval(pr, 0)?.grokRun).toBe('r-9');
  });

  it('cannot tell the head without a check suite (fail closed)', () => {
    const pr = rawPr(4);
    pr.head.nodes[0].commit.checkSuites = { nodes: [] };
    expect(headPushedAt(pr)).toBeNull();
    expect(headAtComment(pr, Date.parse('2026-12-02T00:00:00Z'), 0)).toBeNull();
  });

  it('ignores bot comments and the queue bot\'s own replies', () => {
    expect(isBotComment(comment(1, '/queue approve-workflows', '2026-12-01T10:05:00Z', 'some-app', 'Bot'))).toBe(true);
    expect(isBotComment(comment(1, '<!-- queue-bot -->\n> /queue hold', '2026-12-01T10:05:00Z'))).toBe(true);
    const pr = rawPr(4, { comments: { nodes: [comment(1, '/queue approve-workflows', '2026-12-01T10:05:00Z', 'some-app', 'Bot')] } });
    expect(workflowApproval(pr, 0)).toBeNull();
  });
});

describe('buildWorldQuery', () => {
  it('fetches batch PRs and the control issue on the first page only', () => {
    const first = buildWorldQuery({ labels: ['queue', 'mergify-trial'], extraPrs: [12, 15], controlIssue: 9, firstPage: true, pageSize: 25 });
    expect(first).toContain('labels: ["queue", "mergify-trial"]');
    expect(first).toContain('pr12: pullRequest(number: 12)');
    expect(first).toContain('control: issue(number: 9)');
    const next = buildWorldQuery({ labels: ['queue'], extraPrs: [12], controlIssue: 9, firstPage: false, pageSize: 25 });
    expect(next).not.toContain('pr12:');
    expect(next).not.toContain('control:');
  });

  it('refuses labels and numbers that could alter the query', () => {
    expect(() => buildWorldQuery({ labels: ['a"] } x'], extraPrs: [], controlIssue: 0, firstPage: true, pageSize: 1 })).toThrow(/cannot be queried/);
    expect(() => buildWorldQuery({ labels: ['queue'], extraPrs: [-1], controlIssue: 0, firstPage: true, pageSize: 1 })).toThrow(/invalid PR number/);
  });
});
