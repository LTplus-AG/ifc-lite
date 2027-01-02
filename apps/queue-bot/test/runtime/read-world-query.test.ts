/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import {
  CONTEXTS_PAGE_QUERY,
  buildWorldQuery,
  foldMergeable,
  grokCommits,
  grokMarker,
  headAtComment,
  headPushedAt,
  isBotComment,
  isQueueCommand,
  toPrState,
  workflowApproval,
  type RawPr,
} from '../../src/github/read-world-query.js';
import { byCreation } from '../../src/github/null-nodes.js';
import { headCommit, rawPr } from './github-fixture.js';

describe('PR mapping', () => {
  it('maps a ready PR', () => {
    const s = toPrState(rawPr(7));
    expect(s).toMatchObject({
      number: 7,
      baseRef: 'main',
      headRef: 'feat/7',
      headRepoIsFork: false,
      draft: false,
      labels: ['queue'],
      mergeable: 'blocked',
      unresolvedThreads: 0,
      reviewPostedAtHead: true,
      changesFiles: ['packages/x/src/a.ts'],
    });
    expect(toPrState(rawPr(7, { baseRefName: 'release/v2' })).baseRef).toBe('release/v2');
    expect(s.checks).toEqual({ CLA: 'success', 'PR review signal': 'success', 'Review posted': 'success', 'PR viewer selection': 'success' });
  });

  it('asks GitHub for check-run start times in both context queries', () => {
    const q = buildWorldQuery({ labels: ['queue'], extraPrs: [], controlIssue: 0, firstPage: true, pageSize: 5 });
    expect(q).toContain('... on CheckRun { databaseId name status conclusion startedAt completedAt }');
    expect(q).toContain('reviewDecision');
    expect(q).toContain('stack { id }');
    expect(CONTEXTS_PAGE_QUERY).toContain('... on CheckRun { databaseId name status conclusion startedAt completedAt }');
  });

  it('maps CHANGES_REQUESTED reviewDecision to changesRequested without flagging clean verdicts', () => {
    expect(toPrState(rawPr(1, { reviewDecision: 'CHANGES_REQUESTED' })).changesRequested).toBe(true);
    for (const reviewDecision of ['APPROVED', 'REVIEW_REQUIRED', null, undefined] as const) {
      expect(toPrState(rawPr(1, { reviewDecision })).changesRequested).toBeUndefined();
    }
  });

  it('maps non-null GraphQL stack to inGitHubStack without flagging standalone PRs', () => {
    expect(toPrState(rawPr(1, { stack: { id: 'PRS_kwDOQ3UF-84AWY7y' } })).inGitHubStack).toBe(true);
    for (const stack of [null, undefined] as const) {
      expect(toPrState(rawPr(1, { stack })).inGitHubStack).toBeUndefined();
    }
  });

  it('binds Review posted to the current head only', () => {
    const pr = rawPr(1);
    expect(toPrState(pr).reviewPostedAtHead).toBe(true);
    const failed = rawPr(2);
    const n = headCommit(failed).statusCheckRollup?.contexts.nodes ?? [];
    n.splice(2, 1, { __typename: 'CheckRun', name: 'Review posted', status: 'COMPLETED', conclusion: 'FAILURE' });
    expect(toPrState(failed).reviewPostedAtHead).toBe(false);
  });

  it('ignores a rollup that belongs to an older head', () => {
    const pr = rawPr(1);
    headCommit(pr).oid = 'old'.padEnd(40, '0');
    expect(toPrState(pr).checks).toEqual({});
    expect(toPrState(pr).reviewPostedAtHead).toBe(false);
  });

  it('marks a truncated all-resolved page pending without inventing an open thread', () => {
    const pr = rawPr(1, { reviewThreads: { totalCount: 2, pageInfo: { hasNextPage: true, endCursor: 'a' }, nodes: [{ id: 'a', isResolved: true }] } });
    expect(toPrState(pr)).toMatchObject({ unresolvedThreads: 0, reviewThreadsIncomplete: true });
    const open = rawPr(1, { reviewThreads: { totalCount: 2, pageInfo: { hasNextPage: false, endCursor: 'b' }, nodes: [{ id: 'a', isResolved: false }, { id: 'b', isResolved: false }] } });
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

  it('skips a null commit node or a node without a commit instead of failing the tick (#13681)', () => {
    const grok = { commit: { oid: 'a'.repeat(40), message: 'fix: x\n\nGrok-Bot-Run: r-1', committedDate: '2026-12-01T09:00:00Z' } };
    const pr = rawPr(3, { commits: { nodes: [null, { commit: null }, grok] } });
    expect(grokCommits(pr).map((c) => c.sha)).toEqual(['a'.repeat(40)]);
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
    expect(workflowApproval(after, 0)).toEqual({ by: 'louistrue', atHeadSha: after.headRefOid, grokRun: null, commentId: 1 });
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
    headCommit(pr).checkSuites = { nodes: [] };
    expect(headPushedAt(pr)).toBeNull();
    expect(headAtComment(pr, Date.parse('2026-12-02T00:00:00Z'), 0)).toBeNull();
  });

  it('skips a null check suite: the earliest readable suite dates the head (#13700)', () => {
    const pr = rawPr(4);
    headCommit(pr).checkSuites = { nodes: [null, { createdAt: '2026-12-01T10:00:00Z' }] };
    expect(headPushedAt(pr)).toBe(Date.parse('2026-12-01T10:00:00Z'));
  });

  it('binds no approval when a comment is null: it may be a newer approval that blocks (#13700)', () => {
    const approval = comment(1, '/queue approve-workflows', '2026-12-01T10:05:00Z');
    expect(workflowApproval(rawPr(4, { comments: { nodes: [approval] } }), 0)?.commentId).toBe(1);
    expect(workflowApproval(rawPr(4, { comments: { nodes: [approval, null] } }), 0)).toBeNull();
  });

  it('binds the latest approval when the only null comes before it, so a fresh approval clears a stuck null (#13724)', () => {
    const approval = comment(1, '/queue approve-workflows', '2026-12-01T10:05:00Z');
    expect(workflowApproval(rawPr(4, { comments: { nodes: [null, approval] } }), 0)?.commentId).toBe(1);
    expect(workflowApproval(rawPr(4, { comments: { nodes: [null, approval, null] } }), 0)).toBeNull();
  });

  it('takes the latest approval by time then id, whatever order GitHub lists them in (#13768 review)', () => {
    const at = '2026-12-01T10:05:00Z';
    const marked = comment(5, '/queue approve-workflows\n<!-- grok-bot-run: run-1 -->', at);
    const nodes = [marked, comment(4, '/queue approve-workflows', at)];
    expect(workflowApproval(rawPr(4, { comments: { nodes } }), 0)).toMatchObject({ commentId: 5, grokRun: 'run-1' });
    expect(workflowApproval(rawPr(4, { comments: { nodes: [marked, null, comment(4, '/queue approve-workflows', at)] } }), 0)).toBeNull();
    // Out of creation order, a null listed before the latest approval may still be newer: nothing binds.
    expect(workflowApproval(rawPr(4, { comments: { nodes: [null, comment(5, '/queue approve-workflows', at), comment(4, 'chatter', at)] } }), 0)).toBeNull();
    expect(workflowApproval(rawPr(4, { comments: { nodes: [null, comment(4, 'chatter', at), comment(5, '/queue approve-workflows', at)] } }), 0)?.commentId).toBe(5);
  });

  it('binds no approval while a comment has no id: the latest one is unknown (#13768 review)', () => {
    const at = '2026-12-01T10:05:00Z';
    const noId = { ...comment(9, '/queue approve-workflows\n<!-- grok-bot-run: run-1 -->', at), databaseId: null };
    const pr = rawPr(4, { comments: { nodes: [comment(4, '/queue approve-workflows', at), noId] } });
    expect([workflowApproval(pr, 0), toPrState(pr, 0).approvalUnread]).toEqual([null, true]);
  });

  it('lets a comment without an id that is no approval leave the approval alone, and sorts it first in a tie', () => {
    const at = '2026-12-01T10:05:00Z';
    const noId = { ...comment(9, 'chatter', at), databaseId: null };
    const pr = rawPr(4, { comments: { nodes: [comment(4, '/queue approve-workflows', at), noId] } });
    expect(workflowApproval(pr, 0)?.commentId).toBe(4);
    // An approval without an id, older by time than the latest one, cannot be the latest: it blocks nothing.
    const older = { ...comment(8, '/queue approve-workflows', '2026-12-01T10:00:00Z'), databaseId: null };
    expect(workflowApproval(rawPr(4, { comments: { nodes: [older, comment(4, '/queue approve-workflows', at)] } }), 0)?.commentId).toBe(4);
    const tied = [comment(5, 'b', at), noId, comment(3, 'c', at)].sort(byCreation);
    expect(tied.map((c) => c.databaseId)).toEqual([null, 3, 5]);
  });

  it('ignores bot comments and the queue bot\'s own replies', () => {
    expect(isBotComment(comment(1, '/queue approve-workflows', '2026-12-01T10:05:00Z', 'some-app', 'Bot'))).toBe(true);
    expect(isBotComment(comment(1, '<!-- queue-bot -->\n> /queue hold', '2026-12-01T10:05:00Z'))).toBe(true);
    const pr = rawPr(4, { comments: { nodes: [comment(1, '/queue approve-workflows', '2026-12-01T10:05:00Z', 'some-app', 'Bot')] } });
    expect(workflowApproval(pr, 0)).toBeNull();
  });

  it('ignores edited comments for workflow approval (#13786)', () => {
    const unedited = { ...comment(1, '/queue approve-workflows', '2026-12-01T10:05:00Z'), updatedAt: '2026-12-01T10:05:00Z' };
    const edited = { ...comment(2, '/queue approve-workflows', '2026-12-01T10:06:00Z'), updatedAt: '2026-12-01T10:07:00Z' };
    const badTime = { ...comment(3, '/queue approve-workflows', '2026-12-01T10:08:00Z'), updatedAt: 'not-a-date' };
    expect(workflowApproval(rawPr(4, { comments: { nodes: [edited] } }), 0)).toBeNull();
    expect(workflowApproval(rawPr(4, { comments: { nodes: [badTime] } }), 0)).toBeNull();
    expect(workflowApproval(rawPr(4, { comments: { nodes: [unedited, edited, badTime] } }), 0)?.commentId).toBe(1);
  });
});

describe('a null head or check-context node (#13700)', () => {
  it('counts review threads with a null node as incomplete', () => {
    const pr = rawPr(1, { reviewThreads: { totalCount: 2, pageInfo: { hasNextPage: false, endCursor: 'a' }, nodes: [null, { id: 'a', isResolved: false }] } });
    expect(toPrState(pr)).toMatchObject({ unresolvedThreads: 1, reviewThreadsIncomplete: true });
  });

  // One rule for every connection: a null node marks the PR readIncomplete, which readiness holds pending (#13700).
  it.each([
    ['labels', (p: RawPr) => p.labels.nodes.push(null)],
    ['files', (p: RawPr) => p.files.nodes.push(null)],
    ['review threads', (p: RawPr) => p.reviewThreads.nodes.push(null)],
    ['commits', (p: RawPr) => p.commits.nodes.push(null)],
    ['a commit node', (p: RawPr) => p.commits.nodes.push({ commit: null })],
    ['the head', (p: RawPr) => p.head.nodes.splice(0, 1, null)],
    ['the head commit', (p: RawPr) => p.head.nodes.splice(0, 1, { commit: null })],
    ['check suites', (p: RawPr) => headCommit(p).checkSuites?.nodes.push(null)],
    ['check contexts', (p: RawPr) => headCommit(p).statusCheckRollup?.contexts.nodes.push(null)],
  ] as const)('marks a PR with a null node in %s as read incomplete', (_, addNull) => {
    expect(toPrState(rawPr(1)).readIncomplete).toBeUndefined();
    const pr = rawPr(1);
    addNull(pr);
    expect(toPrState(pr).readIncomplete).toBe(true);
  });

  it.each([
    ['a null head node', [null]],
    ['a head node with no commit', [{ commit: null }]],
  ] as const)('reads no checks and no push time for %s (fail closed)', (_, nodes) => {
    const pr = rawPr(1, { head: { nodes: [...nodes] } });
    expect(toPrState(pr).checks).toEqual({});
    expect(headPushedAt(pr)).toBeNull();
  });
});

describe('buildWorldQuery', () => {
  it('fetches batch PRs and the control issue on the first page only', () => {
    const first = buildWorldQuery({ labels: ['queue', 'alternate'], extraPrs: [12, 15], controlIssue: 9, firstPage: true, pageSize: 25 });
    expect(first).toContain('baseRefName');
    expect(first).toContain('labels: ["queue", "alternate"]');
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
