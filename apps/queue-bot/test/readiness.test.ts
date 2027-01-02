/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';

import { WORKFLOW_HOLD_REASON, readiness, waitingTitle, type ReadinessRule } from '../src/core/readiness.js';
import type { PrState } from '../src/core/world.js';
import { POLICY, policy, pr } from './helpers.js';

/** The shipped policy with the optional `Review posted` rule switched on. */
const STRICT_REVIEW = policy((p) => {
  p.readiness.requireReviewPostedAtHead = true;
});

const cases: { name: string; pr: Partial<PrState>; rule: ReadinessRule; reason: string; pending: boolean }[] = [
  { name: 'wrong base branch', pr: { baseRef: 'feature/x' }, rule: 'base-branch', reason: 'targets feature/x, not main', pending: false },
  { name: 'draft', pr: { draft: true }, rule: 'draft', reason: 'PR is a draft', pending: false },
  {
    name: 'fork with unapproved workflows',
    pr: { headRepoIsFork: true, forkWorkflowsApproved: false },
    rule: 'fork-workflows',
    reason: 'fork PR: workflow runs await maintainer approval',
    pending: false,
  },
  {
    name: 'workflow change without confirmation',
    pr: { changesFiles: ['.github/workflows/test.yml'] },
    rule: 'workflow-change',
    reason: WORKFLOW_HOLD_REASON,
    pending: false,
  },
  { name: 'hold label', pr: { labels: ['queue', 'queue:hold'] }, rule: 'hold', reason: 'on hold (queue:hold)', pending: false },
  {
    name: 'GitHub native stack',
    pr: { inGitHubStack: true },
    rule: 'github-stack',
    reason: 'PR belongs to a GitHub stack; REST squash merge is rejected (403) — unstack or open a standalone PR',
    pending: false,
  },
  { name: 'CLA failed', pr: { checks: { CLA: 'failure', 'PR review signal': 'success' } }, rule: 'required-check', reason: 'CLA failed', pending: false },
  {
    name: 'PR review signal pending',
    pr: { checks: { CLA: 'success', 'PR review signal': 'pending' } },
    rule: 'required-check',
    reason: 'PR review signal pending',
    pending: true,
  },
  {
    name: 'required check never reported',
    pr: { checks: { CLA: 'success' } },
    rule: 'required-check',
    reason: 'PR review signal has not reported',
    pending: true,
  },
  { name: 'changes requested', pr: { changesRequested: true }, rule: 'changes-requested', reason: 'changes requested by a reviewer with write access', pending: false },
  { name: 'one unresolved thread', pr: { unresolvedThreads: 1 }, rule: 'unresolved-threads', reason: '1 unresolved review thread', pending: false },
  {
    name: 'viewer selection failing',
    pr: { checks: { CLA: 'success', 'PR review signal': 'success', 'PR viewer selection': 'failure' } },
    rule: 'viewer-selection',
    reason: 'PR viewer selection failed',
    pending: false,
  },
  {
    name: 'viewer selection pending',
    pr: { checks: { CLA: 'success', 'PR review signal': 'success', 'PR viewer selection': 'pending' } },
    rule: 'viewer-selection',
    reason: 'PR viewer selection pending',
    pending: true,
  },
  { name: 'merge conflict', pr: { mergeable: 'dirty' }, rule: 'mergeable', reason: 'merge conflict with main', pending: false },
  { name: 'mergeability unknown', pr: { mergeable: 'unknown' }, rule: 'mergeable', reason: 'GitHub is computing mergeability', pending: true },
];

