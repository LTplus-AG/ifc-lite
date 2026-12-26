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
import { notice } from '@/lib/remesh/remesh-notices';
import { getGpuParametricEntityIds } from '@/store/gpuParametricQueue';
import type { FederatedModel } from '@/store/types';

type Models = ReadonlyMap<string, FederatedModel>;

/** What the scene did with the elements that move. */
export interface SceneHolds {
  /** The elements whose ordinary shapes it wrote, and the arrays it wrote for them. */
  ids: ReadonlySet<number>;
  arrays: ReadonlySet<Float32Array>;
  /** Whether it draws the element as a repeated shape. */
  instanced(id: number): boolean;
  /** Shapes were released on this page: it may lack some shapes of an element it wrote others of, or draws repeated. */
  partial: boolean;
}

/** The shapes found for the last elements asked for, per list. A replaced or removed shape makes a new list. */
interface UndrawnShapes { shapes: MeshData[]; merged: boolean }
const found = new WeakMap<readonly MeshData[], UndrawnShapes & { length: number; idOffset: number; ids: ReadonlySet<number>; checkedMerged: boolean }>();
/** More elements than a drag moves are a storey switch, which is asked once: that is not kept. */
const KEPT_IDS = 1000;

/** The shapes of `ids` in the model. The steps of a drag ask for the same ones, so only the first goes through the list. */
function shapesOf({ geometryResult, idOffset }: FederatedModel, ids: ReadonlySet<number>, checkMerged: boolean): UndrawnShapes {
  const list = geometryResult?.meshes;
  if (!list) return { shapes: [], merged: false };
  const last = found.get(list);
  if (last && (!checkMerged || last.checkedMerged) && last.length === list.length && last.idOffset === idOffset
    && last.ids.size === ids.size && [...ids].every((id) => last.ids.has(id))) return last;
  const shapes: MeshData[] = [];
  let merged = false;
  for (const mesh of list) {
    const wanted = ids.has(mesh.expressId);
    if (wanted) shapes.push(mesh);
    if (checkMerged && !merged && (wanted || mesh.entityIds?.some((id) => ids.has(id))) && hostsOtherEntities(mesh)) merged = true;
  }
  if (ids.size <= KEPT_IDS) found.set(list, { length: list.length, idOffset, ids, shapes, merged, checkedMerged: checkMerged });
  return { shapes, merged };
}

/**
 * Run `write` once for each vertex array of `ids` in the store that the scene did not write. `owns`: whether a model has
 * an element, made in the session or not. A drag asks this on every step, so the meshes of a model are only walked if it
 * can have such a shape. Returns how many arrays were written.
 */
export function writeUndrawn(
  models: Models, ids: Iterable<number>, owns: (modelId: string, id: number) => boolean, scene: SceneHolds,
  beforeWrite: (mesh: MeshData) => void, write: (mesh: MeshData) => void, warnIfMerged = false,
): number {
  // A moved product can have both a dedicated shape and vertices in a shared mesh.
  // Check its shared membership even when the scene already wrote the dedicated arrays.
  const requested = [...ids].filter((id) => warnIfMerged || scene.partial || !scene.ids.has(id));
  if (requested.length === 0) return 0;
  // An element no model knows as its own yet can be in any of them.
  const modelIds = [...models.keys()];
  const unowned = new Set(requested.filter((id) => !modelIds.some((modelId) => owns(modelId, id))));
  const written = new Set(scene.arrays);
  let count = 0;
  for (const [modelId, model] of models) {
    // Otherwise the scene holds all ordinary shapes of a model it shows, so an element it did not write has none.
    const drawnOtherwise = (id: number) => !scene.partial && model.visible !== false
      && (scene.instanced(id) || getGpuParametricEntityIds(modelId)?.has(id) === true);
    const wanted = new Set(requested.filter((id) => unowned.has(id) || owns(modelId, id)));
    if (wanted.size === 0) continue;
    const { shapes, merged } = shapesOf(model, wanted, warnIfMerged);
    if (warnIfMerged && merged) notice(modelId, 'remesh.refused.colourMerged');
    for (const mesh of shapes) {
      const id = mesh.expressId;
      if ((!scene.partial && scene.ids.has(id)) || drawnOtherwise(id)) continue;
      if (hostsOtherEntities(mesh)) continue;
      materializeCompactMesh(mesh); // its records describe the place before
      if (mesh.positions.length === 0 || written.has(mesh.positions)) continue;
      beforeWrite(mesh);
      write(mesh);
      written.add(mesh.positions);
      count++;
    }
  }
  return count;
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
