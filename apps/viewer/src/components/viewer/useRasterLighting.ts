/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useMemo, useState, useSyncExternalStore, type RefObject } from 'react';
import type { LightingEnvironment, Renderer } from '@ifc-lite/renderer';
import { getPhotorealHdri, getPhotorealSettings, subscribePhotorealSettings } from '@/lib/photoreal/photoreal-settings-store';

export const realTime = typeof location !== 'undefined' && new URLSearchParams(location.search).get('realTime') === '1';

export function useRasterLighting(ref: RefObject<Renderer | null>, ready: boolean, base: LightingEnvironment) {
  const settings = useSyncExternalStore(subscribePhotorealSettings, getPhotorealSettings);
  const hdri = useSyncExternalStore(subscribePhotorealSettings, getPhotorealHdri);
  const source = realTime && settings.environment === 'hdri' ? hdri : null;
  const degrees = settings.environmentRotationDeg;
  const request = useMemo(() => source && { bytes: source.bytes, degrees, token: Symbol() }, [source, degrees]);
  const [result, setResult] = useState<{ token: symbol; probe: LightingEnvironment }>();
  const probe = result && result.token === request?.token ? result.probe : undefined;
  useEffect(() => {
    if (!request) return;
    const worker = new Worker(new URL('./raster-probe.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<LightingEnvironment>) => {
      setResult({ token: request.token, probe: event.data });
      worker.terminate();
    };
    worker.onerror = event => {
      console.warn('[Raster lighting]', event.message);
      worker.terminate();
    };
    worker.postMessage({ bytes: request.bytes, degrees: request.degrees });
    return () => worker.terminate();
  }, [request]);
  const { exposureEv, toneMapping, environmentIntensity } = settings;
  useEffect(() => {
    if (!realTime || !ready) return;
    ref.current?.setRasterResolveOptions({ exposureEv, toneMapping: toneMapping === 'linear' ? 'none' : toneMapping });
  }, [ref, ready, exposureEv, toneMapping]);
  return useMemo(() => probe ? { ...base, ...probe, ambientIntensity: environmentIntensity * (base.ambientIntensity ?? 0.38) } : base,
    [probe, base, environmentIntensity]);
}
