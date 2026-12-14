/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useMemo, useState, type RefObject } from 'react';
import type { Renderer, LightingEnvironment } from '@ifc-lite/renderer/core';
import { whenSceneSettled } from '@/lib/scene-settled';

type Volume = LightingEnvironment['daylightVolume'];

export function useDaylight(ref: RefObject<Renderer | null>, enabled: boolean,
  hiddenIds: ReadonlySet<number>, isolatedIds: ReadonlySet<number> | null) {
  const [revision, changed] = useState(0);
  const [result, publish] = useState<{ token: symbol; volume: Volume }>();
  const scene = enabled ? ref.current?.getScene() : undefined;
  useEffect(() => {
    if (!scene) return;
    const unsubscribe = scene.onGeometryChange?.(() => changed(n => n + 1));
    // The scene replaces its override map on write. Neither colours nor
    // material edits necessarily trigger a geometry event.
    let colors = scene.getColorOverrides();
    let disposed = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    void import('@/lib/photoreal/photoreal-viewer-lookups.js').then(({ PhotorealEditWatch }) => {
      if (disposed) return;
      const edits = new PhotorealEditWatch();
      timer = setInterval(() => {
        const next = scene.getColorOverrides();
        if (edits.changed() || colors !== next) {
          colors = next;
          changed(n => n + 1);
        }
      }, 250);
    }).catch(error => console.warn('[Daylight] Material watch unavailable', error));
    return () => { disposed = true; clearInterval(timer); unsubscribe?.(); };
  }, [scene]);
  const job = useMemo(() => scene && { scene, hiddenIds, isolatedIds, revision, token: Symbol() },
    [scene, hiddenIds, isolatedIds, revision]);
  useEffect(() => {
    if (!job) return;
    const controller = new AbortController();
    const { signal } = controller;
    let worker: Worker | undefined;
    async function start() {
      if (!job || !await whenSceneSettled(() => !signal.aborted)) return;
      const counts = job.scene.getTriangleCounts?.();
      if (!counts?.size || counts.size > 40000) return;
      let total = 0;
      for (const n of counts.values()) total += n;
      if (total > 750000) return;
      const { collectPhotorealSceneAsync } = await import('@/lib/photoreal/photoreal-scene.js');
      const { createPhotorealPresetLookup } = await import('@/lib/photoreal/photoreal-viewer-lookups.js');
      const { viewerEntityType } = await import('./walk/walkEntityType.js');
      const data = await collectPhotorealSceneAsync(job.scene, {
        ...job, ownerType: viewerEntityType, colorOverrides: job.scene.getColorOverrides(),
        materialPreset: createPhotorealPresetLookup(),
      }, { signal });
      if (!data?.bounds || signal.aborted) return;
      const { daylightFinishes } = await import('./daylight-finishes.js');
      const finishes = await daylightFinishes(counts.keys(), signal);
      if (signal.aborted) return;
      worker = new Worker(new URL('./daylight.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<Volume>) => {
        if (!signal.aborted) publish({ token: job.token, volume: event.data && { ...event.data, finishes } });
        worker?.terminate();
      };
      worker.onerror = event => {
        console.warn('[Daylight]', event.message);
        worker?.terminate();
      };
      worker.postMessage(data, [...new Set(data.groups.flatMap(g => 'positions' in g
        ? [g.positions.buffer, g.normals.buffer, g.indices.buffer] : []))]);
    }
    const timer = setTimeout(() => void start().catch(error => {
      if (!signal.aborted) console.warn('[Daylight]', error);
    }), 200);
    return () => { clearTimeout(timer); controller.abort(); worker?.terminate(); };
  }, [job]);
  return result && result.token === job?.token ? result.volume : undefined;
}
