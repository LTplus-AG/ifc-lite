/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Timeline → queue-bot `PrState` at a moment (build plan C-10). Pure, so the
 * conversion is unit-tested on small fixtures. Field meanings follow
 * apps/queue-bot/src/core/world.ts.
 */

import { PR_CHECKS, QUEUE_LABELS } from './history-normalize.mjs';

/** Labels on the PR at `t`, replaying add/remove events in order. */
export function labelsAt(pr, t) {
  const set = new Set();
  for (const e of pr.labels) {
    if (e.t > t) break;
    if (e.add) set.add(e.label);
    else set.delete(e.label);
  }
  return [...set].sort();
}

export function draftAt(pr, t) {
  let draft = pr.draft[0]?.draft ?? false;
  for (const e of pr.draft) {
    if (e.t > t) break;
    draft = e.draft;
  }
  return draft;
}

/** The head at `t`: the last push at or before `t`, else the first head (its checks are then not yet reported). */
export function headAt(pr, t) {
  let head = null;
  for (const h of pr.heads) {
    if (h.t > t) break;
    head = h;
  }
  return head ?? pr.heads[0] ?? null;
}

/** One check's state at `t` from its latest run on the head. */
export function checkStateAt(check, t) {
  if (!check) return 'missing';
  if (check.completedAt !== null && check.completedAt <= t) {
    return check.conclusion === 'pending' ? 'pending' : check.conclusion;
  }
  if (check.startedAt !== null && check.startedAt <= t) return 'pending';
  return 'missing';
}

export function unresolvedAt(pr, t) {
  return pr.threads.filter((th) => th.openedAt <= t && (th.resolvedAt === null || th.resolvedAt > t)).length;
}

export function isOpenAt(pr, t) {
  if (pr.createdAt > t) return false;
  const closed = pr.mergedAt ?? pr.closedAt;
  return closed === null || closed > t;
}

/** Last time a queue label was added at or before `t` (the label→merge clock start), or null. */
export function queueLabelTime(pr, t) {
  let since = null;
  const on = new Set();
  for (const e of pr.labels) {
    if (e.t > t) break;
    if (!QUEUE_LABELS.includes(e.label)) continue;
    if (e.add) {
      if (on.size === 0) since = e.t;
      on.add(e.label);
    } else {
      on.delete(e.label);
      if (on.size === 0) since = null;
    }
  }
  return since;
}

/**
 * Builds the `PrState` the core sees at `t`, or null when the PR is not open.
 * - `mergeable` is `blocked` (what every PR reports under the `main`
 *   ruleset); merge conflicts are not in the record.
 * - `reviewPostedAtHead` reads the `Review posted` check on the head; a head
 *   without that check counts as posted when `reviewPostedFallback` is true.
 * - Fork PRs count as workflow-approved: Mergify could only test them once
 *   their runs were approved.
 */
export function prStateAt(pr, t, { reviewPostedFallback = true } = {}) {
  if (!isOpenAt(pr, t)) return null;
  const head = headAt(pr, t);
  if (!head) return null;
  const checks = {};
  for (const name of PR_CHECKS) checks[name] = checkStateAt(head.checks?.[name], t);
  const posted = head.checks?.['Review posted'];
  const reviewPostedAtHead = posted ? checks['Review posted'] === 'success' : reviewPostedFallback;
  return {
    number: pr.number,
    headSha: head.sha,
    headRef: pr.headRef,
    headRepoIsFork: pr.isFork,
    forkWorkflowsApproved: pr.isFork,
    draft: draftAt(pr, t),
    labels: labelsAt(pr, t),
    mergeable: 'blocked',
    checks,
    unresolvedThreads: unresolvedAt(pr, t),
    reviewPostedAtHead,
    changesFiles: pr.files,
  };
}
