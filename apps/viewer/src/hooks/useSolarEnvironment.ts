/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bridge the solar study to the WebGPU renderer's lighting environment.
 *
 * While the study is enabled and the model is georeferenced, this hook
 * computes the sun's true direction for the studied instant at the site and
 * publishes it (viewer/world space, Y-up) to `solarSunDirection` — Viewport
 * folds it into `RenderOptions.environment`, so the WebGPU sun and sky track
 * the same instant Cesium's clock is pinned to.
 *
 * It also publishes the panel readout (`solarSunInfo`) until the Cesium
 * bridge is ready — once CesiumOverlay publishes through a live bridge, that
 * effect owns the readout write (using the terrain-clamped bridge origin).
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { mapAxisPair, type MapConversion, type ProjectedCRS } from '@ifc-lite/parser';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { placementFor } from '@/lib/model-placement/state';
import { useAnalysisHost, publishSite } from '@/lib/solar-analysis/host';
import { sunPosition, azimuthAltitudeToEnu } from '@ifc-lite/solar';
import { siteTimeZone, useSolarLocation } from './useSolarLocation';
import { solarEvents } from '@/lib/solar-events';
import { studyClock } from '@/lib/solar-time';
import { useViewerStore } from '@/store';
import { effectiveMapConversionForGeometry } from '@/lib/geo/map-absolute';
import { resolveMapUnitToMetreScale } from '@/lib/geo/geo-scale';
import { enuToViewerDirection } from '@/lib/geo/solar-direction';

export interface SolarEnvironmentGeoref {
  /** The model supplying the conversion can differ from the federation anchor. */
  sourceModelId: string;
  mapConversion?: MapConversion;
  projectedCRS?: ProjectedCRS;
  coordinateInfo?: CoordinateInfo;
  lengthUnitScale?: number;
}

interface SiteOrigin {
  latitude: number;
  longitude: number;
  /** Meridian convergence (radians): needed to place the sun on true north,
   *  not grid north, in the grid-aligned WebGPU scene (#1408). */
  gamma: number;
}

