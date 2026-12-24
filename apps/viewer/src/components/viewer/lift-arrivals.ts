/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '@ifc-lite/geometry';
import { writeShapes } from '@/lib/geometry-backing/moved-shapes';
import { bringToLevel } from '@/lib/held-lift';
import { sceneLevelY } from '@/lib/level-arrival';
import { getViewerStoreApi, settledStoreOf } from '@/store';

const NO_LIFT: ReadonlyMap<number, number> = new Map();

/**
 * Bring the store's meshes to the lifts the scene holds, right before they are uploaded (#14935). The write
 * goes into the store's arrays, as every move of the scene does: clash detection and exports read those, and
 * a lift that only a copy for the scene carried would be missing there. Panels that still show the
 * state before an edit keep their copy.
 */
export function liftArrivals(meshes: readonly MeshData[], sceneLevel: ReadonlyMap<number, number> = NO_LIFT): void {
  const settled = settledStoreOf(getViewerStoreApi());
  writeShapes((mesh) => settled.preserveMeshBuffers(mesh, false), (write) => bringToLevel(meshes, sceneLevel, write));
}

/** The same for every model, after a step that may have put arrays back without a new upload (a cancelled or failed alignment). */
export function liftStoreToScene(): void {
  const state = getViewerStoreApi().getState(), level = sceneLevelY(state);
  for (const { geometryResult } of state.models.values()) if (geometryResult) liftArrivals(geometryResult.meshes, level);
}
