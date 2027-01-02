/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * OPFS stored flat-mesh readback for `usePlanCutDrawing` (#14770), through the
 * canonical PR #14831 readback helpers. Plan cuts run in the model's own
 * render frame (`planCutFrame.map` applies workspace placement afterwards).
 */

import type { MeshData } from '@ifc-lite/geometry';
import {
  assertBoundInPlace,
  assertModelShapesComplete,
  bindStoredModels,
  mergeStoredFlatMeshes,
  readStoredModels,
  type StoredBinding,
  type StoredMeshes,
} from '@/lib/geometry-backing/stored-flat-meshes';
import { storedSceneRead, storedSceneReadFor } from '@/lib/geometry-backing/stored-scene-read';
import { selectModelMeshes } from '@/lib/type-view-visibility';
import { useViewerStore } from '@/store';

export interface PlanCutStored {
  readonly bound: StoredBinding;
  readonly stored: StoredMeshes;
  readonly meshes: readonly MeshData[];
}

export async function resolvePlanCutMeshes(
  modelId: string | undefined,
  fallbackMeshes: readonly MeshData[],
  signal?: AbortSignal,
): Promise<{ meshes: readonly MeshData[]; stored: PlanCutStored | null }> {
  signal?.throwIfAborted();
  const pending = modelId ? storedSceneReadFor(modelId, signal) : storedSceneRead(signal);
  if (pending) await pending;
  signal?.throwIfAborted();
  if (!modelId) return { meshes: fallbackMeshes, stored: null };
  const modelMeshes = useViewerStore.getState().models.get(modelId)?.geometryResult?.meshes;
  const liveFallback = modelMeshes ? selectModelMeshes(modelMeshes) : fallbackMeshes;
  const bound = bindStoredModels([modelId]);
  if (!bound) return { meshes: liveFallback, stored: null };

  const stored = await readStoredModels(bound, () => Boolean(signal?.aborted));
  signal?.throwIfAborted();
  assertBoundInPlace(bound, modelId);
  const state = useViewerStore.getState();
  const model = state.models.get(modelId);
  const read = stored.flat.get(modelId) ?? [];
  const resident = model?.geometryResult?.meshes ?? fallbackMeshes;
  const merged = mergeStoredFlatMeshes(state, modelId, read, resident);
  if (model) assertModelShapesComplete(state, model, merged, merged.length, true);
  return { meshes: selectModelMeshes(merged), stored: { bound, stored, meshes: merged } };
}

export function verifyPlanCutStored(loaded: PlanCutStored, modelId: string): void {
  assertBoundInPlace(loaded.bound, modelId);
  const state = useViewerStore.getState();
  const model = state.models.get(modelId);
  if (model) assertModelShapesComplete(state, model, loaded.meshes, loaded.meshes.length, true);
}
