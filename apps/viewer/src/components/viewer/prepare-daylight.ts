/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Renderer, LightingEnvironment } from '@ifc-lite/renderer/core';
import { whenSceneSettled } from '@/lib/scene-settled';

import { collectPhotorealSceneAsync } from '@/lib/photoreal/photoreal-scene.js';
import { createPhotorealPresetLookup } from '@/lib/photoreal/photoreal-viewer-lookups.js';
import { viewerEntityType } from './walk/walkEntityType.js';
import { daylightFinishes } from './daylight-finishes.js';

export async function prepareDaylight(job: {
  scene: ReturnType<Renderer['getScene']>;
  hiddenIds: ReadonlySet<number>;
  isolatedIds: ReadonlySet<number> | null;
}, signal: AbortSignal, publish: (volume: LightingEnvironment['daylightVolume']) => void) {
  if (!await whenSceneSettled(() => !signal.aborted)) return;
  const counts = job.scene.getTriangleCounts?.();
  if (!counts?.size || counts.size > 40000) return;
  let total = 0;
  for (const n of counts.values()) total += n;
  if (total > 750000) return;
  const data = await collectPhotorealSceneAsync(job.scene, {
    ...job, ownerType: viewerEntityType, colorOverrides: job.scene.getColorOverrides(),
    materialPreset: createPhotorealPresetLookup(),
  }, { signal });
  if (!data?.bounds || signal.aborted) return;
  const finishes = await daylightFinishes(counts.keys(), signal);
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
