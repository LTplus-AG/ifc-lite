/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import type { ViewerState } from '@/store/index.js';
// Not through `placement-core`: the store loads this at startup, and the edits there bring half of `create` along.
import { readPlacementAttributes } from '../../../../../packages/create/src/in-store/edit/placement-read.js';
import { asExpressIdRef } from '../../../../../packages/create/src/in-store/edit/placement-reference.js';
import { axis3d } from '../../../../../packages/create/src/in-store/host-geometry-frame.js';
import type { Move } from './displayed-move.js';
import { moveInModelAxes } from './parent-axes.js';

/**
 * Takes a move along the axes of a storey (IFC, Z-up) into the axes of the model as
 * the renderer has them (Y-up). A copy is offset along its storey, whatever
 * its source is placed against (#14913). Without a storey it is the model's own.
 */
export function storeyMoveInModel(
  state: Pick<ViewerState, 'models' | 'mutationViews'>, modelId: string, storeyId: number | undefined,
): (move: Move) => [number, number, number] {
  const store = state.models.get(modelId)?.ifcDataStore, view = state.mutationViews.get(modelId);
  if (storeyId === undefined || !store || !view) return ([x, y, z]) => [x, z, -y];
  const read = (id: number) => readPlacementAttributes(store, view, view, id);
  const entity = (id: number) => {
    const attributes = read(id), type = view.getNewEntity(id)?.type ?? store.getEntity(id)?.type;
    return attributes && type ? { type, attributes } : null;
  };
  const placement = asExpressIdRef(read(storeyId)?.[5]);
  const own = placement === null ? null : axis3d({ entity }, read(placement)?.[1]);
  return ([x, y, z]) => moveInModelAxes(state, modelId, storeyId, own
    ? [0, 1, 2].map((i) => own.x[i] * x + own.y[i] * y + own.z[i] * z) as [number, number, number] : [x, y, z]);
}

export interface Box { min: readonly [number, number, number]; max: readonly [number, number, number] }

/**
 * How far `meshes` and `boxes` reach along `axis`, counted in `axis` itself: a
 * metre of the file, as the model's alignment turned and scaled it. 0 without geometry.
 */
export function extentAlong(axis: Move, meshes: readonly Pick<MeshData, 'positions' | 'origin'>[], boxes: readonly Box[]): number {
  const [ax, ay, az] = axis, length2 = ax * ax + ay * ay + az * az;
  let min = Infinity, max = -Infinity;
  const take = (x: number, y: number, z: number) => {
    const along = x * ax + y * ay + z * az;
    if (along < min) min = along;
    if (along > max) max = along;
  };
  for (const { positions, origin = [0, 0, 0] } of meshes) {
    for (let i = 0; i + 2 < positions.length; i += 3) take(positions[i] + origin[0], positions[i + 1] + origin[1], positions[i + 2] + origin[2]);
  }
  for (const { min: a, max: b } of boxes) for (const x of [a[0], b[0]]) for (const y of [a[1], b[1]]) for (const z of [a[2], b[2]]) take(x, y, z);
  return max > min && length2 > 0 ? (max - min) / length2 : 0;
}
