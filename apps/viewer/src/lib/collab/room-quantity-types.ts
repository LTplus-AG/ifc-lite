/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Give the quantities of a rebuilt model the type and unit the room notes for them (#14866). The room's numbers are
 * bare, so the rebuild guesses each type from the quantity's name.
 */
import type { CollabSession, DeclaredQuantity, ModelSlotRef } from '@ifc-lite/collab';
import { QuantityType, type Quantity } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import { declaredAs } from './quantity-declaration.js';

/** `stale`: noted for another number, so it does not say what the present one measures. */
interface Note { entry: DeclaredQuantity; stale: boolean }

const noted = new WeakMap<IfcDataStore, ReadonlyMap<string, Note>>();
const keyOf = (entityId: number, set: string, name: string): string => JSON.stringify([entityId, set, name]);
const read = (quantity: Pick<Quantity, 'name' | 'value'>, { entry, stale }: Note): Quantity | null => stale ? null : declaredAs(quantity, entry.declaration);

/** The quantity as the room declares it, null when that is not known, and undefined when the room declares nothing. */
export function notedQuantity(store: IfcDataStore, entityId: number, set: string, quantity: Pick<Quantity, 'name' | 'value'>): Quantity | null | undefined {
  const note = noted.get(store)?.get(keyOf(entityId, set, quantity.name));
  return note && read(quantity, note);
}

/** The notes of the room at one moment, by entity, set and name. */
export type QuantityNotes = ReadonlyMap<string, DeclaredQuantity>;

export function notesByEntity(declared: readonly DeclaredQuantity[], paths: ReadonlyMap<number, string>): QuantityNotes {
  const ids = new Map([...paths].map(([id, path]) => [path, id])), notes = new Map<string, DeclaredQuantity>();
  for (const entry of declared) {
    const id = ids.get(entry.path);
    if (id !== undefined) notes.set(keyOf(id, entry.set, entry.name), entry);
  }
  return notes;
}

/** As `notedQuantity`, for a number read at the same moment as the notes. */
export function quantityByNotes(notes: QuantityNotes, entityId: number, set: string, quantity: Pick<Quantity, 'name' | 'value'>): Quantity | null | undefined {
  const entry = notes.get(keyOf(entityId, set, quantity.name));
  return entry && read(quantity, { entry, stale: entry.value !== quantity.value });
}

/** `declared`: every entry of the room, read once for all its models. */
export function applyRoomQuantityTypes(store: IfcDataStore, pathToId: ReadonlyMap<string, number> | undefined, declared: readonly DeclaredQuantity[]): void {
  const table = store.quantities, notes = new Map<string, Note>(), touched = new Set<number>();
  for (const entry of declared) {
    const entityId = pathToId?.get(entry.path);
    const value = entityId === undefined ? null : table.getQuantityValue(entityId, entry.set, entry.name);
    if (value === null) continue;
    notes.set(keyOf(entityId!, entry.set, entry.name), { entry, stale: value !== entry.value });
    touched.add(entityId!);
  }
  if (notes.size === 0) return;
  noted.set(store, notes);
  // One whose type is not known is a bare number, and counts for no length, area or volume.
  const shown = (quantity: Quantity, note: Note): Quantity => read(quantity, note)
    ?? { name: quantity.name, value: quantity.value, type: QuantityType.Count, explicitUnitUnresolved: true };
  const plain = table.getForEntity.bind(table);
  table.getForEntity = (entityId) => !touched.has(entityId) ? plain(entityId) : plain(entityId).map((set) => ({
    ...set, quantities: set.quantities.map((quantity) => {
      const note = notes.get(keyOf(entityId, set.name, quantity.name));
      return note ? shown(quantity, note) : quantity;
    }),
  }));
  // The columns are read directly too.
  for (const entityId of touched) for (const row of table.entityIndex.get(entityId) ?? []) {
    const name = store.strings.get(table.quantityName[row]!), value = table.value[row]!;
    const note = notes.get(keyOf(entityId, store.strings.get(table.qsetName[row]!), name));
    if (note) table.quantityType[row] = shown({ name, value, type: QuantityType.Count }, note).type;
  }
}

/** The part of the collab runtime needed to state them again. */
type Runtime = Pick<typeof import('@ifc-lite/collab'), 'getQuantityValue' | 'setQuantityValue' | 'prefixPathForSlot'>;

/** When a rebuilt model is shared again, its IFCX holds bare numbers: say in the new room what the old one said. */
export function restateQuantityTypes(collab: Runtime, doc: CollabSession['doc'], slot: ModelSlotRef, store: IfcDataStore): void {
  for (const { entry: { path: from, set, name, declaration }, stale } of noted.get(store)?.values() ?? []) {
    const path = collab.prefixPathForSlot(slot, from), value = collab.getQuantityValue(doc, path, set, name);
    if (value !== undefined) collab.setQuantityValue(doc, path, set, name, value, stale ? { type: null } : declaration);
  }
}
