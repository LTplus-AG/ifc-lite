/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The deletion of one quantity is undone by putting back all rows of its set. Once someone else has changed another
 * quantity of that set, this would take back their value too. From then on the deletion is replayed by a record that
 * names the deleted quantity itself, and leaves the rest of the set as it is (#14874).
 */

import type { MutablePropertyView, Mutation } from '@ifc-lite/mutations';
import type { EditPlace } from '@/lib/collab/sent-edits.js';

const alone = new WeakMap<Mutation, Mutation>();

/** The deletion as a record of its quantity only, read on `copy` as it was before; null when it showed no such quantity. */
function namedRecord({ setOverlay, ...edit }: Mutation, copy: MutablePropertyView): Mutation | null {
  copy.restoreSetOverlay(setOverlay!.before);
  const own = copy.getQuantitiesForEntity(edit.entityId).filter(({ name }) => name === edit.psetName)
    .flatMap(({ quantities }) => quantities).find(({ name }) => name === edit.propName);
  if (!own) return null;
  // Without an edit of its own it has the unit of the file, which a value written there gets by itself.
  const row = copy.getQuantityMutation(edit.entityId, edit.psetName!, edit.propName!);
  return { ...edit, newValue: null, oldValue: own.value, oldQuantityType: own.type,
    oldUnit: row?.unitRemoved ? null : row?.unit, oldUnitSiScale: row?.unitSiScale };
}

/** Someone else changed `place` of the element: the deletions of other quantities of that set in `stacks` stand alone. */
export function peerChangedSet(stacks: ReadonlyArray<readonly Mutation[]>, entityId: number, place: EditPlace | undefined, view: MutablePropertyView | undefined): void {
  if (!view || place?.group !== 'quantity' || place.name === undefined) return;
  let copy: MutablePropertyView | undefined;
  for (const mutation of stacks.flat()) {
    const { type, psetName, propName } = mutation;
    if (type !== 'DELETE_QUANTITY' || mutation.entityId !== entityId || psetName !== place.set || propName === undefined
      || propName === place.name || !mutation.setOverlay || alone.has(mutation)) continue;
    const record = namedRecord(mutation, copy ??= view.snapshotForInspection());
    if (record) alone.set(mutation, record);
  }
}

/** The record to replay for `mutation`: its own, or the one that names only its quantity. */
export const replayedRecord = (mutation: Mutation): Mutation => alone.get(mutation) ?? mutation;

/** Delete one quantity again, in a redo. `deleteQuantity` does not see one that an undo wrote into a set of the model
 * which no longer has it: that is an edit of its own, and goes with its row (#14874). */
export function deleteQuantityAgain(view: MutablePropertyView, entityId: number, set: string, name: string): void {
  if (!view.deleteQuantity(entityId, set, name, true)) view.removeQuantityMutation(entityId, set, name);
}
