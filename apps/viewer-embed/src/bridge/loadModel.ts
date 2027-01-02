/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Loading a model for the host page, which has to learn how it ended.
 *
 * The viewer's `loadFile` resolves also when the load failed: it shows its own
 * error card. The host sees no card, so these reject instead of answering with
 * the counts of an empty scene, or of the model that was open before (#14899).
 *
 * All primary (scene-replacing) loads — auto-load `?modelUrl=`, bridge
 * `LOAD_MODEL`, and bridge `LOAD_MODEL_BUFFER` — share one monotonic
 * generation counter and active fetch AbortController so a slow or timed-out
 * URL fetch is aborted and dropped before it can clear a newer model (#15616).
 */

import type { useIfc } from '@/hooks/useIfc';
import { useViewerStore } from '@/store';

type Loader = ReturnType<typeof useIfc>;

const DEFAULT_FETCH_TIMEOUT_MS = 60_000;

export interface ModelStats {
  entities: number;
  triangles: number;
  vertices: number;
}

export interface PrimaryUrlSource {
  url: string;
  validateUrl?: (raw: string) => string;
  timeoutMs?: number;
  formatHttpError?: (response: Response) => string;
}

export class SupersededPrimaryLoadError extends Error {
  constructor(label: string) {
    super(`"${label}" was not loaded: superseded by a newer primary load`);
    this.name = 'SupersededPrimaryLoadError';
  }
}

export function isSupersededPrimaryLoadError(error: unknown): boolean {
  return error instanceof Error && error.name === 'SupersededPrimaryLoadError';
}

let primaryLoadGeneration = 0;
let activePrimaryController: AbortController | null = null;

function claimPrimaryLoad(): { generation: number; controller: AbortController } {
  const generation = ++primaryLoadGeneration;
  const previous = activePrimaryController;
  const controller = new AbortController();
  activePrimaryController = controller;
  if (previous) {
    previous.abort(new SupersededPrimaryLoadError('previous primary load'));
  }
  return { generation, controller };
}

function combineAbortWithTimeout(
  parentSignal: AbortSignal,
  timeoutMs: number,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const onParentAbort = () => {
    controller.abort(parentSignal.reason);
  };
  if (parentSignal.aborted) {
    controller.abort(parentSignal.reason);
    return { signal: controller.signal, cleanup: () => {} };
  }
  parentSignal.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => {
    controller.abort(new Error(`Model fetch timed out after ${timeoutMs} ms`));
  }, timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal.removeEventListener('abort', onParentAbort);
    },
  };
}

function isPrimaryUrlSource(source: File | PrimaryUrlSource): source is PrimaryUrlSource {
  return typeof source === 'object' && source !== null && 'url' in source && typeof source.url === 'string';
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

/**
 * Replace the scene with `source` (either a `File` or a URL descriptor).
 * Claims a monotonic primary-load generation and aborts any superseded in-flight
 * primary URL fetch before it can mutate the scene (#15616).
 */
export async function loadPrimaryModel(
  loadFile: Loader['loadFile'],
  source: File | PrimaryUrlSource,
): Promise<ModelStats> {
  let file: File;
  let generation: number;
  let controller: AbortController;

  if (isPrimaryUrlSource(source)) {
    // Validate URL before claiming a generation so an invalid URL cannot abort
    // a legitimate in-flight primary load.
    const safeUrl = source.validateUrl ? source.validateUrl(source.url) : source.url;
    const filename = source.url.split('/').pop() || 'model.ifc';
    const claimed = claimPrimaryLoad();
    generation = claimed.generation;
    controller = claimed.controller;
    const combined = combineAbortWithTimeout(controller.signal, source.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(safeUrl, { signal: combined.signal });
      if (generation !== primaryLoadGeneration) {
        throw new SupersededPrimaryLoadError(filename);
      }
      if (!response.ok) {
        const message = source.formatHttpError
          ? source.formatHttpError(response)
          : `Failed to fetch model: ${response.statusText}`;
        throw new Error(message);
      }
      const buffer = await response.arrayBuffer();
      if (generation !== primaryLoadGeneration) {
        throw new SupersededPrimaryLoadError(filename);
      }
      file = new File([buffer], filename);
    } catch (error) {
      if (generation !== primaryLoadGeneration) {
        throw new SupersededPrimaryLoadError(filename);
      }
      throw error;
    } finally {
      combined.cleanup();
      if (activePrimaryController === controller) activePrimaryController = null;
    }
  } else {
    const claimed = claimPrimaryLoad();
    generation = claimed.generation;
    controller = claimed.controller;
    if (activePrimaryController === controller) activePrimaryController = null;
    file = source;
  }

  if (generation !== primaryLoadGeneration) {
    throw new SupersededPrimaryLoadError(file.name);
  }

  const modelId = crypto.randomUUID();
  let failure: string | undefined;
  await loadFile(file, { kind: 'primary', modelId }, { onLoadError: (message) => { failure = message; } });
  if (failure !== undefined) throw new Error(failure);
  // Without a reported failure: cancelled, or replaced by a newer load (`statsOf` rejects replaced models, #14917).
  return statsOf(modelId, `"${file.name}" was not loaded: the load ended before the model was complete`);
}

/** Add `file` beside the open models. Rejects with the reason when it was not added. */
export async function addFederatedModel(addModel: Loader['addModel'], file: File): Promise<ModelStats & { modelId: string }> {
  let failure: string | undefined;
  const modelId = await addModel(file, { onError: (message) => { failure = message; } });
  if (modelId === null || failure !== undefined) throw new Error(failure ?? 'Failed to add model');
  return { modelId, ...statsOf(modelId, 'Failed to add model') };
}
