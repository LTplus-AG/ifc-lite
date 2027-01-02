/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Which steps of a stack are still offered after a shared model was built again, and where one is missing (#14874). */

import type { Mutation, MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { overlap, placeOf, type EditPlace } from '@/lib/collab/sent-edits.js';
import { bottomGapLike, gapOver, MissingSteps, markSplit, splitOver, type Gap } from './mutation-history-gap.js';
import { movedEntityOf } from './mutation-room-history.js';

type Tags = ReadonlyMap<string, string>;
interface Target { entityId: number; place: EditPlace }

/** What a step changes. A move is recorded on a coordinate, but changes where its element is. */
export function targetOf(mutation: Mutation, view: MutablePropertyView, store: IfcDataStore): Target {
  const moved = movedEntityOf(mutation);
  return moved === undefined ? { entityId: mutation.entityId, place: placeOf(mutation, view, store) }
    : { entityId: moved, place: { group: 'placement' } };
}

/** The two halves of a rename belong together even where nothing else says so. */
const actionOf = (mutation: Mutation, tags: Tags): string | undefined => tags.get(mutation.id) ?? mutation.renamedPath?.operation;

/**
 * The steps that are offered: those that stay, except a part of a user action that does not stay whole, and any older
 * step of a value whose newer step is gone. That one would be replayed over an edit it does not know.
 */
export function keptSteps(stack: readonly Mutation[], stays: (mutation: Mutation) => boolean, tags: Tags, target: (mutation: Mutation) => Target): ReadonlySet<Mutation> {
  const kept = new Set(stack), broken = new Set<string>();
  const drop = (mutation: Mutation) => {
    kept.delete(mutation);
    const action = actionOf(mutation, tags);
    if (action !== undefined) broken.add(action);
  };
  for (const mutation of stack) if (!stays(mutation)) drop(mutation);
  // An action that goes can have parts above those that caused it, whose values reach further steps.
  for (let before = stack.length; before !== kept.size;) {
    before = kept.size;
    const gone = new Map<number, EditPlace[]>();
    for (let index = stack.length - 1; index >= 0; index--) {
      const mutation = stack[index], { entityId, place } = target(mutation);
      const above = gone.get(entityId), action = actionOf(mutation, tags);
      if (kept.has(mutation) && ((action !== undefined && broken.has(action)) || above?.some((each) => overlap(each, place)))) drop(mutation);
      if (kept.has(mutation)) continue;
      if (above) above.push(place);
      else gone.set(entityId, [place]);
    }
  }
  return kept;
}

/**
 * Mark the places in the rebuilt stack `next` where steps of `stack` are missing, so that Undo or Redo says so before
 * it goes on. `standsFor` gives what a kept step became, undefined for one that another stands for.
 */
export function markMissing(stack: readonly Mutation[], next: readonly Mutation[], kept: ReadonlySet<Mutation>, tags: Tags,
  standsFor: (mutation: Mutation) => Mutation | undefined, reasonOf: (mutation: Mutation) => Gap['reason'] | undefined): void {
  // One part without a way back is the reason for the whole action.
  const reasons = new Map<string | Mutation, Gap['reason']>();
  for (const mutation of stack) {
    const reason = kept.has(mutation) ? undefined : reasonOf(mutation), key = actionOf(mutation, tags) ?? mutation;
    if (reason !== undefined && reasons.get(key) !== 'rebuilt') reasons.set(key, reason);
  }
  const missing = new MissingSteps();
  let split = false;
  for (let index = stack.length - 1; index >= 0; index--) {
    const mutation = stack[index];
    if (!kept.has(mutation)) {
      missing.add(gapOver(mutation));
      missing.add({ command: mutation, reason: reasons.get(actionOf(mutation, tags) ?? mutation) ?? 'rebuilt' });
      continue;
    }
    const step = standsFor(mutation);
    if (!step) {
      missing.add(gapOver(mutation));
      if (splitOver(mutation)) split = true;
      continue;
    }
    missing.mark(step, gapOver(mutation));
    if (split) markSplit(step);
    split = false;
  }
  bottomGapLike(next, stack);
  missing.mark(next, gapOver(stack));
}
