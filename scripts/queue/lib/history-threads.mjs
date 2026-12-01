/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Review-thread resolution times (build plan C-10). GitHub records whether a
 * thread is resolved, not when. A resolved thread is closed at the earliest
 * of: the first queue draft testing that PR created after the thread opened
 * (Mergify queues only with zero unresolved threads), the PR's next head push
 * after the thread opened, and the thread's last comment (when that is after
 * the opening). With none of those, the PR's merge or close time. An
 * unresolved thread stays open (`resolvedAt: null`).
 */

/** Mutates each PR's `threads` from `{ openedAt, resolved, lastCommentAt }` to `{ openedAt, resolvedAt }`. */
export function closeThreads(prs, drafts) {
  const draftTimes = new Map();
  for (const d of drafts) {
    if (d.prUnderTest === null) continue;
    if (!draftTimes.has(d.prUnderTest)) draftTimes.set(d.prUnderTest, []);
    draftTimes.get(d.prUnderTest).push(d.createdAt);
  }
  for (const pr of prs) {
    const queued = (draftTimes.get(pr.number) ?? []).sort((a, b) => a - b);
    pr.threads = pr.threads
      .filter((t) => t.openedAt !== null)
      .map((t) => ({ openedAt: t.openedAt, resolvedAt: t.resolved ? resolveTime(pr, t, queued) : null }))
      .sort((a, b) => a.openedAt - b.openedAt);
  }
}

export function resolveTime(pr, thread, queuedTimes) {
  const after = (xs) => xs.filter((x) => x !== null && x > thread.openedAt);
  const candidates = [
    ...after(queuedTimes).slice(0, 1),
    ...after(pr.heads.map((h) => h.t)).slice(0, 1),
    ...after([thread.lastCommentAt]),
  ];
  if (candidates.length) return Math.min(...candidates);
  return pr.mergedAt ?? pr.closedAt ?? thread.openedAt;
}

/**
 * Some older PRs have no check suite left on any commit (GitHub no longer
 * returns them), so no head was found. Each gets one synthetic head at its
 * last commit, pushed when Mergify first queued it (else at creation), with
 * no checks; the replay's lenient mode fills `CLA` / `PR review signal`.
 * Mutates `prs`; drops the `lastCommit` helper field. Returns the count.
 */
export function fillMissingHeads(prs, drafts) {
  let filled = 0;
  for (const pr of prs) {
    if (!pr.heads.length && pr.lastCommit) {
      const queued = drafts.filter((d) => d.prUnderTest === pr.number).map((d) => d.createdAt);
      pr.heads = [{ sha: pr.lastCommit, t: queued.length ? Math.min(...queued) : pr.createdAt, checks: {}, synthetic: true }];
      filled += 1;
    }
    delete pr.lastCommit;
  }
  return filled;
}
