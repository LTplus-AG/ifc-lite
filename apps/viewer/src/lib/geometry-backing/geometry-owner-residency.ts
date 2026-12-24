/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { MeshData } from '@ifc-lite/geometry';
import type { SceneContents } from '@ifc-lite/renderer';
import type { ReleasedExportGeometry } from './export-readback';
import { GeometryUnavailableError, meshIsResident } from './geometry-readback';

export type GeometryOwnerScene = Partial<Pick<SceneContents, 'getInstancedModelIndices'>>
  & { isGeometryDataReleased?: () => boolean; getReleasedInstanceModelIndices?: () => number[] };

/**
 * Whether this model's instances were released. Shapes of another model that join after a release make the
 * scene as a whole resident again, but not the instances that were released before.
 */
export function modelInstancesReleased(scene: GeometryOwnerScene | undefined, modelIndex: number): boolean {
  return scene?.getReleasedInstanceModelIndices?.().includes(modelIndex) ?? false;
}

/** Whether what this model's instances give in the scene now is empty: they were released, alone or with the whole scene. */
function sceneInstancesReleased(scene: GeometryOwnerScene | undefined, modelIndex: number): boolean {
  if (!scene?.isGeometryDataReleased?.()) return modelInstancesReleased(scene, modelIndex);
  return scene.getInstancedModelIndices?.().includes(modelIndex) ?? false;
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

/**
 * Refuse to take the instances of a model from the scene that were released after `prepared` was read (#14902): the
 * scene leaves them out without a word. `modelIndex`: the only model that is asked for, otherwise all of the scope.
 */
export function assertInstancesHeld(
  prepared: ReleasedExportGeometry, scene: GeometryOwnerScene | undefined, modelIndex: number | undefined, owners: ReadonlyMap<string, number>,
): void {
  for (const index of modelIndex === undefined ? prepared.scopeModelIndices : [modelIndex]) {
    if (!prepared.scopeModelIndices.has(index) || prepared.readModelIndices.has(index) || !sceneInstancesReleased(scene, index)) continue;
    const modelId = [...owners].find(([, owner]) => owner === index)?.[0];
    throw new GeometryUnavailableError(`Repeated shapes of model ${modelId ?? index} were released before they were exported`, modelId);
  }
}
