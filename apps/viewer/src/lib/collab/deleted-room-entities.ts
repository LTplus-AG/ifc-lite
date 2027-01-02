/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the room held of an element deleted here, for an undo to give back (#14773).
 *
 * The document keeps nothing of a deleted element, and the file knows neither the edits made in the room nor what the
 * seed derived from it. So a delete notes the element as the room has it: names, sets, children, placement and shape.
 */

import type { CollabSession, CreateEntityOptions } from '@ifc-lite/collab';

type RoomDoc = CollabSession['doc'];
type RoomEntityJson = Omit<CreateEntityOptions, 'geometryRef'> & { geometryRef?: { geomIds?: string[]; geomId?: string } };
/** Root Y.Map name matching `TOP.QUANTITY_TYPES` in `@ifc-lite/collab`. */
export const QUANTITY_TYPES_MAP = 'quantities.types';

const deleted = new WeakMap<RoomDoc, Map<string, CreateEntityOptions>>();
const deletedQtyTypes = new WeakMap<RoomDoc, Map<string, Array<readonly [string, unknown]>>>();

export function noteDeletedRoomEntity(doc: RoomDoc, path: string): void {
  const entity = doc.getMap('entities').get(path) as { toJSON(): RoomEntityJson } | undefined;
  if (!entity) return;
  const notes = deleted.get(doc) ?? new Map<string, CreateEntityOptions>();
  const { geometryRef, ...rest } = entity.toJSON();
  // Empty without a shape, and older rooms have one shape under a name of its own.
  const geomIds = geometryRef?.geomIds ?? (geometryRef?.geomId ? [geometryRef.geomId] : null);
  deleted.set(doc, notes.set(path, geomIds ? { ...rest, geometryRef: { geomIds } } : rest));
  // Preserve quantity type/unit declarations before deleteEntity forgets them (#14971).
  const qtys = rest.quantities;
  const typeMap = doc.getMap(QUANTITY_TYPES_MAP);
  const savedTypes: Array<readonly [string, unknown]> = [];
  if (qtys) {
    for (const [qset, members] of Object.entries(qtys)) {
      for (const name of Object.keys(members)) {
        const key = JSON.stringify([path, qset, name]);
        const entry = typeMap.get(key);
        if (entry !== undefined) savedTypes.push([key, structuredClone(entry)]);
      }
    }
  }
  const qtyNotes = deletedQtyTypes.get(doc) ?? new Map<string, Array<readonly [string, unknown]>>();
  if (savedTypes.length > 0) deletedQtyTypes.set(doc, qtyNotes.set(path, savedTypes));
  else qtyNotes.delete(path);
}

/** The element at `path` when it was deleted here; undefined when it was not, or is there. */
export function deletedRoomEntity(doc: RoomDoc, path: string): CreateEntityOptions | undefined {
  return doc.getMap('entities').has(path) ? undefined : deleted.get(doc)?.get(path);
}

/** The `quantityTypes` declarations saved when `path` was deleted here. */
export function deletedRoomQuantityTypes(doc: RoomDoc, path: string): ReadonlyArray<readonly [string, unknown]> {
  return deletedQtyTypes.get(doc)?.get(path) ?? [];
}
