/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where a peer's edit took a whole step out of the history (#14874).
 *
 * The step beneath such a gap is older than what the user expects Undo to take back. The first press then says that the
 * newer step is gone, and changes nothing; the next one goes on with the older step. Redo works the same way.
 * The mark sits on the top mutation beneath the gap, which a stack hands on by reference.
 */

import type { Mutation } from '@ifc-lite/mutations';

const beneathGap = new WeakSet<Mutation>();

/** Mark the step beneath each one of `stack` that `ended` takes out whole. A step that keeps a part is still offered. */
export function markGaps(stack: readonly Mutation[], ended: ReadonlySet<Mutation>, tags: ReadonlyMap<string, string>): void {
  const partly = new Set<string>();
  for (const mutation of stack) {
    const tag = tags.get(mutation.id);
    if (tag !== undefined && !ended.has(mutation)) partly.add(tag);
  }
  let gap = false;
  for (let index = stack.length - 1; index >= 0; index--) {
    const mutation = stack[index], tag = tags.get(mutation.id);
    if (!ended.has(mutation)) {
      if (gap) beneathGap.add(mutation);
      gap = false;
    } else if (tag === undefined || !partly.has(tag) || beneathGap.has(mutation)) gap = true;
  }
}

/** Whether a step that is gone was above the top of `stack`. It is told once: the next call gives false. */
export function takeGap(stack: readonly Mutation[] | undefined): boolean {
  const top = stack?.at(-1);
  return top !== undefined && beneathGap.delete(top);
}

/** `next` replaces `mutation` in a stack. */
export function gapLike(next: Mutation | undefined, mutation: Mutation): void {
  if (next && beneathGap.has(mutation)) beneathGap.add(next);
}
