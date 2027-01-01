/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * CesiumOverlay — renders a globe with terrain, ground images and buildings
 * behind the WebGPU canvas, as real-world context for georeferenced models.
 *
 * Architecture:
 *   - A separate <div> behind the WebGPU <canvas> (z-index layering)
 *   - WebGPU canvas uses transparent clear color so Cesium shows through
 *   - Camera is synchronized every frame from the IFC viewer camera
 *   - CesiumJS is lazy-loaded on first activation to avoid bundle bloat
 *   - User controls remain on the WebGPU canvas; Cesium's are disabled
 *
 * Live edit support:
 *   - When georef props change (e.g. user edits EPSG, eastings, rotation),
 *     the coordinate bridge is rebuilt and the globe flies to the new location
 *   - The Cesium viewer itself is NOT recreated — only the bridge is updated
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, AlertTriangle } from 'lucide-react';
import { Spinner } from '@/components/ui/spinner';
import { useViewerStore } from '@/store';
import { showsGoogleMaps } from '@/store/slices/cesiumSlice';
import { useTranslation } from '@/i18n';
import { HudChip, HudItem } from '../viewport-ui/hud';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import type { CoordinateInfo, GeometryResult } from '@ifc-lite/geometry';
import type { CesiumBridge } from '@/lib/geo/cesium-bridge';
import { GroundHeightReader } from '@/lib/geo/ground-height-reader';
import { loadCesium } from './cesium/cesium-module';
import { addDataSourceLayer } from './cesium/addDataSourceLayer';
import { configureCesiumScene, createCesiumViewer, setupCesiumDataSource } from './cesium/initCesiumViewer';
import { refusal, refusalFrom, shownRefusal, type Refusal } from '@/lib/refusal';
import { createOpenTerrain } from './cesium/open-terrain';
import { OpenBuildingsSession, type OpenBuildingsPlace } from './cesium/open-buildings-session';
import { startGoogleTiles } from './cesium/google-tiles-session';
import { GoogleMapsMark } from './cesium/GoogleMapsMark';
import { useCesiumBridge } from './cesium/useCesiumBridge';
import { useCesiumModel, type UseCesiumModelParams } from './cesium/useCesiumModel';
import { useCesiumSolar } from './cesium/useCesiumSolar';
import { useCesiumCameraSync } from './cesium/useCesiumCameraSync';
import { bindGroundXray } from './cesium/bindGroundXray';
import { CesiumViewerLifetime } from './cesium/cesium-viewer-lifetime';
export interface CesiumOverlayProps {
  mapConversion?: MapConversion;
  cameraMapConversion?: MapConversion;
  projectedCRS?: ProjectedCRS;
  coordinateInfo?: CoordinateInfo;
  geometryResult?: GeometryResult | null;
  typeHidden?: UseCesiumModelParams['typeHidden'];
  /** IFC project length unit → metres (e.g. 0.001 for mm models). Default 1. */
  lengthUnitScale?: number;
  /** IfcBuildingStorey elevations (express id → metres, viewer-Y aligned).
   *  Used to clamp the model's ground-floor storey to terrain instead of
   *  the lowest geometry vertex (which can be a basement or foundation). */
  storeyElevations?: Map<number, number>;
  /** Storey isolation, class filter and manual isolation already intersected,
   *  exactly as the viewport receives it. The world view must hide what the
   *  viewport hides (#2578). */
  computedIsolatedIds?: ReadonlySet<number> | null;
}

