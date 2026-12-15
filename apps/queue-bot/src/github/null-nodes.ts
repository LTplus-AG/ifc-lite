/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** GitHub can return a null node in a connection without an error entry (#13681, #13700). */

import type { RawComment, RawPr } from './read-world-query.js';

const hasNull = (nodes: readonly unknown[]): boolean => nodes.includes(null);

/**
 * Creation order: GitHub dates comments to the second, and their ids only grow (#13768 review). In a tie, a comment
 * without an id sorts first, so the order stays total; an approval without one binds nothing (`approvalUnread`).
 */
export function byCreation(a: RawComment, b: RawComment): number {
  const at = Date.parse(a.createdAt) - Date.parse(b.createdAt);
  if (at || a.databaseId === b.databaseId) return at;
  return a.databaseId === null ? -1 : b.databaseId === null ? 1 : a.databaseId - b.databaseId;
}

/** Where the latest approval is, by `byCreation` rather than the order GitHub listed them in; -1 when none. */
export function latestApproval(nodes: readonly (RawComment | null)[], isApproval: (c: RawComment) => boolean): number {
  let last = -1, best: RawComment | undefined;
  nodes.forEach((c, i) => { if (c && isApproval(c) && (!best || byCreation(c, best) > 0)) [last, best] = [i, c]; });
  return last;
}

/** True when the readable comments are listed in `byCreation` order, so a null's place dates it. */
export function inOrder(nodes: readonly (RawComment | null)[]): boolean {
  const read = nodes.filter((c): c is RawComment => c !== null);
  return read.every((c, i) => i === 0 || byCreation(read[i - 1], c) < 0);
}

/**
 * A null comment after the latest readable approval may be a newer approval that blocks (#13700); one before it cannot
 * (#13724). In a list out of creation order a null's place dates nothing, so any null counts. An approval without an id
 * not older than the latest approval by time leaves which one is latest unknown, so it counts too (#13768 review).
 */
export function approvalUnread(nodes: readonly (RawComment | null)[], isApproval: (c: RawComment) => boolean): boolean {
  const latest = nodes[latestApproval(nodes, isApproval)];
  if (nodes.some((c) => c?.databaseId === null && isApproval(c) && (!latest || Date.parse(c.createdAt) >= Date.parse(latest.createdAt)))) return true;
  return nodes.includes(null) && (!inOrder(nodes) || nodes.slice(latestApproval(nodes, isApproval) + 1).includes(null));
}

/** Readable label names. */
export function labelNames(pr: RawPr): string[] {
  return pr.labels.nodes.flatMap((l) => (l ? [l.name] : []));
}

/**
 * Adds a PR node to the read. A PR read twice (the list and a batch alias) keeps a copy read in part over a full one,
 * so a null anywhere for a PR counts (#13704 review). Its comment windows are checked apart (comment-read.ts).
 */
export function addPrNode(byNumber: Map<number, RawPr>, pr: RawPr): void {
  const kept = byNumber.get(pr.number);
  if (!kept || (readIncomplete(pr) && !readIncomplete(kept))) byNumber.set(pr.number, pr);
}

/**
 * True when a connection read for the PR returned a null node (or a node with a null commit).
 * The PR is held for the tick: not admitted, batched, merged, ejected or cleaned up, and its batch and commands wait
 * (#13700). A hold label or requested changes it did read still show on its check. The label timeline is not counted here:
 * label provenance already sends a timeline with an unreadable event to REST (#13196).
 */
export function readIncomplete(pr: RawPr): boolean {
  const head = pr.head.nodes[0]?.commit;
  return (
    [pr.labels.nodes, pr.files.nodes, pr.reviewThreads.nodes, pr.commits.nodes].some(hasNull) ||
    pr.commits.nodes.some((n) => n?.commit === null) ||
    (pr.head.nodes.length > 0 && !head) ||
    hasNull(head?.checkSuites?.nodes ?? []) ||
    hasNull(head?.statusCheckRollup?.contexts.nodes ?? [])
  );
}
