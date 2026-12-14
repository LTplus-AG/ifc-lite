/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** GitHub can return a null node in a connection without an error entry (#13681, #13700). */

import type { RawPr } from './read-world-query.js';

const hasNull = (nodes: readonly unknown[]): boolean => nodes.includes(null);

/** Readable label names. */
export function labelNames(pr: RawPr): string[] {
  return pr.labels.nodes.flatMap((l) => (l ? [l.name] : []));
}

/**
 * True when a connection read for the PR returned a null node (or a node with a null commit).
 * Readiness then holds the PR pending for the tick: it is not admitted, batched, merged or cleaned
 * up, and only a hold label or requested changes it did read still act (#13700). The label timeline is not counted here:
 * label provenance already sends a timeline with an unreadable event to REST (#13196).
 */
export function readIncomplete(pr: RawPr): boolean {
  const head = pr.head.nodes[0]?.commit;
  return (
    [pr.labels.nodes, pr.files.nodes, pr.comments.nodes, pr.reviewThreads.nodes, pr.commits.nodes, pr.head.nodes].some(hasNull) ||
    pr.commits.nodes.some((n) => n?.commit === null) ||
    (pr.head.nodes.length > 0 && !head) ||
    hasNull(head?.checkSuites?.nodes ?? []) ||
    hasNull(head?.statusCheckRollup?.contexts.nodes ?? [])
  );
}
