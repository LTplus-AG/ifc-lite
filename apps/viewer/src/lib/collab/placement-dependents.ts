/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { placementGraph } from '@/lib/model-placement/placement-dependents';
import { roomSymbolicSource } from './room-symbolic-source';

const sourceIds = new WeakMap<ReadonlyMap<number, number>, ReadonlyMap<number, number>>();

/** A recipient's IFCX rows have no STEP placement chain. Use the room's portable IFC and map back to live ids. */
export function roomPlacementDependents(store: IfcDataStore, view: MutablePropertyView | null, id: number): Iterable<number> {
  const source = roomSymbolicSource(store);
  if (!source) return placementGraph(store, view).dependents([id]);
  let toSource = sourceIds.get(source.ownerIds);
  if (!toSource) {
    toSource = new Map([...source.ownerIds].map(([sourceId, roomId]) => [roomId, sourceId]));
    sourceIds.set(source.ownerIds, toSource);
  }
  const sourceId = toSource.get(id);
  if (sourceId === undefined) return [];
  const found: number[] = [];
  for (const child of placementGraph(source.dataStore, null).dependents([sourceId])) {
    const roomId = source.ownerIds.get(child);
    if (roomId !== undefined && !view?.isDeleted(roomId)) found.push(roomId);
  }
  return found;
}
