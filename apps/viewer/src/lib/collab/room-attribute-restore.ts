/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Take back attribute edits of one room transaction that failed part-way: Yjs does not roll back on throw (#14700). */

import type { CollabSession } from '@ifc-lite/collab';
import type { IfcDataStore } from '@ifc-lite/parser';
import { pathForEntity } from './entity-paths';

export interface RoomMap {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  delete(key: string): void;
  entries(): IterableIterator<[string, unknown]>;
}

/** The attributes the room has of this element; undefined when it does not have the element. */
export function roomAttributesOf(session: CollabSession | null, store: IfcDataStore, entityId: number): RoomMap | undefined {
  const path = pathForEntity(store, entityId);
  const entity = path ? session?.doc.getMap('entities').get(path) as RoomMap | undefined : undefined;
  return entity?.get('attributes') as RoomMap | undefined;
}

/** Remember the attributes the room has of this element. The function returned puts exactly those back. */
export function rememberRoomAttributes(session: CollabSession | null, store: IfcDataStore, entityId: number): () => void {
  const attributes = roomAttributesOf(session, store, entityId);
  if (!attributes) return () => {};
  const before = new Map(attributes.entries());
  return () => {
    for (const [name] of [...attributes.entries()]) if (!before.has(name)) attributes.delete(name);
    for (const [name, value] of before) if (attributes.get(name) !== value) attributes.set(name, value);
  };
}
