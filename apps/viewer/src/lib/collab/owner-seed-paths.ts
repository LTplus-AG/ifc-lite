/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ModelSlotRef } from '@ifc-lite/collab';
import type { IfcDataStore } from '@ifc-lite/parser';
import { pathForEntity, registerEntityMaps, registerStoreSlot } from './entity-paths';

/** Bind the live pre-share store to paths allocated from its materialized seed. */
export function registerLiveSeedStore(
  liveStore: IfcDataStore | undefined,
  seedStore: IfcDataStore,
  slot: ModelSlotRef,
): void {
  registerStoreSlot(seedStore, slot);
  if (!liveStore || liveStore === seedStore) return;
  registerStoreSlot(liveStore, slot);
  const idToPath = new Map<number, string>();
  const pathToId = new Map<string, number>();
  // @raw-entity-enumeration-ok seedStore is the mutation-materialized, reparsed share snapshot; these ids bind it to the original live store.
  for (const [expressId] of seedStore.entityIndex.byId) {
    const path = pathForEntity(seedStore, expressId);
    if (!path) continue;
    idToPath.set(expressId, path);
    pathToId.set(path, expressId);
  }
  registerEntityMaps(liveStore, idToPath, pathToId);
}

/** Bind an IFCX store to its paths in the room. Its entity table has the path of every element, as GlobalId. */
export function registerIfcxSeedStore(store: IfcDataStore, pathInRoom: (path: string) => string): void {
  const idToPath = new Map<number, string>();
  const pathToId = new Map<string, number>();
  const { entities } = store;
  // @raw-entity-enumeration-ok the paths the file gives its elements; edits do not change them, and authored ones are registered by registerEntityPath
  for (let row = 0; row < entities.count; row++) {
    const id = entities.expressId[row];
    const pathInFile = entities.getGlobalId(id);
    if (!pathInFile) continue;
    const path = pathInRoom(pathInFile);
    idToPath.set(id, path);
    pathToId.set(path, id);
  }
  registerEntityMaps(store, idToPath, pathToId);
}
