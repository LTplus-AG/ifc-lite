/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { QuantitySet } from '@ifc-lite/data';
import { recordNameEdit, setRecord } from './restored-property-sets.js';
import { ownershipRows, typeSetList } from './ownership-history.js';
import type { Mutation } from './types.js';

/** Resolve a name-wide deletion at the name the record had at the time.
 * Undefined leaves the caller's ordinary overlay mask in charge. */
export function quantityRecordDeletion(
  journal: readonly Mutation[], owner: number, id: number, original: string,
): boolean | undefined {
  let name = original;
  let deleted: boolean | undefined;
  for (const row of ownershipRows(journal, owner, id)) {
    if (row.undone) continue;
    if (row.entityId === id) name = recordNameEdit(row) ?? name;
    if (row.entityId === owner && row.type === 'DELETE_QUANTITY_SET' && row.setGlobalId === undefined) {
      deleted = deleted === true || row.psetName === name;
    }
  }
  return deleted;
}

/** A type list written after a quantity edit can detach the record that received
 * it. A new edit after that list can still author another set of the same name. */
export function removedTypeQuantities(
  journal: readonly Mutation[], owner: number, original: readonly { name: string }[], current: readonly { name: string }[],
): Set<string> {
  const retained = new Set(current.map(setRecord));
  // A renamed record is still in the list. It cannot remove a new set
  // independently authored under its previous name.
  const missing = new Set(original.filter(set => {
    const id = setRecord(set);
    return id === undefined || !retained.has(id);
  }).map(set => set.name));
  for (const set of current) missing.delete(set.name);
  const removed = new Set<string>();
  for (const row of ownershipRows(journal, owner)) {
    if (row.undone || row.entityId !== owner) continue;
    if (typeSetList(row)) {
      for (const name of missing) removed.add(name);
    } else if (row.type.includes('QUANTITY') && row.psetName !== undefined) removed.delete(row.psetName);
  }
  return removed;
}

export function quantityMasks(
  journal: readonly Mutation[], owner: number, original: readonly QuantitySet[], current: readonly QuantitySet[], typeOwner: boolean,
) {
  const names = new Map(original.map(set => [setRecord(set), set.name]));
  const hidden = new Set<QuantitySet>();
  const restored = new Set<QuantitySet>();
  for (const set of current) {
    const id = setRecord(set);
    if (id === undefined) continue;
    const before = names.get(id) ?? set.name;
    const deleted = quantityRecordDeletion(journal, owner, id, before);
    if (deleted) hidden.add(set);
    else if (deleted === false && before !== set.name) restored.add(set);
  }
  return { hidden, restored, removed: typeOwner ? removedTypeQuantities(journal, owner, original, current) : new Set<string>() };
}
