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

/**
 * How `slot` spells the paths of its IFCX file. A room seeded before #14937 holds `/wall` as `/m0/wall`, a newer one as
 * `/m0//wall`. Decided once for all paths, by those only one of the two spellings gives: path by path, `/wall` and
 * `//wall` of an older room would both be `/m0//wall`.
 */
export function roomPathOf(
  held: ReadonlySet<string>, slot: ModelSlotRef, filePaths: readonly string[], now: (slot: ModelSlotRef, path: string) => string,
): (path: string) => string {
  const before = (path: string): string => (path.startsWith('/') ? `${slot.pathPrefix}${path}` : now(slot, path));
  const newer = new Set(filePaths.map((path) => now(slot, path)));
  const older = new Set(filePaths.map(before));
  // Held paths speak for a spelling, missing ones against it.
  const fit = (paths: ReadonlySet<string>, others: ReadonlySet<string>): number =>
    [...paths].reduce((sum, path) => (others.has(path) ? sum : sum + (held.has(path) ? 1 : -1)), 0);
  return fit(older, newer) > fit(newer, older) ? before : (path) => now(slot, path);
}