describe('readiness: one fixture per rule', () => {
  for (const c of cases) {
    it(c.name, () => {
      expect(readiness(pr(1, c.pr), POLICY)).toEqual({ ready: false, rule: c.rule, reason: c.reason, pending: c.pending });
    });
  }

  it('a green PR is ready, with mergeable clean or blocked (ruleset)', () => {
    expect(readiness(pr(1), POLICY)).toEqual({ ready: true });
    expect(readiness(pr(1, { baseRef: 'main', mergeable: 'clean' }), POLICY)).toEqual({ ready: true });
  });

  it('an approved fork PR is ready', () => {
    expect(readiness(pr(1, { headRepoIsFork: true, forkWorkflowsApproved: true }), POLICY)).toEqual({ ready: true });
    expect(readiness(pr(1, { changesRequested: false }), POLICY)).toEqual({ ready: true });
  });

  it('an unverified queue label is pending but never masks a real block (#13196)', () => {
    expect(readiness(pr(1, { queueLabelUnverified: true }), POLICY)).toMatchObject({ ready: false, rule: 'label-provenance', pending: true });
    expect(readiness(pr(1, { queueLabelUnverified: true, changesRequested: true }), POLICY)).toMatchObject({
      ready: false,
      rule: 'changes-requested',
      pending: false,
    });
    // A pending signal (mergeability recomputing) does not let an unverified label through as `mergeable`.
    expect(readiness(pr(1, { queueLabelUnverified: true, mergeable: 'unknown' }), POLICY)).toMatchObject({ rule: 'label-provenance', pending: true });
  });

  it('changesRequested beats pending checks and checksIncomplete without delaying clean pending waits', () => {
    expect(readiness(pr(1, { changesRequested: true, checks: { CLA: 'success', 'PR review signal': 'pending' } }), POLICY)).toEqual({
      ready: false,
      rule: 'changes-requested',
      reason: 'changes requested by a reviewer with write access',
      pending: false,
    });
    expect(readiness(pr(1, { changesRequested: true, checksIncomplete: true }), POLICY)).toEqual({
      ready: false,
      rule: 'changes-requested',
      reason: 'changes requested by a reviewer with write access',
      pending: false,
    });
    expect(readiness(pr(1, { changesRequested: false, checks: { CLA: 'success', 'PR review signal': 'pending' } }), POLICY)).toEqual({
      ready: false,
      rule: 'required-check',
      reason: 'PR review signal pending',
      pending: true,
    });
  });

  it('inGitHubStack beats pending checks and unverified labels while hold still wins over it', () => {
    expect(readiness(pr(1, { inGitHubStack: true, checks: { CLA: 'success', 'PR review signal': 'pending' } }), POLICY)).toMatchObject({
      ready: false,
      rule: 'github-stack',
      pending: false,
    });
    expect(readiness(pr(1, { inGitHubStack: true, queueLabelUnverified: true, readIncomplete: true }), POLICY)).toMatchObject({
      ready: false,
      rule: 'github-stack',
      pending: false,
    });
    expect(readiness(pr(1, { inGitHubStack: true, labels: ['queue', 'queue:hold'] }), POLICY)).toMatchObject({
      ready: false,
      rule: 'hold',
      pending: false,
    });
    expect(readiness(pr(1, { inGitHubStack: false }), POLICY)).toEqual({ ready: true });
  });

  it('viewer selection skipped or missing does not block', () => {
    expect(readiness(pr(1, { checks: { CLA: 'success', 'PR review signal': 'success' } }), POLICY)).toEqual({ ready: true });
    expect(readiness(pr(1, { checks: { CLA: 'success', 'PR review signal': 'success', 'PR viewer selection': 'skipped' } }), POLICY)).toEqual({ ready: true });
  });

  it('combined: the first blocking rule in order wins', () => {
    const r0 = readiness(pr(1, { baseRef: 'feature/x', draft: true }), POLICY);
    expect(r0).toMatchObject({ rule: 'base-branch' });
    const r = readiness(
      pr(1, { draft: true, labels: ['queue', 'queue:hold'], unresolvedThreads: 3, mergeable: 'dirty', reviewPostedAtHead: false }),
      POLICY,
    );
    expect(r).toMatchObject({ rule: 'draft' });
    const r2 = readiness(pr(1, { unresolvedThreads: 3, mergeable: 'dirty', reviewPostedAtHead: false }), STRICT_REVIEW);
    expect(r2).toMatchObject({ rule: 'review-posted' });
    const r3 = readiness(pr(1, { unresolvedThreads: 3, mergeable: 'dirty' }), POLICY);
    expect(r3).toMatchObject({ rule: 'unresolved-threads' });
  });

  it('review posted: the shipped policy matches Mergify and does not require it', () => {
    // Mergify's auto_merge_conditions: PR review signal green, no unresolved
    // threads, PR viewer selection not failing or pending. No `Review posted`.
    expect(POLICY.readiness.requireReviewPostedAtHead).toBe(false);
    expect(readiness(pr(1, { reviewPostedAtHead: false }), POLICY)).toEqual({ ready: true });
  });

  it('review posted: switched on, a head without it waits (pending)', () => {
    expect(readiness(pr(1, { reviewPostedAtHead: false, headSha: 'abcdef1234' }), STRICT_REVIEW)).toEqual({
      ready: false,
      rule: 'review-posted',
      reason: 'review not yet posted at abcdef1',
      pending: true,
    });
    expect(readiness(pr(1, { reviewPostedAtHead: true }), STRICT_REVIEW)).toEqual({ ready: true });
  });

  it('policy switches turn rules off', () => {
    const lax = policy((p) => {
      p.readiness.requireReviewPostedAtHead = false;
      p.readiness.requireZeroUnresolvedThreads = false;
      p.readiness.viewerSelectionStatus = null;
    });
    const p = pr(1, {
      reviewPostedAtHead: false,
      unresolvedThreads: 2,
      checks: { CLA: 'success', 'PR review signal': 'success', 'PR viewer selection': 'failure' },
    });
    expect(readiness(p, lax)).toEqual({ ready: true });
  });
});

