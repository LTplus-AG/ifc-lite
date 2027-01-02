/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ViewerState } from '@/store/index.js';
import { resolveMoveInModelAxes as moveInModelAxes } from '@/store/slices/mutationRuntimeBridge.entry';
import { placementFor } from './state.js';

/** Metres in the renderer's Y-up axes. */
export type Move = readonly [number, number, number];

/**
 * A move in the axes of a model's own file, as the model's federation alignment
 * turns and scales it. A reprojection does that a little differently at every
 * place, so `at` is where the element stands before the move, in the model's
 * own render frame. For a direction alone the middle of the model will do.
 */
export function alignedMove(state: Pick<ViewerState, 'models'>, modelId: string, [x, y, z]: Move, at?: Move | null): [number, number, number] {
  const model = state.models?.get(modelId), map = model?.instanceAlignment?.frame.map;
  const box = map && (model?.preAlignment?.coordinateInfo ?? model?.geometryResult?.coordinateInfo)?.shiftedBounds;
  if (!map || !box) return [x, y, z];
  const c = at ?? [(box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, (box.min.z + box.max.z) / 2];
  const from = map(c[0], c[1], c[2]), to = map(c[0] + x, c[1] + y, c[2] + z);
  return from && to ? [to[0] - from[0], to[1] - from[1], to[2] - from[2]] : [x, y, z];
}

type AxesState = Pick<ViewerState, 'models' | 'modelPlacement' | 'mutationViews'>;

/** How a move along the axes an element is edited in (IFC, Z-up) shows in the scene. */
function displayedFileMove(state: AxesState, modelId: string, expressId: number, move: Move): [number, number, number] {
  return displayedMove(state, modelId, moveInModelAxes(state, modelId, expressId, move, true));
}

/** Whether the axes an element is stored in are not the scene's: its model, or a placement above it, is turned. */
export function isTurned(state: AxesState, modelId: string, expressId: number): boolean {
  const unturned: Move[] = [[1, 0, 0], [0, 0, -1], [0, 1, 0]]; // the file's x, y and z, Y-up
  return unturned.some((axis, i) => {
    const shown = displayedFileMove(state, modelId, expressId, [i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0]);
    const length = Math.hypot(...shown), along = shown[0] * axis[0] + shown[1] * axis[1] + shown[2] * axis[2];
    return Math.sqrt(Math.max(0, length * length - along * along)) > 1e-3 * length || along < 0; // under a millimetre per metre nobody sees it
  });
}

/**
 * How a move in the axes of a model's own file shows in the scene (#14907).
 *
 * An edit is saved in the file's axes, but the model may be drawn turned and
 * scaled by its federation alignment and turned by its heading, so the move has
 * to go the same way. Where nothing turns the model, it comes back unchanged.
 */
export function displayedMove(state: Pick<ViewerState, 'models' | 'modelPlacement'>, modelId: string, move: Move, at?: Move | null): [number, number, number] {
  const [x, y, z] = alignedMove(state, modelId, move, at);
  const angle = state.modelPlacement ? placementFor(state.modelPlacement, modelId).rotation.angle : 0;
  if (angle === 0) return [x, y, z];
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return [x * cos + z * sin, y, z * cos - x * sin];
}
