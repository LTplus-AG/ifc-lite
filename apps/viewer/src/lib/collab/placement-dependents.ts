/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { placementGraph } from '@/lib/model-placement/placement-dependents';
import { roomSymbolicSource } from './room-symbolic-source';
import { portableChildren } from './source-placement-ownership';

const sourceIds = new WeakMap<ReadonlyMap<number, number>, ReadonlyMap<number, number>>();

/** Use the room's portable placement chain and map its products back to live ids. */
function roomPlacementProducts(
  store: IfcDataStore,
  view: MutablePropertyView | null,
  id: number,
  walk: (graph: ReturnType<typeof placementGraph>, id: number) => Iterable<number>,
): Iterable<number> {
  const source = roomSymbolicSource(store);
  if (!source) return walk(placementGraph(store, view), id);
  let toSource = sourceIds.get(source.ownerIds);
  if (!toSource) {
    toSource = new Map([...source.ownerIds].map(([sourceId, roomId]) => [roomId, sourceId]));
    sourceIds.set(source.ownerIds, toSource);
  }
  const sourceId = toSource.get(id);
  if (sourceId === undefined) return [];
  const found: number[] = [];
  for (const product of walk(placementGraph(source.dataStore, null), sourceId)) {
    const roomId = source.ownerIds.get(product);
    if (roomId !== undefined && !view?.isDeleted(roomId)) found.push(roomId);
  }
  return found;
}

export function roomPlacementDependents(store: IfcDataStore, view: MutablePropertyView | null, id: number): Iterable<number> {
  const source = roomSymbolicSource(store);
  return roomPlacementProducts(store, view, id, (graph, root) => (source ? portableChildren(source.dataStore, root) : null) ?? graph.dependents([root]));
}

export function roomPlacementCarriers(store: IfcDataStore, view: MutablePropertyView | null, id: number): Iterable<number> {
  const source = roomSymbolicSource(store);
  return roomPlacementProducts(store, view, id, (graph, child) => [...graph.carriers(child)]
    .filter((carrier) => !source || (portableChildren(source.dataStore, carrier)?.has(child) ?? true)));
}
