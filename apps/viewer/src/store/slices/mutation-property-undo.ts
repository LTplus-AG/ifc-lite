/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { propertyKey, replayPropertyMutation, type SetOverlaySnapshot, type MutablePropertyView, type Mutation } from '@ifc-lite/mutations';

/**
 * Undo one property edit in `view`, not recorded.
 *
 * The undo of a new property takes only the edit away and shows what the data of the model has there. A model that was
 * built again from a shared room has the new property itself in its data, so it has to be deleted there (#14874). A
 * `blind` edit was made before the file could be read: what the file has then stays.
 */
export function undoPropertyEdit(view: MutablePropertyView, mutation: Mutation): void {
  const { type, entityId, psetName, propName } = mutation;
  view.replayRecord(mutation, 'undo', () => {
    replayPropertyMutation(view, mutation, 'undo', true);
    if (type !== 'CREATE_PROPERTY' || mutation.blind || mutation.rows || !psetName || !propName) return;
    view.deleteProperty(entityId, psetName, propName, true);
  });
}

/**
 * A rebuilt property-unit edit needs a set mask to hide the unit in the file (#14874).
 * The snapshot owns only that property. Sibling edits can have arrived after the
 * snapshot was made, including carried edits that have never gone to the room.
 */
export function restoreHistoryOverlay(view: MutablePropertyView, snapshot: SetOverlaySnapshot, member?: string): void {
  if (member === undefined || snapshot.kind !== 'property') return view.restoreSetOverlay(snapshot);
  const { entityId, setName, created } = snapshot;
  const key = propertyKey(entityId, setName, member);
  const entries = snapshot.entries.filter(([name]) => name === key);
  for (const [name, row] of view.getPropertyMutationsForSet(entityId, setName)) {
    if (name !== member) entries.push([propertyKey(entityId, setName, name), row]);
  }
  // A masked set reads its created members directly, not through the per-property rows.
  if (!created) return view.restoreSetOverlay({ ...snapshot, entries });
  const properties = view.getForEntity(entityId, undefined, { asked: name => name === setName })
    .flatMap(set => set.properties).filter(p => p.name !== member);
  const restored = created.properties.find(p => p.name === member);
  if (restored) properties.splice(created.properties.indexOf(restored), 0, restored);
  view.restoreSetOverlay({ ...snapshot, entries, created: { ...created, properties } });
}
