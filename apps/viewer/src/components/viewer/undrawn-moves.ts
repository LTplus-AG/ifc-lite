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
const found = new WeakMap<readonly MeshData[], { length: number; idOffset: number; ids: ReadonlySet<number>; shapes: MeshData[] }>();
/** More elements than a drag moves are a storey switch, which is asked once: that is not kept. */
const KEPT_IDS = 1000;

/** The shapes of `ids` in the model. The steps of a drag ask for the same ones, so only the first goes through the list. */
function shapesOf({ geometryResult, idOffset }: FederatedModel, ids: ReadonlySet<number>): readonly MeshData[] {
  const list = geometryResult?.meshes;
  if (!list) return [];
  const last = found.get(list);
  if (last && last.length === list.length && last.idOffset === idOffset && last.ids.size === ids.size && [...ids].every((id) => last.ids.has(id))) return last.shapes;
  const shapes: MeshData[] = [];
  for (const mesh of list) if (ids.has(mesh.expressId)) shapes.push(mesh);
  if (ids.size <= KEPT_IDS) found.set(list, { length: list.length, idOffset, ids, shapes });
  return shapes;
}

const mergedByMeshList = new WeakMap<readonly MeshData[], { length: number; idOffset: number; ids: ReadonlySet<number> }>();

/** Cache shared membership independently of the current selection and its dedicated arrays. */
function mergedIds(meshes: readonly MeshData[], idOffset: number): ReadonlySet<number> {
  const cached = mergedByMeshList.get(meshes);
  if (cached?.length === meshes.length && cached.idOffset === idOffset) return cached.ids;
  const ids = new Set<number>();
  for (const mesh of meshes) {
    if (!hostsOtherEntities(mesh)) continue;
    ids.add(mesh.expressId);
    for (const id of mesh.entityIds ?? []) ids.add(id);
  }
  mergedByMeshList.set(meshes, { length: meshes.length, idOffset, ids });
  return ids;
}

/**
 * The shapes of `ids` in the store that the scene does not write. `owns`: whether a model has an element, made in the
 * session or not. A drag asks this on every step, so the meshes of a model are only walked if it can have such a shape.
 */
export function undrawnShapes(
  models: Models, ids: Iterable<number>, owns: (modelId: string, id: number) => boolean, scene: SceneHolds,
): MeshData[] {
  const missed = [...ids].filter((id) => scene.partial || !scene.ids.has(id));
  const shapes: MeshData[] = [];
  if (missed.length === 0) return shapes;
  // An element no model knows as its own yet can be in any of them.
  const unowned = new Set(missed.filter((id) => ![...models.keys()].some((modelId) => owns(modelId, id))));
  for (const [modelId, model] of models) {
    // Otherwise the scene holds all ordinary shapes of a model it shows, so an element it did not write has none.
    const drawnOtherwise = (id: number) => !scene.partial && model.visible !== false
      && (scene.instanced(id) || getGpuParametricEntityIds(modelId)?.has(id) === true);
    const wanted = new Set(missed.filter((id) => (unowned.has(id) || owns(modelId, id)) && !drawnOtherwise(id)));
    if (wanted.size === 0) continue;
    for (const mesh of shapesOf(model, wanted)) if (!hostsOtherEntities(mesh)) shapes.push(mesh);
  }
  return shapes;
}

/** Run `write` once for each vertex array of the {@link undrawnShapes}. Returns how many arrays were written. */
export function writeUndrawn(
  models: Models, ids: Iterable<number>, owns: (modelId: string, id: number) => boolean, scene: SceneHolds,
  beforeWrite: (mesh: MeshData) => void, write: (mesh: MeshData) => void, warnIfMerged = false,
): number {
  const requested = [...ids];
  if (warnIfMerged && requested.length) {
    const modelIds = [...models.keys()];
    const unowned = new Set(requested.filter((id) => !modelIds.some((other) => owns(other, id))));
    for (const [modelId, model] of models) {
      const list = model.geometryResult?.meshes;
      if (!list) continue;
      const candidates = requested.filter((id) => unowned.has(id) || owns(modelId, id));
      if (!candidates.length) continue;
      const merged = mergedIds(list, model.idOffset);
      if (candidates.some((id) => merged.has(id))) {
        notice(modelId, 'remesh.refused.colourMerged');
      }
    }
  }

  const written = new Set(scene.arrays);
  let count = 0;
  for (const mesh of undrawnShapes(models, requested, owns, scene)) {
    materializeCompactMesh(mesh); // its records describe the place before
    if (mesh.positions.length === 0 || written.has(mesh.positions)) continue;
    beforeWrite(mesh);
    write(mesh);
    written.add(mesh.positions);
    count++;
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
