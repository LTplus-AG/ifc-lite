/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Loading a model for the host page, which has to learn how it ended.
 *
 * The viewer's `loadFile` resolves also when the load failed: it shows its own
 * error card. The host sees no card, so these reject instead of answering with
 * the counts of an empty scene, or of the model that was open before (#14899).
 */

import type { useIfc } from '@/hooks/useIfc';
import { useViewerStore } from '@/store';

type Loader = ReturnType<typeof useIfc>;

export interface ModelStats {
  entities: number;
  triangles: number;
  vertices: number;
}

function statsOf(modelId: string): ModelStats | null {
  const model = useViewerStore.getState().models.get(modelId);
  if (!model || model.loadState === 'error') return null;
  return {
    entities: model.ifcDataStore?.entities?.count ?? 0,
    triangles: model.geometryResult?.totalTriangles ?? 0,
    vertices: model.geometryResult?.totalVertices ?? 0,
  };
}

/** Replace the scene with `file`. Rejects with the reason when that produced no model. */
export async function loadPrimaryModel(loadFile: Loader['loadFile'], file: File): Promise<ModelStats> {
  const modelId = crypto.randomUUID();
  let failure: string | undefined;
  await loadFile(file, { kind: 'primary', modelId }, { onLoadError: (message) => { failure = message; } });
  if (failure !== undefined) throw new Error(failure);
  const stats = statsOf(modelId);
  // Without a reported failure: cancelled, replaced by a newer load, or not a model at all.
  if (!stats) throw new Error(`"${file.name}" was not loaded: the load ended without a model`);
  return stats;
}

/** Add `file` beside the open models. Rejects with the reason when it was not added. */
export async function addFederatedModel(addModel: Loader['addModel'], file: File): Promise<ModelStats & { modelId: string }> {
  let failure: string | undefined;
  const modelId = await addModel(file, { onError: (message) => { failure = message; } });
  const stats = modelId === null || failure !== undefined ? null : statsOf(modelId);
  if (modelId === null || !stats) throw new Error(failure ?? 'Failed to add model');
  return { modelId, ...stats };
}
