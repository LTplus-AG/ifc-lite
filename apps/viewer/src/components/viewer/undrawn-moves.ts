/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Moves and turns of elements whose ordinary shapes the scene does not hold, such as those of a hidden model (#14952).
 *
 * The scene moves the store's arrays through the shapes it holds, and a queued move is consumed once. So what it does
 * not hold is written here, in the same step: clash detection and exports read the store, and showing the model
 * uploads it. Released shapes have no arrays to write; repeated ones stay in the scene while their model is hidden.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { materializeCompactMesh } from '@ifc-lite/geometry/compact';
import { hostsOtherEntities } from '@ifc-lite/renderer/core';
import { getGpuParametricEntityIds } from '@/store/gpuParametricQueue';
import type { FederatedModel } from '@/store/types';

type Models = ReadonlyMap<string, FederatedModel>;

const covers = ({ idOffset, maxExpressId }: FederatedModel, id: number) =>
  id >= (idOffset ?? 0) && id <= (maxExpressId ? (idOffset ?? 0) + maxExpressId : Infinity);

/**
 * Run `write` once for each vertex array of `ids` in the store that the scene does not hold. `held`: the elements whose
 * ordinary shapes it does. `instanced`: its repeated shapes. A drag asks this on every step, so the meshes of a model
 * are only walked if it can have such a shape. Returns how many arrays were written.
 */
export function writeUndrawn(
  models: Models, ids: Iterable<number>, held: ReadonlySet<number>, instanced: (id: number) => boolean,
  beforeWrite: (mesh: MeshData) => void, write: (mesh: MeshData) => void,
): number {
  const missed = [...ids].filter((id) => !held.has(id));
  if (missed.length === 0) return 0;
  // An element made in the session lies above every file's range: any model can have it.
  const unlisted = new Set(missed.filter((id) => ![...models.values()].some((model) => covers(model, id))));
  const written = new Set<Float32Array>();
  for (const [modelId, model] of models) {
    const drawnOtherwise = (id: number) => model.visible !== false && (instanced(id) || getGpuParametricEntityIds(modelId)?.has(id) === true);
    const wanted = new Set(missed.filter((id) => (unlisted.has(id) || covers(model, id)) && !drawnOtherwise(id)));
    if (wanted.size === 0) continue;
    for (const mesh of model.geometryResult?.meshes ?? []) {
      if (!wanted.has(mesh.expressId) || hostsOtherEntities(mesh)) continue;
      materializeCompactMesh(mesh); // its records describe the place before
      if (mesh.positions.length === 0 || written.has(mesh.positions)) continue;
      beforeWrite(mesh);
      write(mesh);
      written.add(mesh.positions);
    }
  }
  return written.size;
}

export function translateMesh({ positions }: MeshData, [dx, dy, dz]: readonly [number, number, number]): void {
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] += dx;
    positions[i + 1] += dy;
    positions[i + 2] += dz;
  }
}

/** The turn of `Scene.rotateMeshesForEntity`. */
export function rotateMesh(mesh: MeshData, angle: number, pivot: readonly [number, number, number]): void {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const turn = (values: Float32Array, px: number, pz: number) => {
    for (let i = 0; i < values.length; i += 3) {
      const dx = values[i] - px, dz = values[i + 2] - pz;
      values[i] = px + dx * cos + dz * sin;
      values[i + 2] = pz - dx * sin + dz * cos;
    }
  };
  turn(mesh.positions, pivot[0] - (mesh.origin?.[0] ?? 0), pivot[2] - (mesh.origin?.[2] ?? 0));
  if (mesh.normals) turn(mesh.normals, 0, 0);
}
