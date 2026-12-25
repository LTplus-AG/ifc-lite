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
const deleted = new WeakMap<RoomDoc, Map<string, CreateEntityOptions>>();

export function noteDeletedRoomEntity(doc: RoomDoc, path: string): void {
  const entity = doc.getMap('entities').get(path) as { toJSON(): RoomEntityJson } | undefined;
  if (!entity) return;
  const notes = deleted.get(doc) ?? new Map<string, CreateEntityOptions>();
  const { geometryRef, ...rest } = entity.toJSON();
  // Empty without a shape, and older rooms have one shape under a name of its own.
  const geomIds = geometryRef?.geomIds ?? (geometryRef?.geomId ? [geometryRef.geomId] : null);
  deleted.set(doc, notes.set(path, geomIds ? { ...rest, geometryRef: { geomIds } } : rest));
}

/** The element at `path` when it was deleted here; undefined when it was not, or is there. */
export function deletedRoomEntity(doc: RoomDoc, path: string): CreateEntityOptions | undefined {
  return doc.getMap('entities').has(path) ? undefined : deleted.get(doc)?.get(path);
}
