/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EntityWorldAabb } from '@ifc-lite/geometry';
import { hostsOtherEntities } from '@ifc-lite/renderer/core';
import type { ViewerState } from '@/store/index.js';
import { alignedMove, displayedMove, type Move } from './displayed-move.js';
import { modelRotationBaker } from './rotation-bake.js';

type MoveState = Pick<ViewerState, 'models' | 'modelPlacement' | 'setPendingMeshTranslations'>;

/** A stored copy of a mesh, moved. The arrays belong to the copy, so they are written in place. */
export function moveStoredCopy(positions: Float32Array, box: EntityWorldAabb | undefined, [x, y, z]: Move): EntityWorldAabb | undefined {
  for (let i = 0; i < positions.length; i += 3) { positions[i] += x; positions[i + 1] += y; positions[i + 2] += z; }
  return box && { min: [box.min[0] + x, box.min[1] + y, box.min[2] + z], max: [box.max[0] + x, box.max[1] + y, box.max[2] + z] };
}

/**
 * Show an element where an edit put it. `move` is in the axes of the model's
 * file, metres, Y-up (#14907).
 *
 * The renderer moves the drawn mesh. A re-alignment and a new heading start
 * over from stored copies of it, so the copies move too, each in its own axes;
 * otherwise the element would jump back while the saved file keeps the move.
 * If one of them starts over before the move is drawn, `settleQueuedMoves`
 * draws it first.
 */
export function moveElementMesh(state: MoveState, modelId: string, globalId: number, move: Move): void {
  const model = state.models?.get(modelId), stored = model?.preAlignment;
  const aligned = alignedMove(state, modelId, move);
  model?.geometryResult?.meshes.forEach((mesh, i) => {
    // The renderer leaves a mesh alone that also holds other elements.
    if (mesh.expressId !== globalId || hostsOtherEntities(mesh)) return;
    if (stored?.positions[i]) stored.geometryAabbs[i] = moveStoredCopy(stored.positions[i], stored.geometryAabbs[i], move);
    const unturned = modelRotationBaker.storedCopy(mesh);
    if (unturned) unturned.geometryAabb = moveStoredCopy(unturned.positions, unturned.geometryAabb, aligned);
  });
  state.setPendingMeshTranslations(new Map([[globalId, displayedMove(state, modelId, move)]]), modelId);
}
