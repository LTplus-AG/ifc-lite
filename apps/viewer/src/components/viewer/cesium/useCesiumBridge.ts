/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The coordinate bridge: where the model's georeference becomes a place on the
 * globe.
 *
 * Split out of CesiumOverlay.tsx (#2593). This is the file that decides WHERE
 * the model sits — ENU/ECEF framing, grid convergence, geoid undulation,
 * terrain clamping, and the placement draft the gizmo previews. Its history is
 * the georeferencing one (#1408 convergence, #1427 altitude, #2526 the
 * map-absolute guard), which is a different subject from what the world view
 * draws, and now reads as one.
 *
 * ORDERING NOTE: call this hook where its effect sat — after the viewer effect,
 * before the model hook, which rebuilds its matrix from `bridgeVersion`.
 */

import { useEffect, useRef, useState, type RefObject } from 'react';
import { useViewerStore } from '@/store';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { createCesiumBridge, type CesiumBridge } from '@/lib/geo/cesium-bridge';
import { computeCesiumPlacement } from '@/lib/geo/cesium-placement';
import { groundInModelFrame } from '@/lib/geo/ground-in-model-frame';
import type { GroundHeight } from '@/lib/geo/ground-height';
import type { GroundHeightReader } from '@/lib/geo/ground-height-reader';
import { egm96Undulation } from '@ifc-lite/geo';
import { bendsAwayFromAnchorPlane } from '@/lib/geo/globe-placement';
import { holdCameraY, type ViewerHeightFrame } from '@/lib/geo/viewer-up-scale';
import { getGlobalRenderer } from '@/hooks/useBCF';
import { getCesiumModule } from './cesium-module';
import type { CesiumViewerLifetime } from './cesium-viewer-lifetime';

export interface UseCesiumBridgeParams {
  status: 'idle' | 'loading' | 'ready' | 'error';
  groundReader: GroundHeightReader;
  viewerRef: RefObject<InstanceType<typeof import('cesium').Viewer> | null>;
  /** Synchronously retired before the Viewer owning async terrain work dies. */
  viewerLifetimeRef: RefObject<CesiumViewerLifetime | null>;
  /** Written by this hook; read by the model, camera and solar hooks. */
  bridgeRef: RefObject<CesiumBridge | null>;
  /** The camera-side bridge, which diverges from the model's only while a
   *  placement draft is previewing. */
  cameraBridgeRef: RefObject<CesiumBridge | null>;
  mapConversion?: MapConversion;
  cameraMapConversion?: MapConversion;
  projectedCRS?: ProjectedCRS;
  coordinateInfo?: CoordinateInfo;
  lengthUnitScale: number;
  storeyElevations?: Map<number, number>;
  /** Notified when the resolved model origin changes or clears. */
  onBridgeOrigin?: (origin: { latitude: number; longitude: number } | null) => void;
}

export interface UseCesiumBridgeResult {
  /** Bumped whenever the bridge is replaced, so dependants rebuild against it. */
  bridgeVersion: number;
}

export function useCesiumBridge({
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
}: UseCesiumBridgeParams): UseCesiumBridgeResult {
  const heightsAreEllipsoidal = useViewerStore((s) => s.cesiumHeightsAreEllipsoidal);
  const setCesiumTerrainHeight = useViewerStore((s) => s.setCesiumTerrainHeight);
  const setCesiumTerrainSource = useViewerStore((s) => s.setCesiumTerrainSource);
  const setCesiumTerrainSaveHeight = useViewerStore((s) => s.setCesiumTerrainSaveHeight);
  const setCesiumTerrainClipY = useViewerStore((s) => s.setCesiumTerrainClipY);
  const globePlacement = useViewerStore((s) => s.cesiumGlobePlacement);
  const setGlobePlacementStatus = useViewerStore((s) => s.setCesiumGlobePlacementStatus);
  // Last-known placement altitude (in metres) used to keep the user's WORLD
  // camera position stable across bridge rebuilds. When the user toggles the
  // clamp or edits OrthogonalHeight, the model placement changes and the
  // entire viewer→ECEF frame translates with it; we offset the IFC viewer's
  // camera Y by the inverse so the user perceives the model moving instead
  // of the camera being dragged along.
  const prevPlacementRef = useRef<ViewerHeightFrame | null>(null);

  const suggestedAtRef = useRef<string>(null);

  // Tracks bridge readiness as state (not just a ref) so dependants re-run.
  const [bridgeVersion, setBridgeVersion] = useState(0);

  // ─── Effect 2: Build the coordinate bridge ──────────────────────────────
  // Resolves the bridge the GLB and the camera share, at the altitude the IFC
  // states, and installs it. The model loads into Cesium at its final altitude.
  //
  // The open terrain's ground height never moves the model and is never waited
  // for (#14679): what is known goes to the store with the bridge, and an answer
  // still outstanding is filled in when it arrives. It feeds the suggestion, the
  // clip plane and the camera floor.
  useEffect(() => {
    // Drop a suggestion before resolving a new position, even if that position
    // proves invalid. Editing only the model height leaves its ground unchanged.
    const cameraConversion = cameraMapConversion ?? mapConversion;
    const position = JSON.stringify([projectedCRS, { ...cameraConversion, orthogonalHeight: 0 }]);
    if (suggestedAtRef.current !== null && suggestedAtRef.current !== position) {
      setCesiumTerrainSource(null);
      setCesiumTerrainHeight(null);
      setCesiumTerrainSaveHeight(null);
    }
    suggestedAtRef.current = position;

    if (status !== 'ready' || !mapConversion || !projectedCRS) {
      bridgeRef.current = null;
      cameraBridgeRef.current = null;
      prevPlacementRef.current = null;
      setGlobePlacementStatus(null);
      onBridgeOrigin?.(null);
    }
    if (status === 'idle' || status === 'error') {
      groundReader.stop();
      return;
    }
    if (!cameraConversion || !projectedCRS) return;

    let cancelled = false;
    const cancel = () => { cancelled = true; };
    const locateCamera = () => createCesiumBridge(
      cameraConversion, projectedCRS, coordinateInfo, lengthUnitScale,
      undefined, heightsAreEllipsoidal, globePlacement,
    );
    if (status === 'loading') {
      // Start the terrain request while the globe loads. The ready bridge
      // reuses the pending read or its result at the same location.
      void locateCamera().then((bridge) => {
        if (!cancelled && bridge) groundReader.at({ lat: bridge.modelOrigin.latitude, lon: bridge.modelOrigin.longitude });
      }, (err) => { console.warn('[CesiumOverlay] could not locate the model for its ground height:', err); });
      return cancel;
    }
    if (!mapConversion) return;

    (async () => {
      const Cesium = getCesiumModule();
      const viewer = viewerRef.current;
      const lifetime = viewerLifetimeRef.current;
      if (!Cesium || !viewer || !lifetime?.isLive(viewer)) return;

      const usesSeparateCameraBridge = cameraConversion !== mapConversion;
      const cameraTentative = await locateCamera();
      if (cancelled || !lifetime.isLive(viewer)) return;
      if (!cameraTentative) {
        bridgeRef.current = null;
        cameraBridgeRef.current = null;
        setGlobePlacementStatus(null);
        onBridgeOrigin?.(null);
        return;
      }

      const modelTentative = usesSeparateCameraBridge
        ? await createCesiumBridge(
            mapConversion, projectedCRS, coordinateInfo, lengthUnitScale,
            undefined, heightsAreEllipsoidal, globePlacement,
          )
        : cameraTentative;
      if (cancelled || !lifetime.isLive(viewer)) return;
      if (!modelTentative) {
        bridgeRef.current = null;
        setGlobePlacementStatus(null);
        onBridgeOrigin?.(null);
        return;
      }
      // Both bridges already carry the IFC-authored altitude.
      const bridge = modelTentative;

      const { latitude: lat, longitude: lon } = cameraTentative.modelOrigin;
      const ground = groundReader.at({ lat, lon });
      const publishGround = (found: GroundHeight | null, nearby: number | null) => {
        setCesiumTerrainSource(found);
        setCesiumTerrainHeight(found?.ok ? found.height : null);
        setCesiumTerrainSaveHeight(found?.ok ? groundInModelFrame(found.height, { lat, lon }, heightsAreEllipsoidal) : null);
        // Ground read close by is no suggestion, but better to stand on than none, also when this place gives no height.
        const surface = found?.ok ? found.height : nearby;
        // terrainClipY stays in viewer-space; it represents the world terrain
        // altitude expressed in the camera bridge's committed frame. Draft
        // placement edits must not move this floor, or the camera will drift.
        // Exact placement bends the model with the Earth (r²/2R below the
        // anchor's tangent plane at its ends), so a flat viewer-space floor
        // would cut it; the clip is off there, unless the model stays within
        // the Auto threshold of that plane (a small IfcRigidOperation).
        // The model origin is ellipsoidal (orthometric + geoid N, #1355), so the
        // orthometric ground height gets the same N before it is drawn against it.
        setCesiumTerrainClipY(surface === null || bendsAwayFromAnchorPlane(bridge.placement) ? null : computeCesiumPlacement({
          coordinateInfo,
          ifcOriginHeight: cameraTentative.modelOrigin.height,
          terrainHeight: surface + egm96Undulation(lat, lon),
          storeyElevations,
          viewerUpScale: cameraTentative.viewerUpScale,
        }).terrainClipY);
      };
      publishGround(ground.known, ground.nearby);
      void ground.later?.then((found) => {
        if (!cancelled && lifetime.isLive(viewer)) publishGround(found, ground.nearby);
      });

      // World-camera stability: when this rebuild changes the placement
      // altitude (surface floor or OrthogonalHeight edited), shift the IFC
      // viewer-space camera Y by the inverse delta so the user's WORLD
      // camera ECEF position stays put. Without this, the entire frame
      // translates with the model and edits feel like the camera is
      // moving instead of the model — exactly what the user reported.
      const prevPlacement = prevPlacementRef.current;
      // Hold the height through the frame's Scale x FactorZ and centre, which can change too (#4675).
      const { placementHeight, modelCenterY } = bridge;
      const nextPlacement = { placementHeight, modelCenterY, viewerUpScale: bridge.viewerUpScale };
      if (!usesSeparateCameraBridge) {
        prevPlacementRef.current = nextPlacement;
      }
      if (!usesSeparateCameraBridge && prevPlacement !== null) {
        const dh = placementHeight - prevPlacement.placementHeight;
        // 5 cm threshold — rejects float jitter from cached terrain reads
        // re-flowing through the same effect, while a real placement edit
        // is always far larger.
        if (Math.abs(dh) > 0.05 || prevPlacement.viewerUpScale !== nextPlacement.viewerUpScale) {
          const renderer = getGlobalRenderer();
          if (renderer) {
            const cam = renderer.getCamera();
            const pos = cam.getPosition();
            cam.setPosition(pos.x, holdCameraY(pos.y, prevPlacement, nextPlacement), pos.z);
          }
        }
      }

      // Camera bridge: the separate camera-tentative when a placement draft
      // is previewing (camera holds the base frame while the model moves),
      // otherwise the model bridge itself. Both are already at their
      // authored altitude — no placement-override rebuild.
      const cameraBridge = usesSeparateCameraBridge ? cameraTentative : bridge;

      bridgeRef.current = bridge;
      cameraBridgeRef.current = cameraBridge;
      onBridgeOrigin?.(bridge.modelOrigin);
      setGlobePlacementStatus({
        mode: bridge.placement.mode,
        anchorErrorMetres: bridge.placement.estimate?.total ?? null,
        prescribed: bridge.placement.prescribed,
      });
      setBridgeVersion((v) => v + 1);
    })();

    const stop = lifetimeRefStop(viewerLifetimeRef, cancel);
    return () => { cancel(); stop(); };
    // The data source, terrain switch and ion token are omitted: Effect 1 owns
    // them (it recreates the viewer when they change, which moves `status`).
  }, [
    status,
    groundReader,
    mapConversion,
    cameraMapConversion,
    projectedCRS,
    coordinateInfo,
    lengthUnitScale,
    heightsAreEllipsoidal,
    storeyElevations,
    setCesiumTerrainHeight,
    setCesiumTerrainSource,
    setCesiumTerrainSaveHeight,
    setCesiumTerrainClipY,
    globePlacement,
    setGlobePlacementStatus,
    onBridgeOrigin,
    // Caller-owned refs: stable, so they never cause a rebuild.
    viewerRef,
    viewerLifetimeRef,
    bridgeRef,
    cameraBridgeRef,
  ]);

  return { bridgeVersion };
}

/** Subscribe without retaining a stale lifetime when a new viewer replaces it. */
function lifetimeRefStop(
  lifetimeRef: RefObject<CesiumViewerLifetime | null>,
  stop: () => void,
): () => void {
  return lifetimeRef.current?.onRetire(stop) ?? (() => {});
}
