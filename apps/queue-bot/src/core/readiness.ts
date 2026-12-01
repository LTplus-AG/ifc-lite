/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Readiness gate (build plan C-2, implementation plan §3.2). Rules run in a
 * fixed order and the first one that blocks is reported, so the `Queue` check
 * title always names exactly one thing to fix.
 */

import type { QueuePolicy } from './policy.js';
import type { CheckState, PrState } from './world.js';

export type ReadinessRule =
  | 'draft'
  | 'fork-workflows'
  | 'hold'
  | 'required-check'
  | 'review-posted'
  | 'unresolved-threads'
  | 'viewer-selection'
  | 'mergeable';

export type Readiness =
  | { ready: true }
  | { ready: false; rule: ReadinessRule; reason: string; pending: boolean };

function blocked(rule: ReadinessRule, reason: string, pending = false): Readiness {
  return { ready: false, rule, reason, pending };
}

function checkState(pr: PrState, name: string): CheckState {
  return pr.checks[name] ?? 'missing';
}

export function readiness(pr: PrState, policy: QueuePolicy): Readiness {
  if (pr.draft) return blocked('draft', 'PR is a draft');

  if (pr.headRepoIsFork && !pr.forkWorkflowsApproved) {
    return blocked('fork-workflows', 'fork PR: workflow runs await maintainer approval');
  }

  if (pr.labels.includes(policy.labels.hold)) return blocked('hold', `on hold (${policy.labels.hold})`);

  for (const name of policy.readiness.requiredPrChecks) {
    const state = checkState(pr, name);
    if (state === 'success') continue;
    if (state === 'failure') return blocked('required-check', `${name} failed`);
    if (state === 'pending') return blocked('required-check', `${name} pending`, true);
    // skipped / missing: a required check that never reported is not green.
    return blocked('required-check', `${name} has not reported`, true);
  }

  if (policy.readiness.requireReviewPostedAtHead && !pr.reviewPostedAtHead) {
    return blocked('review-posted', `review not yet posted at ${pr.headSha.slice(0, 7)}`, true);
  }

  if (policy.readiness.requireZeroUnresolvedThreads && pr.unresolvedThreads > 0) {
    const n = pr.unresolvedThreads;
    return blocked('unresolved-threads', `${n} unresolved review thread${n === 1 ? '' : 's'}`);
  }

  const viewer = policy.readiness.viewerSelectionStatus;
  if (viewer !== null) {
    const state = checkState(pr, viewer);
    if (state === 'failure') return blocked('viewer-selection', `${viewer} failed`);
    if (state === 'pending') return blocked('viewer-selection', `${viewer} pending`, true);
  }

  if (pr.mergeable === 'dirty') return blocked('mergeable', 'merge conflict with main');
  if (pr.mergeable === 'unknown') return blocked('mergeable', 'GitHub is computing mergeability', true);

  return { ready: true };
}

/** `Queue` check title for a PR that is not ready. */
export function waitingTitle(r: Exclude<Readiness, { ready: true }>): string {
  return `Waiting: ${r.reason}`;
}
