/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useMemo, useState, useSyncExternalStore, type RefObject } from 'react';
import type { LightingEnvironment, Renderer } from '@ifc-lite/renderer';
import { getPhotorealHdri, getPhotorealSettings, loadPhotorealHdri, subscribePhotorealSettings } from '@/lib/photoreal/photoreal-settings-store';

import { manualSunDirection } from '@/lib/photoreal/photoreal-settings';
import { photorealPanelShown, publishLiveStatus, readLiveStatus, subscribePhotoreal } from '@/lib/photoreal/photoreal-state';

export function useLiveRendering(ref: RefObject<Renderer | null>, ready: boolean, blocked: boolean) {
  const shown = useSyncExternalStore(subscribePhotoreal, photorealPanelShown);
  const status = useSyncExternalStore(subscribePhotoreal, readLiveStatus);
  useEffect(() => {
    const renderer = ref.current;
    if (!shown || !ready || !renderer) return;
    if (blocked) {
      publishLiveStatus('unsupported');
      return () => publishLiveStatus('off');
    }
    let current = true;
    publishLiveStatus('preparing');
    void renderer.setLiveRendering(true).then(ok => {
      if (current) publishLiveStatus(ok ? 'ready' : 'unsupported');
    }).catch(error => {
      console.warn('[Live rendering]', error);
      if (current) publishLiveStatus('unsupported');
    });
    return () => {
      current = false;
      void renderer.setLiveRendering(false);
      publishLiveStatus('off');
    };
  }, [ref, shown, ready, blocked]);
  const quality = useSyncExternalStore(subscribePhotorealSettings, getPhotorealSettings).quality;
  return { realTime: shown && !blocked && status === 'ready', draft: quality === 'draft' };
}

export function useRasterLighting(ref: RefObject<Renderer | null>, realTime: boolean, base: LightingEnvironment) {
  const settings = useSyncExternalStore(subscribePhotorealSettings, getPhotorealSettings);
  const hdri = useSyncExternalStore(subscribePhotorealSettings, getPhotorealHdri);
  useEffect(() => {
    if (realTime && settings.environment === 'hdri') void loadPhotorealHdri();
  }, [realTime, settings.environment]);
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
  const { quality, exposureEv, toneMapping, environmentIntensity } = settings;
  useEffect(() => {
    if (!realTime) return;
    ref.current?.setRasterResolveOptions({
      temporalAA: quality === 'high' || quality === 'final',
      reflections: quality === 'final',
      exposureEv, toneMapping: toneMapping === 'linear' ? 'none' : toneMapping });
  }, [ref, realTime, quality, exposureEv, toneMapping]);
  const { sunSource, sunElevationDeg, sunAzimuthDeg } = settings;
  return useMemo(() => {
    if (!realTime) return base;
    return {
      ...base, ...probe,
      sunDirection: sunSource === 'manual' && !probe
        ? manualSunDirection(sunElevationDeg, sunAzimuthDeg) : base.sunDirection,
      ambientIntensity: environmentIntensity * (base.ambientIntensity ?? 0.38),
      sunIntensity: environmentIntensity * (base.sunIntensity ?? 1),
    };
  }, [realTime, probe, base, environmentIntensity, sunSource, sunElevationDeg, sunAzimuthDeg]);
}
