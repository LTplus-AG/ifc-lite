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

/** The counts of a load that ended well. Throws `notLoaded` when it left no finished model, or the reason a model it left has failed. */
function statsOf(modelId: string, notLoaded: string): ModelStats {
  const model = useViewerStore.getState().models.get(modelId);
  // Its geometry may be on screen, but without its data; the loader keeps the reason on the model only.
  if (model?.loadState === 'error') throw new Error(model.loadError ?? notLoaded);
  // A load that was stopped can leave the row it had begun, still streaming and empty.
  if (!model || (model.loadState !== undefined && model.loadState !== 'complete')) throw new Error(notLoaded);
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
  // Without a reported failure: cancelled, or replaced by a newer load.
  return statsOf(modelId, `"${file.name}" was not loaded: the load ended before the model was complete`);
}

/** Add `file` beside the open models. Rejects with the reason when it was not added. */
export async function addFederatedModel(addModel: Loader['addModel'], file: File): Promise<ModelStats & { modelId: string }> {
  let failure: string | undefined;
  const modelId = await addModel(file, { onError: (message) => { failure = message; } });
  if (modelId === null || failure !== undefined) throw new Error(failure ?? 'Failed to add model');
  return { modelId, ...statsOf(modelId, 'Failed to add model') };
}
