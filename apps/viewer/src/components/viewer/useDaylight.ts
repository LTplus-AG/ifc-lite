/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useMemo, useState, type RefObject } from 'react';
import type { Renderer, LightingEnvironment } from '@ifc-lite/renderer/core';

type Volume = LightingEnvironment['daylightVolume'];

export function useDaylight(ref: RefObject<Renderer | null>, enabled: boolean,
  hiddenIds: ReadonlySet<number>, isolatedIds: ReadonlySet<number> | null) {
  const [revision, changed] = useState(0);
  const [told] = useState(() => new Set<string>()); // refusals the user has seen while the light is on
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
    return () => { disposed = true; clearInterval(timer); unsubscribe?.(); told.clear(); };
  }, [scene, told]);
  const job = useMemo(() => scene && { scene, hiddenIds, isolatedIds, told, revision, token: Symbol() },
    [scene, hiddenIds, isolatedIds, told, revision]);
  useEffect(() => {
    if (!job) return;
    const controller = new AbortController();
    const { signal } = controller;
    const start = async () => {
      const { prepareDaylight } = await import('./prepare-daylight.js');
      if (!signal.aborted) await prepareDaylight(job, signal, volume => publish({ token: job.token, volume }));
    };
    const timer = setTimeout(() => void start().catch(error => {
      if (!signal.aborted) console.warn('[Daylight]', error);
    }), 200);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [job]);
  return result && result.token === job?.token ? result.volume : undefined;
}
