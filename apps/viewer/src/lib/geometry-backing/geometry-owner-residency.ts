/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { MeshData } from '@ifc-lite/geometry';
import type { SceneContents } from '@ifc-lite/renderer';
import { meshIsResident } from './geometry-readback';

export type GeometryOwnerScene = Partial<Pick<SceneContents, 'getInstancedModelIndices'>>
  & { isGeometryDataReleased?: () => boolean; getReleasedInstanceModelIndices?: () => number[] };

/**
 * Whether this model's instances were released. Shapes of another model that join after a release make the
 * scene as a whole resident again, but not the instances that were released before.
 */
export function modelInstancesReleased(scene: GeometryOwnerScene | undefined, modelIndex: number): boolean {
  return scene?.getReleasedInstanceModelIndices?.().includes(modelIndex) ?? false;
}

/** Flat pieces and GPU instance ownership must both be checked per model. */
export function geometryOwnerNeedsReadback(
  meshes: readonly MeshData[], scene: GeometryOwnerScene | undefined, modelIndex: number,
): boolean {
  if (!meshes.every(meshIsResident)) return true;
  if (!scene?.isGeometryDataReleased?.()) return modelInstancesReleased(scene, modelIndex);
  // Hosts lacking ownership information cannot prove that instances are resident.
  return typeof scene.getInstancedModelIndices !== 'function'
    || scene.getInstancedModelIndices().includes(modelIndex);
}
