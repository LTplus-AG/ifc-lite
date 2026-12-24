/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import { sourceDisplacement, type InstanceFrame } from '@ifc-lite/renderer/core';
import type { AppliedEntityLevelOffsets } from '@/store/slices/levelDisplaySlice';
import type { FederatedModel } from '@/store/types';
import { getGpuParametricEntityIds } from '@/store/gpuParametricQueue';
import { missingLift } from './held-lift.js';
import { placedMesh } from './model-placement/placed-geometry.js';

/** Stable geometry identity for replacement detection. A second appended piece
 * does not replace the entity; replacement of its first piece does. */
export function modelGeometryRefs(model: FederatedModel): Map<number, object> {
  const refs = new Map<number, object>();
  for (const mesh of model.geometryResult?.meshes ?? []) {
    if (!refs.has(mesh.expressId)) refs.set(mesh.expressId, mesh);
  }
  const instancedIndex = model.geometryResult?.instancedGeometryHashes;
  if (instancedIndex) for (const id of instancedIndex.keys()) {
    if (!refs.has(id)) refs.set(id, instancedIndex);
  }
  const gpuIds = getGpuParametricEntityIds(model.id);
  if (gpuIds) for (const id of gpuIds) {
    if (!refs.has(id)) refs.set(id, gpuIds);
  }
  return refs;
}

/** Current lifts for renderer arrivals belonging to the same loaded stores.
 * Replacement geometry is pre-lifted at renderer ingress, so retain its old
 * applied Y here even when its mesh identity changed. A new store starts raw.
 */
export function currentLevelYForModels(
  models: ReadonlyMap<string, FederatedModel>,
  applied: AppliedEntityLevelOffsets,
): Map<number, number> {
  const offsets = new Map<number, number>();
  for (const [modelId, entry] of applied) {
    if (models.get(modelId)?.ifcDataStore !== entry.store) continue;
    for (const [globalId, y] of entry.offsets) offsets.set(globalId, y);
  }
  return offsets;
}

/** What says how high the elements in the scene stand. */
export interface SceneLevelState {
  models: ReadonlyMap<string, FederatedModel>;
  appliedEntityLevelOffsets: AppliedEntityLevelOffsets;
  levelOffsetsBeforePending: AppliedEntityLevelOffsets | null;
}

/**
 * The lifts the scene holds now. A new lift is recorded as applied at once, but reaches the scene as a
 * waiting move: an upload before that must arrive at the old height, or the move lifts it twice (#14935).
 */
export function sceneLevelY(state: SceneLevelState): Map<number, number> {
  return currentLevelYForModels(state.models, state.levelOffsetsBeforePending ?? state.appliedEntityLevelOffsets);
}

/**
 * Meshes read back from storage, at the current Exploded lift: what each one lacks of it goes into a
 * renderer-owned wrapper, and the source mesh and its vertex arrays stay untouched. The store's own meshes
 * are lifted in place instead (`bringToLevel`). Translation keys are global IDs, as are mesh IDs.
 */
export function placeNewMeshesAtCurrentLevel(
  meshes: MeshData[],
  currentLevelY: ReadonlyMap<number, number>,
): MeshData[] {
  return meshes.map((mesh) => {
    const dy = missingLift(mesh, currentLevelY);
    return dy === 0 ? mesh : placedMesh(mesh, [0, 0, dy]);
  });
}

/** What lifts `instance` by `dy` metres on screen, before `frame`, the alignment it is drawn in. In the render frame (Y up). */
export function liftInShard({ transform: t }: DecodedInstancedShard['instances'][number], dy: number, frame?: InstanceFrame | null): [number, number, number] {
  return frame ? sourceDisplacement(frame.map, [t[3], t[11], -t[7]], [0, dy, 0]) : [0, dy, 0];
}

/** Apply Exploded lifts to instances in a newly decoded shard. They go into `offset` (IFC Z-up), beside the f32
 * transform: far from the origin that has no room for them, and the stored copy keeps the exact lift.
 * IDs must be globalized before this is called. Instances of `except` are left where they are.
 * `frame`: the alignment the shard is about to be drawn in, which is applied after the lift; the lift is
 * written so that it still shows as `dy` metres (#14862).
 */
export function liftNewInstancedOccurrences(
  shard: DecodedInstancedShard,
  currentLevelY: ReadonlyMap<number, number>,
  frame?: InstanceFrame | null,
  except?: { has(id: number): boolean },
): void {
  if (currentLevelY.size === 0) return;
  for (const instance of shard.instances) {
    if (except?.has(instance.entityId)) continue;
    const dy = currentLevelY.get(instance.entityId);
    if (dy === undefined || dy === 0) continue;
    const [x, y, z] = liftInShard(instance, dy, frame), [ox, oy, oz] = instance.offset ?? [0, 0, 0];
    instance.offset = [ox + x, oy - z, oz + y];
  }
}
