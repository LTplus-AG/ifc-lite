/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The world view's solar study: sun position and lighting, shadow casting, the
 * 3D sun-path dome, and the atmosphere/sky toggle.
 *
 * Split out of CesiumOverlay.tsx (#2593). It is the most self-contained of that
 * file's responsibilities — it reads the studied instant from the store and
 * writes to the Cesium scene, sharing only the viewer, the bridge and the model
 * primitive whose shadow mode it sets.
 *
 * ORDERING NOTE: call this hook where its effects sat, AFTER the model hook.
 * It reads `modelRef` to apply shadow settings and keys on `modelEpoch`, so a
 * swapped-in primitive (#2583) gets those settings — the model hook must have
 * run first for both to be current. Its cleanup, like every other one here,
 * runs after the viewer effect's, so it must not assume a live scene.
 */

import { useEffect, useRef, type RefObject } from 'react';
import { useViewerStore } from '@/store';
import { resolveSkyEnabled } from '@/store/slices/environmentSlice';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { sunPosition } from '@ifc-lite/solar';
import { SunPathDome } from '@/lib/geo/cesium-sun';
import { solarEvents } from '@/lib/solar-events';
import { studyClock } from '@/lib/solar-time';
import type { CesiumBridge } from '@/lib/geo/cesium-bridge';
import { CesiumSolarStudy } from './cesium-solar-study';
import { getCesiumModule } from './cesium-module';
import type { CesiumViewerLifetime } from './cesium-viewer-lifetime';

export interface UseCesiumSolarParams {
  status: 'idle' | 'loading' | 'ready' | 'error';
  bridgeVersion: number;
  viewerRef: RefObject<InstanceType<typeof import('cesium').Viewer> | null>;
  viewerLifetimeRef: RefObject<CesiumViewerLifetime | null>;
  bridgeRef: RefObject<CesiumBridge | null>;
  /** The primitive currently on the globe, whose shadow mode this sets. */
  modelRef: RefObject<{ shadows?: unknown } | null>;
  /** Changes when a DIFFERENT primitive reaches the globe, so its shadow
   *  settings are re-applied (#2583 stopped `cesiumGlbLoaded` from moving). */
  modelEpoch: number;
  /** Changes when the buildings around the model do. */
  contextEpoch: number;
  /** What stands around the model: a tileset, or the open globe's buildings, which arrive late. */
  tilesetRef: RefObject<{ shadows?: unknown } | null>;
  coordinateInfo?: CoordinateInfo;
}

export interface UseCesiumSolarResult {
  /**
   * Tear down the dome and forget that the scene was touched — for the viewer
   * teardown, which destroys the scene and its entities. Same reason
   * `useCesiumModel` exposes `invalidate`: on unmount React runs cleanups but
   * does not re-run effects.
   */
  invalidate: () => void;
}

export function useCesiumSolar({
  status,
  bridgeVersion,
  viewerRef,
  viewerLifetimeRef,
  bridgeRef,
  modelRef: cesiumModelRef,
  modelEpoch: cesiumModelEpoch,
  contextEpoch,
  tilesetRef,
  coordinateInfo,
}: UseCesiumSolarParams): UseCesiumSolarResult {
  const solarEnabled = useViewerStore((s) => s.solarEnabled);
  const solarDateMs = useViewerStore((s) => s.solarDateMs);
  const solarShowSunPath = useViewerStore((s) => s.solarShowSunPath);
  const solarShowShadows = useViewerStore((s) => s.solarShowShadows);
  const solarClockMode = useViewerStore((s) => s.solarClockMode);
  const solarTimeZone = useViewerStore((s) => s.solarTimeZone);
  const solarTimeZoneOverride = useViewerStore((s) => s.solarTimeZoneOverride);
  const setSolarSunInfo = useViewerStore((s) => s.setSolarSunInfo);
  const rawSkyEnabled = useViewerStore((s) => s.envSkyEnabled);
  const skyEnabledSetByUser = useViewerStore((s) => s.envSkyEnabledSetByUser);
  const cesiumEnabled = useViewerStore((s) => s.cesiumEnabled);
  // This hook only runs while the Cesium overlay is mounted (cesiumEnabled),
  // but the resolver still reads it explicitly rather than assuming — same
  // pure function every consumer of the flag uses (#4771).
  const envSkyEnabled = resolveSkyEnabled(rawSkyEnabled, skyEnabledSetByUser, cesiumEnabled);

  // Active sun-path dome entity collection (null when solar study is off).
  const sunPathDomeRef = useRef<SunPathDome | null>(null);
  // Displayed day and site the dome's static geometry was built for.
  const sunPathDomeDayRef = useRef<string | null>(null);
  const studyRef = useRef<CesiumSolarStudy | null>(null);
  const eventsRef = useRef<{ key: string; events: ReturnType<typeof solarEvents> } | null>(null);

  function destroyDome() {
    sunPathDomeRef.current?.destroy();
    sunPathDomeRef.current = null;
    sunPathDomeDayRef.current = null;
  }

  // ─── Effect 4: Solar study — sun-path dome + shadows ────────────────────
  // Drives Cesium's sun/lighting/shadow map from the studied instant, builds
  // (and live-updates) the 3D sun-path dome anchored at the model origin, and
  // publishes the resolved sun position/times back to the store for the panel.
  useEffect(() => {
    const viewer = viewerRef.current;
    const lifetime = viewerLifetimeRef.current;
    const bridge = bridgeRef.current;
    const Cesium = getCesiumModule();
    if (status !== 'ready' || !viewer || !lifetime?.isLive(viewer) || !Cesium) return;

    if (!solarEnabled || !bridge) {
      studyRef.current?.restore(envSkyEnabled);
      studyRef.current = null;
      destroyDome();
      return;
    }

    const date = new Date(solarDateMs);
    const { latitude, longitude, height } = bridge.modelOrigin;
    const sp = sunPosition(date, latitude, longitude);
    studyRef.current ??= new CesiumSolarStudy(viewer);
    studyRef.current.update(Cesium, {
      date,
      shadows: solarShowShadows,
      sunAltitude: sp.altitude,
      showSun: envSkyEnabled,
    }, [cesiumModelRef.current, tilesetRef.current]);

    const position = { latitude, longitude, azimuth: sp.azimuth, altitude: sp.altitude };
    const clock = studyClock({
      solarClockMode,
      solarTimeZone,
      solarTimeZoneOverride,
      solarSunInfo: position,
    });
    const dayBounds = clock.bounds(solarDateMs);
    const dayKey = `${dayBounds.join(':')}:${latitude},${longitude}`;
    if (eventsRef.current?.key !== dayKey) {
      eventsRef.current = { key: dayKey, events: solarEvents(solarDateMs, latitude, longitude, dayBounds) };
    }
    setSolarSunInfo({ ...position, ...eventsRef.current.events });

    if (!solarShowSunPath) {
      destroyDome();
      return;
    }
    const bounds = coordinateInfo?.originalBounds;
    const rawRadius = bounds
      ? 0.5 * Math.hypot(
          bounds.max.x - bounds.min.x,
          bounds.max.y - bounds.min.y,
          bounds.max.z - bounds.min.z,
        )
      : 80;
    const radius = Math.min(250, Math.max(40, rawRadius));
    const year = Number(clock.date(solarDateMs).slice(0, 4));
    const domeKey = `${dayKey}:${year}:${height}:${radius}`;
    try {
      if (sunPathDomeRef.current && sunPathDomeDayRef.current === domeKey) {
        sunPathDomeRef.current.update(date);
      } else {
        destroyDome();
        sunPathDomeRef.current = new SunPathDome(Cesium, viewer, {
          origin: { latitude, longitude, height },
          radius,
          date,
          dayBounds,
          year,
        }, lifetime);
        sunPathDomeDayRef.current = domeKey;
      }
    } catch (err) {
      console.warn('[CesiumOverlay] sun-path dome build/update failed:', err);
    }

  }, [
    status, viewerRef, viewerLifetimeRef, bridgeRef, cesiumModelRef, tilesetRef,
    bridgeVersion,
    cesiumModelEpoch,
    contextEpoch,
    solarEnabled,
    solarDateMs,
    solarClockMode,
    solarTimeZone,
    solarTimeZoneOverride,
    solarShowSunPath,
    solarShowShadows,
    envSkyEnabled,
    coordinateInfo,
    setSolarSunInfo,
  ]);

  // ─── Effect 4b: Sky — atmosphere + sun + fog ────────────────────────────
  // The environment panel's Sky toggle. Init disables all of these for
  // transparent compositing; this effect re-enables them on demand. The
  // area outside the atmosphere stays transparent (skyBox off), so space
  // composites over the app background like the rest of the overlay.
  useEffect(() => {
    const viewer = viewerRef.current;
    const lifetime = viewerLifetimeRef.current;
    const Cesium = getCesiumModule();
    if (status !== 'ready' || !viewer || !lifetime?.isLive(viewer) || !Cesium) return;
    const scene = viewer.scene;
    if (scene.skyAtmosphere) scene.skyAtmosphere.show = envSkyEnabled;
    scene.fog.enabled = envSkyEnabled;
    // Haze on the satellite base map (no-op while the globe is hidden).
    scene.globe.showGroundAtmosphere = envSkyEnabled && scene.globe.show;
    // An active solar study updates the billboard with the scene lighting.
    if (scene.sun && !studyRef.current) {
      scene.sun.show = envSkyEnabled;
    }
    if (lifetime.isLive(viewer)) scene.requestRender();
  }, [status, envSkyEnabled, viewerRef, viewerLifetimeRef]);

  const invalidate = () => {
    // Viewer teardown owns the DataSourceCollection. Do not ask a destroyed
    // collection to remove it; retirement makes the dome's late attach a noop.
    destroyDome();
    studyRef.current = null;
    eventsRef.current = null;
  };

  return { invalidate };
}
