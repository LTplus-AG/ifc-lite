/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { StoreEditor, type MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { placementGraph } from '@/lib/model-placement/placement-dependents';
import { originalId, roomAddedPlacements } from './room-added-placements';
import { roomSymbolicSource } from './room-symbolic-source';
import { createModelMutationView } from '@/utils/model-mutation-view';
import { writePlacement } from './placement-into-file';
import type { Vec3 } from './placement-point';

/** The owner already wrote into its live graph. A guest tries the same write on
 * a detached view of the baked baseline, so both the change and any ownership
 * split participate in admission. Null means a display-only edit. Elements
 * added since the share are laid over that baseline where they take part. */
export function guestChildren(
  store: IfcDataStore, view: MutablePropertyView | null, id: number, from: Vec3, move: Vec3, writerYaw: number,
): ReadonlySet<number> | null {
  const source = roomSymbolicSource(store);
  const file = source?.dataStore ?? store;
  const added = source ? roomAddedPlacements(store, source) : null;
  const root = source ? originalId(source.ownerIds, id) ?? added?.toDraft.get(id) : id;
  if (root === undefined || !move.every(Number.isFinite) || !Number.isFinite(writerYaw)) return null;
  const base = !source ? view : added && (added.carrying.has(root) || added.toRoom.has(root)) ? added.view : null;
  const draft = base ? base.snapshotForInspection() : createModelMutationView(file, 'portable-placement');
  const editor = new StoreEditor(file, draft);
  // Reconstruct the accepted position before converting the actual delta to
  // native units. Two representable endpoints can have an unwritable delta.
  if (from.some(value => value !== 0) && !writePlacement(file, draft, editor, root, from, 0)) return null;
  if (!writePlacement(file, draft, editor, root, move, writerYaw)) return null;
  const children = placementGraph(file, draft).dependents([root]);
  if (!source) return children;
  const found = new Set<number>();
  for (const product of children) {
    const roomId = source.ownerIds.get(product) ?? added?.toRoom.get(product);
    if (roomId !== undefined && !view?.isDeleted(roomId)) found.add(roomId);
  }
  return found;
}

export function roomPlacementCarriers(store: IfcDataStore, view: MutablePropertyView | null, id: number): Iterable<number> {
  const source = roomSymbolicSource(store);
  if (!source) return placementGraph(store, view).carriers(id);
  const added = roomAddedPlacements(store, source);
  const child = originalId(source.ownerIds, id) ?? added?.toDraft.get(id);
  if (child === undefined) return [];
  const found: number[] = [];
  for (const carrier of (added?.graph ?? placementGraph(source.dataStore, null)).carriers(child)) {
    const roomId = source.ownerIds.get(carrier) ?? added?.toRoom.get(carrier);
    if (roomId !== undefined && !view?.isDeleted(roomId)) found.push(roomId);
  }
  return found;
}
