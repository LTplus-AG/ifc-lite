/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ViewerState } from '@/store/index.js';
import { placementFor } from './state.js';

/** Metres in the renderer's Y-up axes. */
export type Move = readonly [number, number, number];

/**
 * A move in the axes of a model's own file, as the model's federation alignment
 * turns and scales it. A reprojection does that a little differently at every
 * place. It is taken at the middle of the model.
 */
export function alignedMove(state: Pick<ViewerState, 'models'>, modelId: string, [x, y, z]: Move): [number, number, number] {
  const model = state.models?.get(modelId), map = model?.instanceAlignment?.frame.map;
  const box = map && (model?.preAlignment?.coordinateInfo ?? model?.geometryResult?.coordinateInfo)?.shiftedBounds;
  if (!map || !box) return [x, y, z];
  const c = [(box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, (box.min.z + box.max.z) / 2];
  const from = map(c[0], c[1], c[2]), to = map(c[0] + x, c[1] + y, c[2] + z);
  return from && to ? [to[0] - from[0], to[1] - from[1], to[2] - from[2]] : [x, y, z];
}

/** Whether the model stands turned in the scene, so that its file's axes are not the scene's. */
export function isTurned(state: Pick<ViewerState, 'models' | 'modelPlacement'>, modelId: string): boolean {
  const [x, , z] = displayedMove(state, modelId, [1, 0, 0]);
  return Math.abs(Math.atan2(z, x)) > 1e-3; // under a millimetre per metre nobody sees it
}

/**
 * How a move in the axes of a model's own file shows in the scene (#14907).
 *
 * An edit is saved in the file's axes, but the model may be drawn turned and
 * scaled by its federation alignment and turned by its heading, so the move has
 * to go the same way. Where nothing turns the model, it comes back unchanged.
 */
export function displayedMove(state: Pick<ViewerState, 'models' | 'modelPlacement'>, modelId: string, move: Move): [number, number, number] {
  const [x, y, z] = alignedMove(state, modelId, move);
  const angle = state.modelPlacement ? placementFor(state.modelPlacement, modelId).rotation.angle : 0;
  if (angle === 0) return [x, y, z];
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return [x * cos + z * sin, y, z * cos - x * sin];
}
