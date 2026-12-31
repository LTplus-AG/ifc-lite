/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Wall joins of someone who joined a shared room (#14903).
 *
 * The owner's file has the records of its own walls, and an edit of a joiner to one of those is not in the owner's
 * STEP export. So a join may only change walls that were drawn in the room. A wall of the file can still be the one a
 * new wall ends on, because that wall keeps its body and its Axis; at a corner both walls change, so there is no join.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { readWallJoinTarget, type WallJoinRead } from '@ifc-lite/create';
import { isFileRecordPath } from '@/lib/collab/room-hosted.js';
import { pathForEntity } from '@/lib/collab/entity-paths.js';
import type { WallAxis } from '@/lib/snap/sources/semantic.js';
import { AnchorEntityReader } from '../../../../../packages/create/src/in-store/resolve-anchor.js';
import type { ViewerState } from '../index.js';

type Row = { get(key: string): unknown };
const IDENTITY = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];

/** Whether this is the model of someone who joined, with the records a new wall needs. */
export const isJoinedRoom = (store: IfcDataStore): boolean => !!store.sharedFile && !store.sharedFile.fileUnavailable;

/** Whether a record of a wall's shape was drawn in the room. One without a path is not taken for one. */
export function ownsRoomRecord(store: IfcDataStore, id: number): boolean {
  if (!store.sharedFile?.records.has(id)) return true;
  const path = pathForEntity(store, id);
  return path !== null && !isFileRecordPath(path);
}

/** Whether the room shows this wall elsewhere than its IFC placement says: a move in a room is a transform beside it. */
export function isMoved(state: ViewerState, store: IfcDataStore, wallId: number): boolean {
  const path = pathForEntity(store, wallId);
  const row = path === null ? undefined : state.collabSession?.doc.getMap('entities').get(path) as Row | undefined;
  const matrix = (part: string, key: string) =>
    ((row?.get(part) as Row | undefined)?.get(key) as { transform?: unknown } | undefined)?.transform;
  const now = matrix('attributes', 'usd::xformop');
  return now !== undefined && JSON.stringify(now) !== JSON.stringify(matrix('meta', 'placementBaseline') ?? IDENTITY);
}

/**
 * The axes of the storey's walls that `placed` could join. A rebuilt model has no STEP index for the plan reader the
 * owner's walls come from, so these are read from the records the room shares. Only walls in the frame of `placed` can
 * join it, so their ends compare directly.
 */
export function roomWallAxes(
  state: ViewerState, store: IfcDataStore, view: MutablePropertyView | undefined, storeyId: number, placed: WallJoinRead, scale: number,
): WallAxis[] {
  const reader = new AnchorEntityReader(store, view), axes: WallAxis[] = [];
  for (const type of ['IFCWALL', 'IFCWALLSTANDARDCASE']) {
    for (const id of reader.ids(type)) {
      // @raw-entity-enumeration-ok ids come from the effective reader; a joined room holds containment only here, and authored walls are registered in it
      if (id === placed.wallId || store.spatialHierarchy?.elementToStorey.get(id) !== storeyId || isMoved(state, store, id)) continue;
      const other = readWallJoinTarget(store, view, id, scale);
      if (other && other.parentPlacementId === placed.parentPlacementId) axes.push({ expressId: id, a: other.wall.start, b: other.wall.end });
    }
  }
  return axes;
}