describe('readiness: workflow-change hold', () => {
  it('holds a partly read PR pending over the rules it may hide: the unread part may be a hold comment (#13700)', () => {
    const blocked = pr(1, { changesFiles: ['.github/workflows/x.yml'], checks: { CLA: 'failure' } });
    expect(readiness(blocked, POLICY)).toMatchObject({ rule: 'workflow-change', pending: false });
    expect(readiness({ ...blocked, readIncomplete: true }, POLICY)).toEqual({
      ready: false, rule: 'read-incomplete', reason: 'GitHub returned part of this PR unread; waiting for a full read', pending: true,
    });
    expect(readiness(pr(1, { readIncomplete: true }), POLICY)).toMatchObject({ ready: false, rule: 'read-incomplete', pending: true });
  });

  it('still shows a hold label or requested changes it did read on a partly read PR (#13704 review)', () => {
    const wf = { changesFiles: ['.github/workflows/x.yml'], readIncomplete: true };
    expect(readiness(pr(1, { ...wf, labels: ['queue', POLICY.labels.hold] }), POLICY)).toMatchObject({ rule: 'hold', pending: false });
    expect(readiness(pr(1, { ...wf, changesRequested: true }), POLICY)).toMatchObject({ rule: 'changes-requested', pending: false });
  });

  const files = ['.github/workflows/test.yml', 'packages/x/src/index.ts'];
  const head = 'h1'.padEnd(40, '0');
  const ok = { by: 'louistrue', atHeadSha: head, grokRun: null };

  it('the reason is the check title as is', () => {
    expect(WORKFLOW_HOLD_REASON).toBe('Workflow change: waiting for maintainer confirmation (/queue approve-workflows)');
    expect(waitingTitle({ ready: false, rule: 'workflow-change', reason: WORKFLOW_HOLD_REASON, pending: false })).toBe(WORKFLOW_HOLD_REASON);
  });

  it('a maintainer confirmation at the current head clears it (login case-insensitive)', () => {
    expect(readiness(pr(1, { changesFiles: files, workflowApproval: ok }), POLICY)).toEqual({ ready: true });
    expect(readiness(pr(1, { changesFiles: files, workflowApproval: { ...ok, by: 'LouisTrue' } }), POLICY)).toEqual({ ready: true });
  });

  it('blocks for an older head, a Grok marker, a non-maintainer, or no confirmation', () => {
    for (const workflowApproval of [
      null,
      { ...ok, atHeadSha: 'old'.padEnd(40, '0') },
      { ...ok, grokRun: 'run-1' },
      { ...ok, by: 'someone-else' },
    ]) {
      expect(readiness(pr(1, { changesFiles: files, workflowApproval }), POLICY), JSON.stringify(workflowApproval)).toMatchObject({
        ready: false,
        rule: 'workflow-change',
      });
    }
  });

  it('nested workflow paths count; lookalike paths do not', () => {
    expect(readiness(pr(1, { changesFiles: ['.github/workflows/sub/x.yml'] }), POLICY)).toMatchObject({ rule: 'workflow-change' });
    expect(readiness(pr(1, { changesFiles: ['.github/workflows-old/x.yml', '.github/actions/a/action.yml'] }), POLICY)).toEqual({ ready: true });
  });

  it('runs after draft and fork gates, before hold', () => {
    expect(readiness(pr(1, { changesFiles: files, draft: true }), POLICY)).toMatchObject({ rule: 'draft' });
    expect(readiness(pr(1, { changesFiles: files, labels: ['queue', 'queue:hold'] }), POLICY)).toMatchObject({ rule: 'workflow-change' });
  });

  it('workflow_changes: allow turns it off', () => {
    const lax = policy((p) => (p.readiness.workflowChanges = 'allow'));
    expect(readiness(pr(1, { changesFiles: files }), lax)).toEqual({ ready: true });
  });
});