export function CesiumOverlay({
  mapConversion,
  cameraMapConversion,
  projectedCRS,
  coordinateInfo,
  geometryResult,
  typeHidden,
  lengthUnitScale = 1,
  storeyElevations,
  computedIsolatedIds,
}: CesiumOverlayProps) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const creditLineRef = useRef<HTMLDivElement>(null);
  const creditPopupRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<InstanceType<typeof import('cesium').Viewer> | null>(null);
  /** Published synchronously after construction; retires all async owners (#4807). */
  const viewerLifetimeRef = useRef<CesiumViewerLifetime | null>(null);
  const [groundReader] = useState(() => new GroundHeightReader());
  const bridgeRef = useRef<CesiumBridge | null>(null);
  const cameraBridgeRef = useRef<CesiumBridge | null>(null);
  const rafRef = useRef<number | null>(null);
  // Bridges the model hook's teardown back to the viewer effect, which is
  // DECLARED FIRST and so cannot call the hook's return value directly. Read
  // only from that effect's cleanup, long after the assignment below.
  const invalidateModelRef = useRef<() => void>(() => {});
  const invalidateSolarRef = useRef<() => void>(() => {});
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [error, setError] = useState<Refusal | null>(null);
  /**
   * Non-fatal basemap trouble — a custom tile server the browser is not allowed
   * to read (#2685). Deliberately NOT `status: 'error'`: the overlay is
   * otherwise working (model, terrain, camera sync all live) and the hooks below
   * key off `status`, so failing the whole overlay over imagery would tear down
   * a working world context.
   */
  const [osmIncomplete, setOsmIncomplete] = useState(false);
  const [basemapWarning, setBasemapWarning] = useState<Refusal | null>(null);

  const cesiumEnabled = useViewerStore((s) => s.cesiumEnabled);
  const dataSource = useViewerStore((s) => s.cesiumDataSource);
  const storedCustomBasemap = useViewerStore((s) => s.cesiumCustomBasemap);
  // Null unless the custom source is actually selected, so editing the tile URL
  // while another basemap is showing does not tear down and rebuild the viewer.
  const customBasemap = dataSource === 'custom' ? storedCustomBasemap : null;
  const storedCustomTilesetUrl = useViewerStore((s) => s.cesiumCustomTilesetUrl);
  // Same reasoning as `customBasemap`: null unless this source is actually
  // selected, so editing the URL elsewhere does not tear down the viewer.
  const customTilesetUrl = dataSource === 'custom-3dtiles' ? storedCustomTilesetUrl : null;
  const ionToken = useViewerStore((s) => s.cesiumIonToken);
  const googleShown = useViewerStore(showsGoogleMaps);
  // Google's tiles are terrain already, and no other map may stand beside them.
  const terrainEnabled = useViewerStore((s) => s.cesiumTerrainEnabled) && !googleShown;

  // Active 3D context tileset (Google Photorealistic / OSM buildings) — kept so
  // solar mode can toggle its shadow casting/receiving.
  const tilesetRef = useRef<{ shadows?: unknown } | null>(null);
  const openBuildingsRef = useRef<OpenBuildingsSession | null>(null);
  const [buildingsEpoch, setBuildingsEpoch] = useState(0);
  const onBridgeOrigin = useCallback((origin: OpenBuildingsPlace | null) => {
    openBuildingsRef.current?.update(origin);
  }, []);

  // ─── Effect 1: Create/destroy the Cesium viewer (heavy, rare) ───────────
  useEffect(() => {
    if (!cesiumEnabled || !containerRef.current) return;

    let cancelled = false;
    /** Exact owner for this effect run; status gates all consumers. */
    let ownedViewer: InstanceType<typeof import('cesium').Viewer> | null = null;
    let ownedLifetime: CesiumViewerLifetime | null = null;
    const destroyOwnedViewer = () => {
      ownedLifetime?.retire();
      if (ownedViewer && !ownedViewer.isDestroyed?.()) ownedViewer.destroy();
      if (viewerRef.current === ownedViewer) viewerRef.current = null;
      if (viewerLifetimeRef.current === ownedLifetime) viewerLifetimeRef.current = null;
      ownedViewer = null;
      ownedLifetime = null;
    };
    // Cesium's `addEventListener` returns its own remover; hold it so the
    // cleanup can detach the basemap error listener with the effect.
    let removeBasemapErrorListener: (() => void) | null = null;
    setOsmIncomplete(false);
    setStatus('loading');
    setError(null);
    setBasemapWarning(null);

    (async () => {
      try {
        const Cesium = await loadCesium();
        if (cancelled || !containerRef.current || !creditLineRef.current || !creditPopupRef.current) return;

        const viewer = createCesiumViewer(Cesium, containerRef.current, ionToken, {
          line: creditLineRef.current, popup: creditPopupRef.current,
        });
        const lifetime = new CesiumViewerLifetime(viewer);
        ownedViewer = viewer;
        ownedLifetime = lifetime;
        viewerRef.current = viewer;
        viewerLifetimeRef.current = lifetime;
        if (cancelled) { destroyOwnedViewer(); return; }

        configureCesiumScene(Cesium, viewer);
        await setupCesiumDataSource({
          Cesium,
          viewer,
          lifetime,
          dataSource,
          ionToken,
          customBasemap,
          customTilesetUrl,
          isCancelled: () => cancelled,
          onBasemapWarning: setBasemapWarning,
          onTileset: (tileset) => { tilesetRef.current = tileset; },
          onBasemapErrorListener: (remover) => {
            if (cancelled) remover();
            else removeBasemapErrorListener = remover;
          },
        });
        if (cancelled || !lifetime.isLive(viewer)) { destroyOwnedViewer(); return; }

        if (terrainEnabled) {
          try {
            const terrainProvider = ionToken ? await Cesium.CesiumTerrainProvider.fromIonAssetId(1)
              : createOpenTerrain(Cesium, lifetime.host());
            if (terrainProvider && lifetime.isLive(viewer)) viewer.terrainProvider = terrainProvider;
          } catch (err) {
            if (lifetime.isLive(viewer)) console.warn('[CesiumOverlay] terrain unavailable:', err);
          }
        }
        if (ionToken && dataSource !== 'custom-3dtiles') {
          const tileset = await addDataSourceLayer(
            Cesium, viewer, dataSource, ionToken, lifetime, () => setOsmIncomplete(true),
            () => useViewerStore.getState().cesiumIonToken === ionToken,
          );
          if (!cancelled && lifetime.isLive(viewer)) {
            tilesetRef.current = tileset;
            if (!tileset && dataSource === 'osm-buildings') setOsmIncomplete(true);
          }
        }
        if (cancelled || !lifetime.isLive(viewer)) { destroyOwnedViewer(); return; }

        bindGroundXray(lifetime, dataSource);
        openBuildingsRef.current = !ionToken && dataSource === 'osm-buildings'
          ? new OpenBuildingsSession(
            Cesium,
            lifetime,
            tilesetRef,
            () => setBuildingsEpoch((value) => value + 1),
            () => setOsmIncomplete(true),
            () => setOsmIncomplete(false),
          )
          : null;
        if (googleShown) {
          startGoogleTiles({
            Cesium, lifetime, tilesetRef, origin: () => bridgeRef.current?.modelOrigin ?? null,
            onLoaded: () => setBuildingsEpoch((value) => value + 1),
          });
        }
        setStatus('ready');
      } catch (err) {
        if (!cancelled) {
          console.error('[CesiumOverlay] Init failed:', err);
          setError(err instanceof Error ? refusalFrom(err) : refusal('cesiumGeo.overlay.initFailed'));
          setStatus('error');
        }
      }
    })();

    return () => {
      cancelled = true;
      groundReader.cancelPending();
      destroyOwnedViewer();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      invalidateModelRef.current();
      bridgeRef.current = null;
      // The destroyed viewer also took the tileset + sun-path entities.
      openBuildingsRef.current = null;
      tilesetRef.current = null;
      invalidateSolarRef.current();
      removeBasemapErrorListener?.();
      removeBasemapErrorListener = null;
      setStatus('idle');
      setOsmIncomplete(false);
      setBasemapWarning(null);
    };
  }, [cesiumEnabled, ionToken, terrainEnabled, googleShown, dataSource, customBasemap, customTilesetUrl, groundReader]);

  // ─── Coordinate bridge: georeference to a place on the globe ────────────
  // After the viewer effect (it needs a live viewer for terrain sampling) and
  // before the model hook, which rebuilds its matrix from `bridgeVersion`.
  const { bridgeVersion } = useCesiumBridge({
    status,
    groundReader,
    viewerRef,
    viewerLifetimeRef,
    bridgeRef,
    cameraBridgeRef,
    mapConversion,
    cameraMapConversion,
    projectedCRS,
    coordinateInfo,
    lengthUnitScale,
    storeyElevations,
    onBridgeOrigin,
  });

  // ─── Model lifecycle: build, load, swap, keep the matrix current ────────
  // Called HERE, between the bridge and the solar study, because React runs a
  // component's effects — setups AND cleanups — in declaration order. Each
  // hook's header states what that buys it; moving a call changes teardown
  // order as much as setup order.
  const { modelRef: cesiumModelRef, modelEpoch: cesiumModelEpoch, invalidate: invalidateModel } = useCesiumModel({
    status,
    bridgeVersion,
    viewerRef,
    viewerLifetimeRef,
    bridgeRef,
    geometryResult,
    typeHidden,
    coordinateInfo,
    mapConversion,
    projectedCRS,
    lengthUnitScale,
    computedIsolatedIds,
  });
  invalidateModelRef.current = invalidateModel;

  // ─── Solar study: lighting, shadows, sun-path dome, sky ─────────────────
  // Declared AFTER the model hook: it applies shadow settings to the primitive
  // that hook owns, and keys on its epoch so a swapped-in model gets them.
  const { invalidate: invalidateSolar } = useCesiumSolar({
    status,
    bridgeVersion,
    viewerRef,
    viewerLifetimeRef,
    bridgeRef,
    modelRef: cesiumModelRef,
    modelEpoch: cesiumModelEpoch,
    contextEpoch: buildingsEpoch,
    tilesetRef,
    coordinateInfo,
  });
  invalidateSolarRef.current = invalidateSolar;

  // ─── Camera sync: mirror the viewport's pose onto the globe, per frame ──
  useCesiumCameraSync({ status, viewerRef, bridgeRef, cameraBridgeRef, rafRef });

  if (!cesiumEnabled || !mapConversion || !projectedCRS) {
    return null;
  }

  return (
    <>
      <div ref={containerRef} className="absolute inset-0 z-0" style={{ pointerEvents: 'none' }} />
      {/* The model canvas covers the globe and takes every click, so the attribution sits above it.
          Only its links and the popup take the pointer; a drag between them still orbits. */}
      <div className="pointer-events-none absolute left-0 top-0 z-(--z-scene) max-w-full">
        <GoogleMapsMark />
        <div ref={creditLineRef} className="[&_.cesium-widget-credits]:static! [&_a]:pointer-events-auto" />
      </div>
      <div ref={creditPopupRef} className="pointer-events-none absolute inset-0 z-(--z-hud-popover) *:pointer-events-auto" />
      {/* Starts the status chips below the 28px attribution line, which they would otherwise cover. */}
      <HudItem region="top-left" order={-1}>
        <div aria-hidden className={googleShown ? 'h-8' : 'h-1'} />
      </HudItem>
      {(status === 'loading' || (status === 'error' && error) || basemapWarning || osmIncomplete) && (
        // Top-left HudChips (#5504, charter #5478 item 22), stacked below the
        // level-display and edit-mode chips — one HudItem so all three share
        // a parent and lay out in the region's own column, never overlapping.
        <HudItem region="top-left" order={2}>
          <div className="flex flex-col items-start gap-1.5">
            {status === 'loading' && (
              <HudChip icon={<Spinner size="sm" className="text-muted-foreground" />}>
                {t('cesiumGeo.overlay.loadingLabel')}
              </HudChip>
            )}
            {status === 'error' && error && (
              <HudChip icon={<AlertCircle className="h-3.5 w-3.5 text-status-danger" aria-hidden />}>
                {shownRefusal(error, t)}
              </HudChip>
            )}
            {osmIncomplete && (
              <HudChip as="output" icon={<AlertTriangle className="h-3.5 w-3.5 text-status-warn" aria-hidden />}>
                {t('cesiumGeo.overlay.osmUnavailable')}
              </HudChip>
            )}
            {basemapWarning && (
              <HudChip as="output" icon={<AlertTriangle className="h-3.5 w-3.5 text-status-warn" aria-hidden />}>
                {shownRefusal(basemapWarning, t)}
              </HudChip>
            )}
          </div>
        </HudItem>
      )}
    </>
  );
}