export function useSolarEnvironment(georef: SolarEnvironmentGeoref | null): void {
  const solarEnabled = useViewerStore((s) => s.solarEnabled);
  const requested = useAnalysisHost(s => s.requested);
  const resolveSite = solarEnabled || requested;
  const solarDateMs = useViewerStore((s) => s.solarDateMs);
  const cesiumBridgeReady = useViewerStore(
    (s) => s.cesiumEnabled && s.cesiumAvailable && s.cesiumGlobePlacementStatus !== null,
  );
  const setSolarSunDirection = useViewerStore((s) => s.setSolarSunDirection);
  const setSolarSunInfo = useViewerStore((s) => s.setSolarSunInfo);

  const [originState, setOriginState] = useState<{
    georefKey: string;
    origin: SiteOrigin | null;
  } | null>(null);

  const mapConversion = georef?.mapConversion;
  const projectedCRS = georef?.projectedCRS;
  const coordinateInfo = georef?.coordinateInfo;
  // Unstated stays unstated for the #9480 anchor check, which then reads the geometry's unit (#14634).
  const statedLengthUnitScale = georef?.lengthUnitScale;
  const lengthUnitScale = statedLengthUnitScale ?? 1;
  const georefKey = mapConversion && projectedCRS
    ? JSON.stringify([mapConversion, projectedCRS, coordinateInfo ?? null, lengthUnitScale])
    : null;
  const cesiumPublishes = cesiumBridgeReady && Boolean(mapConversion && projectedCRS);
  const projected = resolveSite && georef?.sourceModelId && georefKey !== null
    && originState?.georefKey === georefKey
    ? originState.origin
    : null;

  const { site, anchor } = useSolarLocation(resolveSite && !projected && (!cesiumPublishes || requested));
  const origin = projected ?? site;
  const sourceModelId = projected ? georef?.sourceModelId : undefined;
  const rotation = useViewerStore(s => sourceModelId
    ? placementFor(s.modelPlacement, sourceModelId).rotation.angle : 0);
  const previousAnchor = useRef(anchor);
  const solarClockMode = useViewerStore(s => s.solarClockMode);
  const solarTimeZone = useMemo(() => origin ? siteTimeZone(origin.latitude, origin.longitude) : null, [origin]);
  const solarTimeZoneOverride = useViewerStore(s => s.solarTimeZoneOverride);

  // Map-absolute geometry (#2526): `computeCesiumModelOrigin` neutralises the
  // conversion internally, so the sun rotation below must read the SAME
  // effective conversion — mixing the authored XAxis rotation with the
  // neutralised origin/gamma would swing the sun by that rotation relative to
  // the camera/model frame (the exact disagreement viewer-enu-rotation.ts
  // exists to prevent).
  const effectiveConversion = useMemo(() => {
    if (!mapConversion) return undefined;
    return effectiveMapConversionForGeometry(
      mapConversion,
      resolveMapUnitToMetreScale(projectedCRS?.mapUnitScale, lengthUnitScale),
      coordinateInfo,
      statedLengthUnitScale,
    );
  }, [mapConversion, projectedCRS?.mapUnitScale, coordinateInfo, lengthUnitScale, statedLengthUnitScale]);

  // Resolve the site's lat/lon once per georeference (proj4 lookup is async).
  useEffect(() => {
    if (!resolveSite || !mapConversion || !projectedCRS || georefKey === null) return;
    let cancelled = false;
    (async () => {
      try {
        const { computeCesiumModelOrigin } = await import('@/lib/geo/cesium-bridge');
        if (cancelled) return;
        const resolved = await computeCesiumModelOrigin(
          mapConversion,
          projectedCRS,
          coordinateInfo,
          statedLengthUnitScale,
        );
        if (!cancelled) {
          setOriginState({
            georefKey,
            origin: resolved
              ? { latitude: resolved.latitude, longitude: resolved.longitude, gamma: resolved.gamma }
              : null,
          });
        }
      } catch (error) {
        console.warn('[Sun study] Unable to project site', error);
        if (!cancelled) {
          setOriginState({ georefKey, origin: null });
        }
      }
    })();
    return () => { cancelled = true; };
  }, [resolveSite, georefKey, mapConversion, projectedCRS, coordinateInfo, lengthUnitScale, statedLengthUnitScale]);

  const events = useRef<{ key: string; times: ReturnType<typeof solarEvents> } | null>(null);

  // Publish the viewer-space sun direction for the studied instant.
  useEffect(() => {
    const state = useViewerStore.getState();
    const previous = previousAnchor.current;
    previousAnchor.current = anchor;
    // Loading the first IFC store hydrates the existing anchor. A different
    // model ID or replacement of an existing store changes the site identity.
    if (previous.id !== anchor.id || (previous.store != null && previous.store !== anchor.store)) {
      state.setSolarManualSite(null);
      state.setSolarTimeZoneOverride(null);
      if (state.solarManualSite || state.solarTimeZoneOverride) return;
    }
    // ENU-to-viewer inverts grid alignment. Subtract placement here so the
    // resulting directions turn with the model. Local sites already include it.
    const axes = [...(projected ? mapAxisPair(effectiveConversion?.xAxisAbscissa, effectiveConversion?.xAxisOrdinate) : [1, 0] as const),
      projected ? projected.gamma - rotation : (site?.north ?? 0) * Math.PI / 180] as const;
    if (requested) {
      publishSite(origin ? {
        latitude: origin.latitude, longitude: origin.longitude, zone: solarTimeZoneOverride ?? solarTimeZone ?? 'UTC',
        east: enuToViewerDirection({ e: 1, n: 0, u: 0 }, ...axes),
        north: enuToViewerDirection({ e: 0, n: 1, u: 0 }, ...axes),
        assumed: site?.northAssumed ?? false, projected: !!projected, sourceModelId,
      } : null);
    }
    if (state.solarTimeZone !== solarTimeZone) state.setSolarTimeZone(solarTimeZone);
    if (!solarEnabled || !origin) {
      setSolarSunDirection(null);
      if (!cesiumPublishes) setSolarSunInfo(null);
      return;
    }
    const date = new Date(solarDateMs);
    const sp = sunPosition(date, origin.latitude, origin.longitude);
    const enu = azimuthAltitudeToEnu(sp.azimuth, sp.altitude);
    setSolarSunDirection(enuToViewerDirection(enu, ...axes));

    // Panel readout — only while the Cesium bridge isn't publishing it.
    if (!cesiumPublishes) {
      const { latitude, longitude } = origin;
      const position = { latitude, longitude, siteNorth: site?.north, northAssumed: site?.northAssumed, azimuth: sp.azimuth, altitude: sp.altitude };
      const clock = studyClock({ solarClockMode, solarTimeZone, solarTimeZoneOverride,
        solarSunInfo: position });
      const bounds = clock.bounds(solarDateMs);
      const key = [latitude, longitude, ...bounds].join('/');
      if (events.current?.key !== key) {
        events.current = { key, times: solarEvents(solarDateMs, latitude, longitude, bounds) };
      }
      setSolarSunInfo({ ...position, ...events.current.times });
    }
  }, [
    solarEnabled,
    solarDateMs,
    requested, anchor, origin, projected, sourceModelId, rotation, site, solarClockMode, solarTimeZone, solarTimeZoneOverride,
    cesiumPublishes,
    effectiveConversion?.xAxisAbscissa,
    effectiveConversion?.xAxisOrdinate,
    setSolarSunDirection,
    setSolarSunInfo,
  ]);
}
