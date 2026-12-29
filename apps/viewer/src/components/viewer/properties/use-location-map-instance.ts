/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * MapLibre GL JS lifecycle, WebGL pre-flight / degradation handling,
 * basemap style toggling, and footprint layer synchronization for `LocationMap`.
 */

import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { useChanged } from '@/hooks/useChanged';
import { posthog } from '@/lib/analytics';
import {
  describeMapInitFailure,
  getMapWebglVerdict,
  mapConstructionAttemptsLeft,
  markMapWebglUnsupported,
  probeMapWebglSupport,
  recordMapConstructionFailure,
  takeMapLoadFailureReportSlot,
  takeMapWebglReportSlot,
  type MapWebglFailureReason,
} from '@/lib/geo/map-webgl-support';
import { computeFootprintGeoJSON, type LatLon } from '@/lib/geo/reproject';
import { useViewerStore } from '@/store';
import { addFootprintToMap, removeFootprintFromMap } from './location-map-footprint';
import { constructMap, disposeMap, loadMaplibre, nonDeviceErrorKind, purgeMapContainer, releaseFailedMap, updateOriginMarker } from './location-map-lifecycle';
import { useLocationMapReady } from './use-location-map-ready.js';

/**
 * Why the minimap could not be shown. Kept separate from `MapState`, which
 * tracks *coordinate resolution*: the two are independent, and folding them
 * together would let a later reprojection silently clear a device-level
 * failure and re-trigger the very construction that failed.
 *
 * `map_load_failed` is the one non-device reason — the maplibre chunk itself
 * failed to download, or the constructor threw anything but MapLibre's own
 * context refusal (#13645) — and it deliberately does NOT latch, because
 * neither is a property of the device the way a missing GPU capability is.
 */
type MapUnavailableReason = MapWebglFailureReason | 'map_load_failed';

function basemapStyleUrl(dark: boolean): string {
  return dark
    ? 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json'
    : 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json';
}

export interface UseLocationMapInstanceParams {
  mapRef: MutableRefObject<InstanceType<typeof import('maplibre-gl').Map> | null>;
  pickedMarkerRef: MutableRefObject<InstanceType<typeof import('maplibre-gl').Marker> | null>;
  mapConversion: MapConversion | undefined;
  projectedCRS: ProjectedCRS | undefined;
  coordinateInfo: CoordinateInfo | undefined;
  lengthUnitScale: number;
  latLon: LatLon | null;
  locationKind: 'origin' | 'geometry' | null;
  pickingOrigin: boolean;
  initialArea?: import('@ifc-lite/data').EpsgAreaOfUse;
  handleMapClick: (e: { lngLat: { lat: number; lng: number } }) => void;
  onMapCreated: (library: typeof import('maplibre-gl')) => void;
}

