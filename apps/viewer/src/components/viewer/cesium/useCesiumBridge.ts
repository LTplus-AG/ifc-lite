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
import {
  computeCesiumPlacement,
  groundInModelFrame,
} from '@/lib/geo/cesium-placement';
import type { GroundHeight } from '@/lib/geo/ground-height';
import { GroundHeightReader } from '@/lib/geo/ground-height-reader';
import { egm96Undulation } from '@ifc-lite/geo';
import { bendsAwayFromAnchorPlane } from '@/lib/geo/globe-placement';
import { holdCameraY, type ViewerHeightFrame } from '@/lib/geo/viewer-up-scale';
import { getGlobalRenderer } from '@/hooks/useBCF';
import { getCesiumModule } from './cesium-module';
import type { CesiumViewerLifetime } from './cesium-viewer-lifetime';

export interface UseCesiumBridgeParams {
  status: 'idle' | 'loading' | 'ready' | 'error';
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
}

export interface UseCesiumBridgeResult {
  /** Bumped whenever the bridge is replaced, so dependants rebuild against it. */
  bridgeVersion: number;
}

export function useCesiumBridge({
  status,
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

  const groundReaderRef = useRef<GroundHeightReader>(null);
  groundReaderRef.current ??= new GroundHeightReader();

  // The globe takes a second or more to start. The ground height is asked for
  // meanwhile, so it is usually there when the model is placed.
  useEffect(() => {
    const reader = groundReaderRef.current;
    const conversion = cameraMapConversion ?? mapConversion;
    if (status === 'idle' || status === 'error') reader?.stop();
    if (status !== 'loading' || !conversion || !projectedCRS) return;
    let cancelled = false;
    void createCesiumBridge(
      conversion, projectedCRS, coordinateInfo, lengthUnitScale,
      undefined, heightsAreEllipsoidal, globePlacement,
    ).then((bridge) => {
      if (!cancelled && bridge) reader?.at({ lat: bridge.modelOrigin.latitude, lon: bridge.modelOrigin.longitude });
    }, (err) => { console.warn('[CesiumOverlay] could not locate the model for its ground height:', err); });
    return () => { cancelled = true; };
  }, [status, mapConversion, cameraMapConversion, projectedCRS, coordinateInfo, lengthUnitScale, heightsAreEllipsoidal, globePlacement]);
  useEffect(() => () => groundReaderRef.current?.stop(), []);

  // The suggestion is dropped as soon as the model has another position: the bridge there takes a
  // moment to build and may never come (#14679). The model's own height does not move it.
  const suggestedAtRef = useRef<string>(null);
  useEffect(() => {
    const position = JSON.stringify([projectedCRS, { ...(cameraMapConversion ?? mapConversion), orthogonalHeight: 0 }]);
    if (suggestedAtRef.current !== null && suggestedAtRef.current !== position) {
      setCesiumTerrainSource(null);
      setCesiumTerrainHeight(null);
      setCesiumTerrainSaveHeight(null);
    }
    suggestedAtRef.current = position;
  }, [mapConversion, cameraMapConversion, projectedCRS, setCesiumTerrainSource, setCesiumTerrainHeight, setCesiumTerrainSaveHeight]);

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
    if (status !== 'ready' || !mapConversion || !projectedCRS) {
      bridgeRef.current = null;
      cameraBridgeRef.current = null;
      prevPlacementRef.current = null;
      setGlobePlacementStatus(null);
      return;
    }

    let cancelled = false;

    (async () => {
      const Cesium = getCesiumModule();
      const viewer = viewerRef.current;
      const lifetime = viewerLifetimeRef.current;
      if (!Cesium || !viewer || !lifetime?.isLive(viewer)) return;

      const cameraConversion = cameraMapConversion ?? mapConversion;
      const usesSeparateCameraBridge = cameraConversion !== mapConversion;
      const cameraTentative = await createCesiumBridge(
        cameraConversion, projectedCRS, coordinateInfo, lengthUnitScale,
        undefined, heightsAreEllipsoidal, globePlacement,
      );
      if (cancelled || !lifetime.isLive(viewer)) return;
      if (!cameraTentative) {
        bridgeRef.current = null;
        cameraBridgeRef.current = null;
        setGlobePlacementStatus(null);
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
        return;
      }
      // Placement is purely IFC-authored — no terrain/storey clamp. The
      // tentative bridges already carry the model's authored altitude
      // (IfcMapConversion.OrthogonalHeight + geometry origin), so they ARE
      // the final bridges. computeCesiumPlacement is still called for the
      // clip-plane Y; placementHeight == ifcOriginHeight.
      const placement = computeCesiumPlacement({
        coordinateInfo,
        ifcOriginHeight: modelTentative.modelOrigin.height,
        terrainHeight: null,
        storeyElevations,
        viewerUpScale: modelTentative.viewerUpScale,
      });

      // The model bridge is the tentative one — placement == authored origin.
      const bridge = modelTentative;

      const { latitude: lat, longitude: lon } = cameraTentative.modelOrigin;
      const ground = groundReaderRef.current?.at({ lat, lon });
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
      publishGround(ground?.known ?? null, ground?.nearby ?? null);
      void ground?.later?.then((found) => {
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
      const { placementHeight, modelCenterY } = placement;
      const nextPlacement = { placementHeight, modelCenterY, viewerUpScale: bridge.viewerUpScale };
      if (!usesSeparateCameraBridge) {
        prevPlacementRef.current = nextPlacement;
      }
      if (!usesSeparateCameraBridge && prevPlacement !== null) {
        const dh = placement.placementHeight - prevPlacement.placementHeight;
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
      setGlobePlacementStatus({
        mode: bridge.placement.mode,
        anchorErrorMetres: bridge.placement.estimate?.total ?? null,
        prescribed: bridge.placement.prescribed,
      });
      setBridgeVersion((v) => v + 1);
    })();

    const cancel = () => { cancelled = true; };
    const stop = lifetimeRefStop(viewerLifetimeRef, cancel);
    return () => { cancel(); stop(); };
    // The data source, terrain switch and ion token are omitted: Effect 1 owns
    // them (it recreates the viewer when they change, which moves `status`).
  }, [
    status,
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
