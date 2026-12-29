/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Readiness gate (build plan C-2, implementation plan §3.2). Rules run in a
 * fixed order and the first one that blocks is reported, so the `Queue` check
 * title always names exactly one thing to fix.
 */

import { isReleaseTrain } from './order.js';
import { matchesAny } from './glob.js';
import type { QueuePolicy } from './policy.js';
import type { CheckState, PrState } from './world.js';

export const RELEASE_FRESHNESS = 'Version Packages freshness v2';

/** Paths whose change needs a maintainer's `/queue approve-workflows` (policy `readiness.workflow_changes`). */
export const WORKFLOW_PATHS: readonly string[] = ['.github/workflows/**'];

export const WORKFLOW_HOLD_REASON = 'Workflow change: waiting for maintainer confirmation (/queue approve-workflows)';

/** Check entries (check runs and statuses, restarts included) the GitHub layer reads per head. More are never read in full. */
export const MAX_CHECK_ENTRIES = 1_100;

export type ReadinessRule =
  | 'base-branch'
  | 'draft'
  | 'fork-workflows'
  | 'workflow-change'
  | 'hold'
  | 'github-stack'
  | 'label-provenance'
  | 'read-incomplete'
  | 'changes-requested'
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

export function readiness(pr: PrState, policy: QueuePolicy, baseSha?: string): Readiness {
  // A partial read may hide a block (a red check, a hold label), so it holds the PR pending (#13700). A block
  // it did read, a hold label or requested changes, still shows; its batch is frozen either way (plan-batches.ts).
  if (pr.readIncomplete) {
    return knownBlock(pr, policy) ?? blocked('read-incomplete', 'GitHub returned part of this PR unread; waiting for a full read', true);
  }
  const r = signalReadiness(pr, policy, baseSha);
  // An unverified queue label (#13196) is pending, so an active batch holds the entry's merge instead of ejecting
  // it, and it never masks a real (non-pending) block such as changes requested. The GitHub layer retries next tick.
  if (pr.queueLabelUnverified && (r.ready || r.pending)) {
    return blocked('label-provenance', 'queue label provenance not verified yet', true);
  }
  return r;
}

function knownBlock(pr: PrState, policy: QueuePolicy): Readiness | null {
  if (pr.labels.includes(policy.labels.hold)) return blocked('hold', `on hold (${policy.labels.hold})`);
  if (pr.inGitHubStack) {
    return blocked('github-stack', 'PR belongs to a GitHub stack; REST squash merge is rejected (403) — unstack or open a standalone PR');
  }
  if (pr.changesRequested) return blocked('changes-requested', 'changes requested by a reviewer with write access');
  return null;
}

/** Readiness from the PR's own signals, without the queue-label provenance hold. */
export function signalReadiness(pr: PrState, policy: QueuePolicy, baseSha?: string): Readiness {
  if (pr.baseRef !== undefined && pr.baseRef !== policy.base) {
    return blocked('base-branch', `targets ${pr.baseRef}, not ${policy.base}`);
  }

  if (pr.draft) return blocked('draft', 'PR is a draft');

  if (pr.headRepoIsFork && !pr.forkWorkflowsApproved) {
    return blocked('fork-workflows', 'fork PR: workflow runs await maintainer approval');
  }

  if (needsWorkflowApproval(pr, policy)) return blocked('workflow-change', WORKFLOW_HOLD_REASON);

  const known = knownBlock(pr, policy);
  if (known) return known;

  // A green check on a page read may have a red duplicate on a page not read.
  if (pr.checksIncomplete) {
    const entries = pr.checkEntries ?? 0;
    const reason = entries > MAX_CHECK_ENTRIES
      ? `this commit has ${entries} check entries, the queue reads at most ${MAX_CHECK_ENTRIES}; push a new commit to continue`
      : 'check results could not be read in full';
    return blocked('required-check', reason, true);
  }
  // A regenerated train can retain its queue label and be marked ready by
  // a previous workflow. Require the head's fence verdict on every tick,
  // including the final revalidation before landing (#14086).
  const required = isReleaseTrain(pr)
    ? [...policy.readiness.requiredPrChecks, RELEASE_FRESHNESS]
    : policy.readiness.requiredPrChecks;
  for (const name of required) {
    const state = checkState(pr, name);
    if (state === 'success') continue;
    if (state === 'failure') return blocked('required-check', `${name} failed`);
    if (state === 'pending') return blocked('required-check', `${name} pending`, true);
    // skipped / missing: a required check that never reported is not green.
    return blocked('required-check', `${name} has not reported`, true);
  }

  if (isReleaseTrain(pr) && (!baseSha || pr.releaseFreshnessBase !== baseSha)) {
    return blocked('required-check', `${RELEASE_FRESHNESS} awaiting the current base`, true);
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
  if (policy.readiness.requireZeroUnresolvedThreads && pr.reviewThreadsIncomplete) {
    return blocked('unresolved-threads', 'review threads could not be read in full', true);
  }
  if (pr.mergeable === 'unknown') return blocked('mergeable', 'GitHub is computing mergeability', true);

  return { ready: true };
}

/** True when the PR's workflow approval decides its admission: it changes workflow files the policy holds. */
export function approvalMatters(pr: PrState, policy: QueuePolicy): boolean {
  return policy.readiness.workflowChanges !== 'allow' && pr.changesFiles.some((f) => matchesAny(f, WORKFLOW_PATHS));
}

/**
 * True while a PR changes workflow files and has no valid confirmation: a
 * `/queue approve-workflows` by a listed maintainer, without the hidden
 * `grok-bot-run` marker, made at the current head or verified to cover its workflow content.
 */
export function needsWorkflowApproval(pr: PrState, policy: QueuePolicy): boolean {
  if (!approvalMatters(pr, policy)) return false;
  const a = pr.workflowApproval;
  if (!a || a.grokRun !== null || (a.atHeadSha !== pr.headSha && a.verifiedHeadSha !== pr.headSha)) return true;
  const by = a.by.toLowerCase();
  return !policy.maintainers.some((m) => m.toLowerCase() === by);
}

/** The check of a member of a frozen batch: it waits for every member to read in full; a known block still shows (#13704 review). */
export function frozenDisplay(r: Readiness, ref: string): { status: 'held' | 'waiting'; title: string } {
  const known = r.ready || r.pending ? '' : ` (${r.reason})`;
  const held = !r.ready && (r.rule === 'hold' || r.rule === 'workflow-change'); // as for a waiting PR (plan.ts `candidate`)
  return { status: held ? 'held' : 'waiting', title: `Waiting: ${ref} waits for every member to read in full${known}` };
}

/** `Queue` check title for a PR that is not ready. The workflow hold names its own command. */
export function waitingTitle(r: Exclude<Readiness, { ready: true }>): string {
  return r.rule === 'workflow-change' ? r.reason : `Waiting: ${r.reason}`;
}