export function useLocationMapInstance({
  mapRef,
  pickedMarkerRef,
  mapConversion,
  projectedCRS,
  coordinateInfo,
  lengthUnitScale,
  latLon,
  locationKind,
  pickingOrigin,
  initialArea,
  handleMapClick,
  onMapCreated,
}: UseLocationMapInstanceParams) {
  const containerRef = useRef<HTMLDivElement>(null);
  const markerRef = useRef<InstanceType<typeof import('maplibre-gl').Marker> | null>(null);

  // Seeded from the session latch, so a remount on a device already known to
  // refuse WebGL paints the fallback immediately — no probe, no construction,
  // no half-built canvas. This is what turns the accordion's collapse/expand
  // cycle from "throw again" into "already answered". Constructor bugs stay
  // retryable, but only so often per session: each can keep a half-built map
  // alive (see `MAP_CONSTRUCTION_ATTEMPTS`), so past the cap a remount starts
  // on the fallback too, already reported.
  const [mapUnavailable, setMapUnavailable] = useState<MapUnavailableReason | null>(() => {
    const verdict = getMapWebglVerdict();
    if (verdict && !verdict.supported) return verdict.reason ?? 'probe_no_context';
    return mapConstructionAttemptsLeft() ? null : 'map_load_failed';
  });

  /**
   * Degrade to the no-map fallback and report it, at most once per session for
   * device failures and once for `map_load_failed`.
   *
   * `posthog.captureException` (rather than letting the throw escape) is the
   * point: an explicit capture is recorded as HANDLED, so an unsupported GPU
   * stops arriving as an error-level uncaught exception for something no user
   * and no code change can fix.
   *
   * Handled is not the same as low-severity, though, and posthog-js stamps
   * every capture `$exception_level: 'error'` regardless. Grouping and severity
   * are settled downstream in `lib/analytics-scrub.ts`, off the
   * `webgl_unavailable` kind `classifyLoadError` derives from the message: ONE
   * fingerprint for the whole family (the default hash includes the stack, so
   * this minted a new issue per deploy — #2354) and `error` rewritten to
   * `warning`. Nothing here needs to opt in; do not add a second reporting path
   * for it. `map_load_failed` is deliberately outside that family — a chunk
   * that would not download, or a constructor bug, is ours to fix and stays
   * loud.
   */
  const degradeMap = useCallback((reason: MapUnavailableReason, err: unknown) => {
    // A missing GPU capability is a property of the device, so latch it for the
    // session. A failed chunk download or a constructor bug is not — leave those
    // retryable, and report them on their own slot so they cannot use up the one
    // a later device failure needs (#13645).
    const device = reason !== 'map_load_failed';
    if (device) markMapWebglUnsupported(reason);
    setMapUnavailable(reason);
    if (!(device ? takeMapWebglReportSlot() : takeMapLoadFailureReportSlot())) return;
    const detail = describeMapInitFailure(err);
    posthog.captureException(err, {
      context: 'location_map_webgl',
      map_unavailable_reason: reason,
      // `webgl_status`, not `..._message`: the analytics scrub deletes any key
      // containing the word `message` (free text is where model names leak).
      // This value is a driver capability string — it describes the GPU and
      // carries nothing about the model — so it is worth keeping intact.
      ...(detail.status ? { webgl_status: detail.status } : {}),
      ...(detail.eventType ? { webgl_event_type: detail.eventType } : {}),
      // Only the gate's verdict may be filed as benign `webgl_unavailable`; an
      // explicit kind stops the scrub re-tagging a lookalike from its message.
      ...(device ? {} : { error_kind: nonDeviceErrorKind(err) }),
    });
  }, []);

  // Building footprint state (bounding box polygon in WGS84)
  const [footprint, setFootprint] = useState<[number, number][] | null>(null);
  const [styleVersion, setStyleVersion] = useState(0);
  // Tiles follow the app theme (#8802 R4); "Toggle style" flips them. The ref feeds the async map
  // construction and is synced in an effect (not during render) that runs before the construction and style effects.
  const theme = useViewerStore((s) => s.theme);
  const [styleFlipped, setStyleFlipped] = useState(false);
  const darkBasemap = (theme === 'dark') !== styleFlipped;
  const darkBasemapRef = useRef(darkBasemap);
  useEffect(() => { darkBasemapRef.current = darkBasemap; }, [darkBasemap]);
  /** The tile style the live map was last given; null before it exists. */
  const appliedDarkRef = useRef<boolean | null>(null);
  const footprintRef = useRef<[number, number][] | null>(null);

  // Compute building footprint from bounding box
  if (useChanged([mapConversion, projectedCRS, coordinateInfo, lengthUnitScale])) setFootprint(null);
  useEffect(() => {
    footprintRef.current = null;
    if (!mapConversion || !projectedCRS || !coordinateInfo) return;

    let cancelled = false;

    computeFootprintGeoJSON(mapConversion, projectedCRS, coordinateInfo, lengthUnitScale).then(fp => {
      if (cancelled) return;
      setFootprint(fp);
      footprintRef.current = fp;
    });

    return () => { cancelled = true; };
  }, [mapConversion, projectedCRS, coordinateInfo, lengthUnitScale]);

  const mapReady = useLocationMapReady((!!latLon || pickingOrigin) && !mapUnavailable);
  useEffect(() => {
    if (!mapReady || (!latLon && !pickingOrigin) || !containerRef.current) return;
    if (mapUnavailable) return;

    let cancelled = false;

    loadMaplibre().then(maplibregl => {
      if (cancelled || !containerRef.current) return;
      const center: [number, number] = latLon ? [latLon.lon, latLon.lat] : [0, 20];
      const zoom = latLon ? 15 : 0;

      // If map already exists, just fly to new position
      if (mapRef.current) {
        mapRef.current.flyTo({ center, zoom, duration: 1200 });
        markerRef.current = updateOriginMarker(maplibregl, mapRef.current, markerRef.current, latLon, locationKind === 'origin');
        return;
      }

      // Pre-flight, before MapLibre gets anywhere near our container: its
      // constructor builds the canvas FIRST and asks for a WebGL context
      // second, so letting it fail leaves a half-built canvas behind. Probing
      // first makes the fallback the user's first paint instead of a flash of
      // a broken map.
      if (!probeMapWebglSupport().supported) {
        degradeMap('probe_no_context', new Error('Failed to initialize WebGL (pre-flight probe)'));
        return;
      }
      // Rechecked after the device verdict, as in the initial state: maps mounted
      // together all pass that before any fails. Construction is synchronous.
      if (!mapConstructionAttemptsLeft()) {
        setMapUnavailable('map_load_failed');
        return;
      }

      // The probe is an optimisation, not a guarantee: it can pass and the
      // context still be refused a moment later when the GPU process is
      // contended (the reported `BindToCurrentSequence failed` case). This
      // callback is a microtask, so anything escaping it becomes an
      // *unhandled rejection* — which is exactly how this reached error
      // tracking as an uncaught error.
      const container = containerRef.current;
      appliedDarkRef.current = darkBasemapRef.current;
      const built = constructMap(maplibregl, {
        container,
        style: basemapStyleUrl(appliedDarkRef.current),
        center,
        zoom,
        // Frame the CRS before the first interaction. A late fitBounds call
        // could move the camera after a user already picked a site.
        ...(pickingOrigin && initialArea && {
          bounds: [
            [initialArea.west, Math.max(-85, initialArea.south)],
            [initialArea.east + (initialArea.crossesAntimeridian ? 360 : 0), Math.min(85, initialArea.north)],
          ] as [[number, number], [number, number]],
          fitBoundsOptions: { padding: 12, maxZoom: 15 },
        }),
        attributionControl: false,
        interactive: true,
      });
      if ('error' in built) {
        // Unless `_setupPainter` threw (MapLibre cleans up after that itself),
        // `_setupContainer` has left its class, canvas and control containers
        // in our div. `mapRef` was never assigned, so the unmount cleanup cannot
        // reach them — purge here, before the fallback renders, so no frame
        // shows a dead canvas.
        const err = built.error;
        // Only MapLibre's own context refusal is a device verdict, and only its
        // own class says so: a message or name that merely looks like it is a
        // bug (#13645). Refused, the map took no context to hand back; only
        // its inert worker-pool listener stays (see `releaseFailedMap`).
        if (err instanceof maplibregl.GPUInitializationError) {
          purgeMapContainer(container);
          degradeMap('map_construction_failed', err);
          return;
        }
        // Anything else, even from inside its GPU setup, degrades this mount
        // without latching and keeps its own identity in error tracking. The
        // next mount retries, so release what the half-built map holds first.
        // Counted first, so nothing in the teardown can let it escape the cap.
        recordMapConstructionFailure();
        releaseFailedMap(built.partial, container);
        purgeMapContainer(container);
        console.warn('[location-map] map initialisation failed:', err);
        degradeMap('map_load_failed', err);
        return;
      }
      const map = built.map;

      // A built map has its painter: since 6.7, MapLibre throws `GPUInitializationError`
      // from the constructor when the context is refused, handled above.
      try {
        // A lost context would otherwise be restored by MapLibre calling
        // `_setupPainter()` again from inside a DOM listener — where a throw is
        // beyond any try/catch of ours. Tear down deterministically instead:
        // `remove()` detaches both the lost and restored listeners, so that
        // un-catchable path can never run. Deferred out of MapLibre's own stack.
        map.on('webglcontextlost', () => {
          if (mapRef.current !== map) return;
          mapRef.current = null;
          markerRef.current = null;
          queueMicrotask(() => disposeMap(map));
          degradeMap('context_lost', new Error('Failed to initialize WebGL (context lost)'));
        });

        // Without a listener MapLibre logs style/tile fetch failures straight to
        // console.error. These are transient network problems, not map failures,
        // so keep a breadcrumb and leave the map running.
        map.on('error', e => {
          console.warn('[location-map] maplibre error:', e?.error ?? e);
        });

        map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
        map.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-right');

        // Teal marker is the declared origin, independent of geometry bounds.
        const marker = updateOriginMarker(maplibregl, map, null, latLon, locationKind === 'origin');

        // Map click to place pin (only in edit mode)
        map.on('click', handleMapClick);

        mapRef.current = map;
        markerRef.current = marker;
        onMapCreated(maplibregl);
      } catch (err) {
        // Built but not yet in `mapRef`, so the unmount cleanup cannot reach it.
        // Counted first and released like a failed construction, then the
        // backstop degrades and reports (#13713).
        recordMapConstructionFailure();
        mapRef.current = null;
        markerRef.current = null;
        releaseFailedMap(map, container);
        purgeMapContainer(container);
        throw err;
      }

      // If footprint was already computed before the map was created, add it now
      if (footprintRef.current) {
        map.once('load', () => {
          const current = footprintRef.current;
          if (current) addFootprintToMap(map, current);
        });
      }
    }).catch(err => {
      // The backstop. Nothing above may escape this chain: with no handler the
      // derived promise rejects unhandled and PostHog records it as an
      // uncaught, error-level exception (issue #1914). Reaching here means the
      // maplibre chunk itself failed to load, or a throw after `constructMap`
      // returned — either way the panel degrades instead of throwing.
      if (cancelled) return;
      console.warn('[location-map] map initialisation failed:', err);
      degradeMap('map_load_failed', err);
    });

    return () => {
      cancelled = true;
    };
  }, [mapReady, latLon, locationKind, pickingOrigin, initialArea, handleMapClick, onMapCreated, mapUnavailable, degradeMap, mapRef]);

  // Add/update the footprint when it or the style changes, and repaint it when the theme
  // changes the container ink without a style reload.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!footprint) {
      removeFootprintFromMap(map);
      return;
    }

    const draw = () => addFootprintToMap(map, footprint);
    // Not `isStyleLoaded()`: it also waits for tiles, and by then `style.load` has already fired.
    if (map.getStyle()) {
      draw();
      return;
    }
    map.once('style.load', draw);
    return () => { map.off('style.load', draw); };
  }, [footprint, styleVersion, theme, mapRef]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      pickedMarkerRef.current?.remove();
      pickedMarkerRef.current = null;
      markerRef.current?.remove();
      markerRef.current = null;
      // Guarded: teardown throws if the context was already lost, and an
      // uncaught throw in cleanup unmounts the properties panel around us.
      if (mapRef.current) disposeMap(mapRef.current);
      mapRef.current = null;
    };
  }, [mapRef, pickedMarkerRef]);

  const handleStyleToggle = useCallback(() => setStyleFlipped(f => !f), []);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || appliedDarkRef.current === darkBasemap) return;
    appliedDarkRef.current = darkBasemap;
    map.setStyle(basemapStyleUrl(darkBasemap));
    // Re-add markers and layers after style fully loads
    map.once('style.load', () => {
      if (mapRef.current !== map) return;
      markerRef.current?.addTo(map);
      pickedMarkerRef.current?.addTo(map);
      // Trigger footprint layer re-add
      setStyleVersion(v => v + 1);
    });
  }, [darkBasemap, mapRef, pickedMarkerRef]);

  return {
    containerRef,
    mapReady,
    mapUnavailable,
    darkBasemap,
    handleStyleToggle,
  };
}
