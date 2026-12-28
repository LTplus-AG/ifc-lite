/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Take back attribute edits of one room transaction that failed part-way: Yjs does not roll back on throw (#14700). */

import type { CollabSession } from '@ifc-lite/collab';
import type { IfcDataStore } from '@ifc-lite/parser';
import { pathForEntity } from './entity-paths';

interface RoomMap {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  delete(key: string): void;
  entries(): IterableIterator<[string, unknown]>;
}

/** Remember the attributes the room has of this element. The function returned puts exactly those back. */
export function rememberRoomAttributes(session: CollabSession | null, store: IfcDataStore, entityId: number): () => void {
  const path = pathForEntity(store, entityId);
  const entity = path ? session?.doc.getMap('entities').get(path) as RoomMap | undefined : undefined;
  const attributes = entity?.get('attributes') as RoomMap | undefined;
  if (!attributes) return () => {};
  const before = new Map(attributes.entries());
  return () => {
    for (const [name] of [...attributes.entries()]) if (!before.has(name)) attributes.delete(name);
    for (const [name, value] of before) if (attributes.get(name) !== value) attributes.set(name, value);
  };
}
