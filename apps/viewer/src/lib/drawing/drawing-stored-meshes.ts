/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Read back OPFS-stored flat meshes for 2D section drawings and extra section
 * caps (#14770), through the canonical PR #14831 readback helpers.
 */

import type { MeshData } from '@ifc-lite/geometry';
import { copyMeshShell } from '@ifc-lite/geometry/compact';
import {
  assertBoundInPlace,
  assertModelShapesComplete,
  bindStoredModels,
  liveFlatMeshesForCpu,
  mergeStoredFlatMeshes,
  readStoredModels,
  type StoredBinding,
  type StoredMeshes,
} from '@/lib/geometry-backing/stored-flat-meshes';
import { awaitStoredSceneRead } from '@/lib/geometry-backing/stored-scene-read';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { placedMesh } from '@/lib/model-placement/placed-geometry';
import { displayedTranslation } from '@/lib/model-placement/state';
import { useViewerStore } from '@/store';

export interface DrawingStoredMeshes {
  readonly bound: StoredBinding;
  readonly stored: StoredMeshes;
  readonly meshes: readonly MeshData[];
}

function stampAndPlace(mesh: MeshData, modelIndex: number, translation: ReturnType<typeof displayedTranslation>): MeshData {
  let stamped = mesh;
  if (mesh.modelIndex !== modelIndex) {
    stamped = copyMeshShell(mesh);
    stamped.modelIndex = modelIndex;
  }
  return placedMesh(stamped, translation);
}

/**
 * Bind and read stored flat meshes for all visible reopened models, merging
 * them with `residentMeshes` (which are already in the placed view frame).
 * Returns `null` when no visible model keeps flat meshes stored or the request
 * was superseded.
 */
export async function readDrawingStoredMeshes(
  residentMeshes: readonly MeshData[],
  isCurrent: () => boolean,
  signal?: AbortSignal,
): Promise<DrawingStoredMeshes | null> {
  await awaitStoredSceneRead(signal);
  if (!isCurrent() || signal?.aborted) return null;
  const initial = useViewerStore.getState();
  const visibleIds = [...initial.models].filter(([, model]) => model.visible !== false).map(([id]) => id);
  const bound = bindStoredModels(visibleIds);
  if (!bound) return null;

  const stored = await readStoredModels(bound, () => !isCurrent() || Boolean(signal?.aborted));
  if (!isCurrent() || signal?.aborted) return null;
  assertBoundInPlace(bound);

  const state = useViewerStore.getState();
  const indices = modelIndices(state.models);
  // Partition any resident colour-merged meshes once before the loop so every
  // element in `residentPartitioned` is single-owner and `mergeStoredFlatMeshes`
  // appends it 1:1 after this model's stored meshes.
  const fallbackModelId = stored.flat.keys().next().value ?? state.models.keys().next().value ?? '';
  const residentPartitioned = liveFlatMeshesForCpu(state, fallbackModelId, residentMeshes);
  const storedPlaced: MeshData[] = [];
  for (const [modelId, read] of stored.flat) {
    const merged = mergeStoredFlatMeshes(state, modelId, read, residentPartitioned);
    const storedCount = merged.length - residentPartitioned.length;
    const modelIndex = indices.get(modelId) ?? 0;
    const translation = displayedTranslation(state.modelPlacement, modelId);
    for (let i = 0; i < storedCount; i++) {
      storedPlaced.push(stampAndPlace(merged[i], modelIndex, translation));
    }
  }
  const meshes = [...storedPlaced, ...residentPartitioned];
  const loaded: DrawingStoredMeshes = { bound, stored, meshes };
  verifyDrawingStoredMeshes(loaded);
  return loaded;
}

/** Verify bound reopened models did not move, change, or lose instanced shapes during the cut. */
export function verifyDrawingStoredMeshes(loaded: DrawingStoredMeshes): void {
  assertBoundInPlace(loaded.bound);
  const state = useViewerStore.getState();
  for (const modelId of loaded.stored.flat.keys()) {
    const model = state.models.get(modelId);
    if (model && model.visible !== false) {
      assertModelShapesComplete(state, model, loaded.meshes, loaded.meshes.length, true);
    }
  }
}
