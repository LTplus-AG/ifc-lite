/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Renderer, LightingEnvironment } from '@ifc-lite/renderer/core';
import { toast } from '@/components/ui/toast-store';
import { resolve as t } from '@/i18n/registry';
import {
  drawsStoredMeshes, keepsFlatMeshesStored, ModelShapesChangedError, ModelShapesUnreadableError,
} from '@/lib/geometry-backing/stored-flat-meshes';
import { sharedMeshedIds } from '@/lib/object-count';
import { whenSceneSettled } from '@/lib/scene-settled';

import { collectPhotorealSceneAsync } from '@/lib/photoreal/photoreal-scene.js';
import { drawnModelsRead, readDrawnShapes } from '@/lib/photoreal/photoreal-stored-shapes.js';
import { createPhotorealPresetLookup } from '@/lib/photoreal/photoreal-viewer-lookups.js';
import { getViewerState } from '@/store/viewerStoreHandle';
import { objectIdentity } from '@/utils/objectIdentity.js';
import { viewerEntityType } from './walk/walkEntityType.js';
import { daylightFinishes } from './daylight-finishes.js';

const MAX_ELEMENTS = 40_000;
const MAX_TRIANGLES = 750_000;

interface DaylightJob {
  scene: ReturnType<Renderer['getScene']>;
  hiddenIds: ReadonlySet<number>;
  isolatedIds: ReadonlySet<number> | null;
  /** The refusals already shown: each edit starts another job, which must not say the same again. */
  told?: Set<string>;
}

type Publish = (volume: LightingEnvironment['daylightVolume']) => void;

export async function prepareDaylight(job: DaylightJob, signal: AbortSignal, publish: Publish) {
  try {
    await bakeSceneDaylight(job, signal, publish);
  } catch (error) {
    if (signal.aborted || !(error instanceof ModelShapesUnreadableError)) throw error;
    // The message names the model: it is for the screen, not for the log.
    console.warn('[Daylight] No daylight: the shapes of a model could not all be read', error.cause ?? error.name);
    if (error instanceof ModelShapesChangedError) return; // the change itself starts the next job
    const reopened = [...getViewerState().models.values()].filter(keepsFlatMeshesStored);
    const refusal = [error.message, ...reopened.map((model) => objectIdentity(model.ifcDataStore))].join('|');
    if (job.told?.has(refusal)) return;
    job.told?.add(refusal);
    toast.error(t('modelLoad.noDaylight', { reason: error.message }), 'daylight');
  }
}

/** The elements that get daylight, when they are few enough. Known without reading a stored shape; null: too many, none, or nobody can say. */
function daylightElements(scene: DaylightJob['scene']): ReadonlySet<number> | null {
  const models = [...getViewerState().models.values()];
  const counts = scene.getTriangleCounts?.();
  let ids: Set<number>, triangles = 0;
  if (counts) {
    // A reopened model that is hidden stays in the scene and in its count, but is not lit.
    const hidden = models.filter((model) => keepsFlatMeshesStored(model) && !drawsStoredMeshes(model))
      .map(({ geometryResult }) => geometryResult && sharedMeshedIds(geometryResult));
    ids = new Set([...counts.keys()].filter((id) => !hidden.some((meshed) => meshed?.has(id))));
    for (const id of ids) triangles += counts.get(id) ?? 0;
  } else {
    // The scene cannot always say whose triangles a stored graphics batch holds. The models know how many they have.
    if (!models.some(drawsStoredMeshes)) return null;
    ids = new Set();
    for (const { visible, geometryResult } of models) {
      if (visible === false || !geometryResult) continue;
      for (const id of sharedMeshedIds(geometryResult)) ids.add(id);
      triangles += geometryResult.totalTriangles;
    }
  }
  return ids.size > 0 && ids.size <= MAX_ELEMENTS && triangles <= MAX_TRIANGLES ? ids : null;
}

async function bakeSceneDaylight({ scene, hiddenIds, isolatedIds }: DaylightJob, signal: AbortSignal, publish: Publish) {
  if (!await whenSceneSettled(() => !signal.aborted)) return;
  const unread = drawnModelsRead(signal);
  if (unread) await unread;
  const elements = daylightElements(scene);
  if (!elements) return;
  const data = await collectPhotorealSceneAsync(await readDrawnShapes(scene, signal), {
    hiddenIds, isolatedIds, ownerType: viewerEntityType, colorOverrides: scene.getColorOverrides(),
    materialPreset: createPhotorealPresetLookup(),
  }, { signal });
  if (!data?.bounds || signal.aborted) return;
  const finishes = await daylightFinishes(elements, signal);
  if (signal.aborted) return;
  const worker = new Worker(new URL('./daylight.worker.ts', import.meta.url), { type: 'module' });
  signal.addEventListener('abort', () => worker.terminate(), { once: true });
  worker.onmessage = (event: MessageEvent<LightingEnvironment['daylightVolume']>) => {
    if (!signal.aborted) publish(event.data && { ...event.data, finishes });
    worker.terminate();
  };
  worker.onerror = event => {
    console.warn('[Daylight]', event.message);
    worker.terminate();
  };
  worker.postMessage(data, [...new Set(data.groups.flatMap(g => 'positions' in g
    ? [g.positions.buffer, g.normals.buffer, g.indices.buffer] : []))]);
}
