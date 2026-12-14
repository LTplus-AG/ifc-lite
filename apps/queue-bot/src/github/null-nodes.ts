/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** GitHub can return a null node in a connection without an error entry (#13681, #13700). */

import type { RawComment, RawPr } from './read-world-query.js';

const hasNull = (nodes: readonly unknown[]): boolean => nodes.includes(null);

/** Readable label names. */
export function labelNames(pr: RawPr): string[] {
  return pr.labels.nodes.flatMap((l) => (l ? [l.name] : []));
}

/**
 * Comments carry commands, decision answers and workflow approvals, whose order matters, so an unread one stops the
 * tick (as an unguarded null did before #13700): no command, decision, batch, ejection or cursor move happens. The
 * message names the comment, and the status page shows it on every failing tick until GitHub reads it in full.
 */
export function readableComments<T>(nodes: readonly (T | null)[], where: string): T[] {
  const i = nodes.indexOf(null);
  if (i >= 0) throw new Error(`GitHub returned comment ${i + 1} of the last ${nodes.length} on ${where} unread (null); the tick stops until it reads in full (#13700)`);
  return nodes as T[];
}

/**
 * Adds a PR node to the read. A PR read twice (the list and a batch alias) is checked in every copy, and a copy read in
 * part replaces a full one, so a null anywhere for a PR counts (#13704 review). Returns the first copy's comments.
 */
export function addPrNode(byNumber: Map<number, RawPr>, pr: RawPr): RawComment[] | null {
  const comments = readableComments(pr.comments.nodes, `PR #${pr.number}`);
  const kept = byNumber.get(pr.number);
  if (!kept || (readIncomplete(pr) && !readIncomplete(kept))) byNumber.set(pr.number, pr);
  return kept ? null : comments;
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
