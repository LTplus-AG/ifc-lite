/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore } from '@/store';
import { useEffect, useMemo, useState, useSyncExternalStore, type RefObject } from 'react';
import type { LightingEnvironment, Renderer } from '@ifc-lite/renderer';
import { getPhotorealHdri, getPhotorealSettings, loadPhotorealHdri, subscribePhotorealSettings } from '@/lib/photoreal/photoreal-settings-store';

import { beginRenderTransition, sampleLiveFrames } from '@/lib/analytics-render';
import { manualSunDirection } from '@/lib/photoreal/photoreal-settings';
import { photorealPanelShown, photorealRequested, publishLiveStatus, readLiveStatus, subscribePhotoreal } from '@/lib/photoreal/photoreal-state';

type LiveRenderer = Pick<Renderer, 'setLiveRendering' | 'getFrameStats'>;

export function useLiveRendering(ref: RefObject<LiveRenderer | null>, ready: boolean, blocked: boolean, recoveryEpoch = 0) {
  const shown = useSyncExternalStore(subscribePhotoreal, photorealPanelShown);
  const status = useSyncExternalStore(subscribePhotoreal, readLiveStatus);
  useEffect(() => {
    const renderer = ref.current;
    if (!shown || !ready || !renderer) return;
    const finish = beginRenderTransition('live');
    if (blocked) {
      finish('blocked');
      publishLiveStatus('unsupported');
      return () => publishLiveStatus('off');
    }
    let current = true;
    publishLiveStatus('preparing');
    void renderer.setLiveRendering(true, () => {
      if (!current) return;
      current = false;
      finish('cancelled');
      publishLiveStatus('unsupported');
    }).then(ok => {
      finish(ok ? 'started' : 'unsupported');
      if (current) publishLiveStatus(ok ? 'ready' : 'unsupported');
    }).catch(error => {
      finish('failed');
      console.warn('[Live rendering]', error);
      if (current) publishLiveStatus('unsupported');
    });
    return () => {
      current = false;
      finish('cancelled');
      void renderer.setLiveRendering(false);
      publishLiveStatus('off');
    };
  }, [ref, shown, ready, blocked, recoveryEpoch]);
  const tracing = useSyncExternalStore(subscribePhotoreal, photorealRequested);
  const realTime = shown && !blocked && status === 'ready';
  useEffect(() => {
    if (realTime && !tracing && ref.current) return sampleLiveFrames(ref.current);
  }, [realTime, tracing, ref]);
  const quality = useSyncExternalStore(subscribePhotorealSettings, getPhotorealSettings).quality;
  return { realTime, draft: quality === 'draft' };
}

export function useRasterLighting(
  ref: RefObject<Pick<Renderer, 'setRasterResolveOptions'> | null>,
  realTime: boolean, base: LightingEnvironment, recoveryEpoch = 0,
) {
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
  }, [ref, realTime, quality, exposureEv, toneMapping, recoveryEpoch]);
  const studyControlsSun = useViewerStore((s) =>
    s.solarEnabled && (s.solarSunDirection !== null || s.envSunTimeEnabled));
  const { sunSource, sunElevationDeg, sunAzimuthDeg } = settings;
  return useMemo(() => {
    if (!realTime) return base;
    return {
      ...base, ...probe,
      sunDirection: !studyControlsSun && sunSource === 'manual'
        ? manualSunDirection(sunElevationDeg, sunAzimuthDeg) : base.sunDirection,
      ambientIntensity: environmentIntensity * (base.ambientIntensity ?? 0.38),
      sunIntensity: environmentIntensity * (base.sunIntensity ?? 1),
    };
  }, [realTime, studyControlsSun, probe, base, environmentIntensity, sunSource, sunElevationDeg, sunAzimuthDeg]);
}
