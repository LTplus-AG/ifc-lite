/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The gizmo shares its store draft with the Georeference tab. Projection wakes
// with the scene's shared projector, including on camera motion.
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';

import { PlainButton } from '@/components/ui/plain-button';
import { useTranslation } from '@/i18n';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { useProjectorTick } from '@/components/viewport-ui/scene';
import {
  closestYOnVerticalLineFromRay,
  getMapUnitScale,
  intersectRayWithHorizontalPlane,
  projectedDeltaToViewerDeltaForGeometry,
  viewerDeltaToProjectedDelta,
  viewerDeltaToProjectedDeltaForGeometry,
} from '@/lib/geo/cesium-placement';
import { orthogonalHeightDeltaToViewerDeltaForGeometry, viewerHeightDeltaToOrthogonalHeightDeltaForGeometry } from '@/lib/geo/viewer-up-scale';
import { findClampAnchorY } from '@/lib/geo/clamp-anchor';
import { viewerFrameCenter } from '@/lib/geo/map-absolute';
import { capturePointer, releasePointer } from '@/lib/pointer-capture';
import { publishPlacementGeorefContext, type PlacementDraftFitTransform } from '@/lib/geo/placement-georef-runtime';
import { surfacePlacementWorkspace } from '@/lib/site-workspace/navigation';
import { useViewerStore } from '@/store';
import { axisAngleDegrees, round2, roundToMm } from './cesium-placement-math';
import { placementWorldToViewerPoint, viewerPointToPlacementWorld } from '@/lib/geo/placement-rotation';
import type { TypeHiddenIds } from '../type-hidden-index';
import { RotationPivotPicker } from './RotationPivotPicker';
import { getGizmoWorldSize, projectGizmoGeometry, rayFromPointerEvent, rotationTipWorld, type WorldPoint } from './placement-gizmo-geometry';
import { useCesiumPlacementController } from './useCesiumPlacementController';

interface CesiumPlacementGizmoProps {
  modelId: string;
  mapConversion: MapConversion;
  baseMapConversion: MapConversion;
  projectedCRS?: ProjectedCRS;
  coordinateInfo?: CoordinateInfo;
  lengthUnitScale?: number;
  storeyElevations?: Map<number, number>;
  typeHidden?: TypeHiddenIds;
  computedIsolatedIds?: Set<number> | null;
}

// Drag math is anchored in WORLD SPACE (ray-plane / ray-line intersection)
// rather than projected screen-axis pixels; see the original module's note
// (now here) on why: screen-space linearisations alias badly when the gizmo
// plane is near-edge-on to the camera.
type DragState =
  | { mode: 'height'; anchorX: number; anchorZ: number; startWorldY: number; startDraft: { orthogonalHeight: number } }
  | { mode: 'xy'; planeY: number; startHit: WorldPoint; startDraft: { eastings: number; northings: number } }
  | { mode: 'rotation'; anchor: WorldPoint; planeY: number; startPointerAngle: number; startAngle: number;
    startConversion: MapConversion; pivotWorld: WorldPoint };

function pointerAngleAroundAnchor(hit: WorldPoint, anchor: WorldPoint): number | null {
  const x = hit.x - anchor.x;
  const z = hit.z - anchor.z;
  // The viewer's -Z is IFC's +Y, so rotating toward -Z increases the IFC angle.
  return Math.hypot(x, z) > 1e-6 ? Math.atan2(-z, x) * 180 / Math.PI : null;
}

export function CesiumPlacementGizmo({
  modelId,
  mapConversion,
  baseMapConversion,
  projectedCRS,
  coordinateInfo,
  lengthUnitScale = 1,
  storeyElevations,
  typeHidden,
  computedIsolatedIds,
}: CesiumPlacementGizmoProps) {
  const { t } = useTranslation();
  const controller = useCesiumPlacementController({ modelId, mapConversion, baseMapConversion, projectedCRS, coordinateInfo, lengthUnitScale });
  const { editMode, activeDraft, guardConversion, mapAbsoluteActive, rotationPivotWorld, setRotationAngle, updateDraft } = controller;
  const dragStateRef = useRef<DragState | null>(null);
  // Losing edit capability removes the captured handle. A later session must
  // start with a new press, rather than continuing its abandoned gesture.
  useEffect(() => {
    if (!editMode) dragStateRef.current = null;
  }, [editMode]);
  // Shared-projector wake (#5995, #5510) — re-renders on real camera motion
  // via the scene kernel's one shared `SceneProjector` tick instead of a
  // private `requestAnimationFrame` poll. Skipped while not editing.
  void useProjectorTick(editMode);

  // Surface Placement once per edit session (staying in Site → Placement when Site is open).
  // Keying reset on `cesiumPlacementEditMode` avoids jumping back during transient CRS re-classification.
  const storeEditMode = useViewerStore((s) => s.cesiumPlacementEditMode);
  const surfacedSessionRef = useRef(false);
  useEffect(() => {
    if (!storeEditMode) { surfacedSessionRef.current = false; return; }
    if (!editMode || surfacedSessionRef.current) return;
    surfacedSessionRef.current = true;
    surfacePlacementWorkspace(useViewerStore.getState(), modelId);
  }, [storeEditMode, editMode, modelId]);

  const { deltaAngle, deltaE, deltaN, deltaH } = controller;
  const gizmoHalfWorldSize = useMemo(() => getGizmoWorldSize(coordinateInfo), [coordinateInfo]);
  const { anchorWorld, draftFitTransform } = useMemo((): {
    anchorWorld: WorldPoint;
    draftFitTransform: PlacementDraftFitTransform;
  } => {
    const center = viewerFrameCenter(coordinateInfo);
    // Storey elevations use the original frame. Project the chosen elevation
    // in the same shifted frame as the Cesium camera and model.
    const anchorY = findClampAnchorY(coordinateInfo?.originalBounds, storeyElevations)
      - (coordinateInfo?.originShift.y ?? 0);
    let east = deltaE;
    let north = deltaN;
    if (deltaAngle !== 0 && !mapAbsoluteActive) {
      // Track the center's projected displacement, including the linear
      // rotation term. The authored origin offsets alone move even when
      // the center is the pivot and should remain fixed.
      const world = viewerPointToPlacementWorld(center, coordinateInfo);
      const before = viewerDeltaToProjectedDelta(world.x, world.z, baseMapConversion, projectedCRS, lengthUnitScale);
      const after = viewerDeltaToProjectedDelta(world.x, world.z, guardConversion, projectedCRS, lengthUnitScale);
      east += after.eastings - before.eastings;
      north += after.northings - before.northings;
    }
    // Project the draft's map-space displacement into the camera's viewer frame
    // (`baseMapConversion` axes, with the draft's offsets for the #2526 guard),
    // matching `CesiumOverlay`'s `cameraBridge` so the gizmo tracks the actual
    // orbited building even when `deltaAngle !== 0`.
    const cameraFrameConversion: MapConversion = {
      ...baseMapConversion,
      eastings: guardConversion.eastings,
      northings: guardConversion.northings,
      orthogonalHeight: guardConversion.orthogonalHeight,
    };
    const xyOffset = projectedDeltaToViewerDeltaForGeometry(
      east,
      north,
      cameraFrameConversion,
      projectedCRS,
      lengthUnitScale,
      coordinateInfo,
    );
    const yOffset = orthogonalHeightDeltaToViewerDeltaForGeometry(
      deltaH,
      cameraFrameConversion,
      projectedCRS,
      lengthUnitScale,
      coordinateInfo,
    );

    const anchor: WorldPoint = {
      x: center.x + xyOffset.x,
      y: anchorY + yOffset,
      z: center.z + xyOffset.z,
    };
    return {
      anchorWorld: anchor,
      draftFitTransform: {
        baseCenter: center,
        anchorWorld: anchor,
        offset: { x: xyOffset.x, y: yOffset, z: xyOffset.z },
        deltaAngleDeg: mapAbsoluteActive ? 0 : deltaAngle,
        gizmoRadius: mapAbsoluteActive ? gizmoHalfWorldSize : gizmoHalfWorldSize * 1.5,
        heightAxisMeters: gizmoHalfWorldSize * 1.25,
      },
    };
  }, [baseMapConversion, coordinateInfo, deltaE, deltaN, deltaH, deltaAngle,
    gizmoHalfWorldSize, guardConversion, lengthUnitScale, mapAbsoluteActive, projectedCRS, storeyElevations]);

  // Publish the context the docked panel's Georeference tab reads, regardless
  // of edit mode — the tab shows the saved anchor and an "edit" toggle even
  // before a drag session starts. `draftFitTransform` is published only while
  // actively editing so ordinary `Fit all` stays untouched outside edit mode.
  useEffect(() => {
    publishPlacementGeorefContext({
      modelId,
      mapConversion,
      baseMapConversion,
      projectedCRS,
      coordinateInfo,
      lengthUnitScale,
      canEdit: controller.canEdit,
      unavailableReason: controller.readOnlyCoordinateOperation
        ? 'properties.georef.coordinateOperationReadOnlyNotice' : 'cesiumGeo.placement.requiresProjectedCrs',
      draftFitTransform: editMode ? draftFitTransform : null,
    });
    return () => publishPlacementGeorefContext(null);
  }, [modelId, mapConversion, baseMapConversion, projectedCRS, coordinateInfo, lengthUnitScale,
    controller.canEdit, controller.readOnlyCoordinateOperation, editMode, draftFitTransform]);

  const pivot = useMemo(() => placementWorldToViewerPoint(rotationPivotWorld, coordinateInfo), [rotationPivotWorld, coordinateInfo]);

  const renderer = editMode ? getGlobalRenderer() : null;
  const camera = renderer?.getCamera();
  const canvas = renderer?.getCanvas();
  const projection = editMode && camera && canvas
    ? projectGizmoGeometry(camera, canvas, anchorWorld, gizmoHalfWorldSize, controller.deltaAngle)
    : null;

  const width = canvas?.clientWidth ?? 0;
  const height = canvas?.clientHeight ?? 0;
  const project = (point: WorldPoint) => camera?.projectToScreen(point, width, height) ?? null;
  const pivotScreen = mapAbsoluteActive ? null : project(pivot);
  // An IFC origin (or picked point) can be outside the current view. Keep
  // the ring near the visible model in that case, with the same rotation axis.
  const pivotVisible = pivotScreen && pivotScreen.x >= 0 && pivotScreen.y >= 0
    && pivotScreen.x <= width && pivotScreen.y <= height;
  // The fallback handle follows the displayed model's translated anchor;
  // the drag still rotates around `rotationPivotWorld` below.
  const rotationHandleCenter = pivotVisible ? pivot : anchorWorld;
  const rotationTip = mapAbsoluteActive ? null : project(rotationTipWorld(rotationHandleCenter, gizmoHalfWorldSize * 1.5, deltaAngle));
  const rotationPlaneY = rotationHandleCenter.y;

  const handleHeightPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (!projection) return;
    const ray = rayFromPointerEvent(e.clientX, e.clientY);
    if (!ray) return;
    const startWorldY = closestYOnVerticalLineFromRay(ray, anchorWorld.x, anchorWorld.z);
    if (startWorldY === null) return;
    e.preventDefault(); e.stopPropagation();
    capturePointer(e.currentTarget, e.pointerId);
    dragStateRef.current = { mode: 'height', startDraft: activeDraft, anchorX: anchorWorld.x, anchorZ: anchorWorld.z, startWorldY };
  }, [activeDraft, anchorWorld.x, anchorWorld.z, projection]);

  const handlePlanePointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (!projection) return;
    const ray = rayFromPointerEvent(e.clientX, e.clientY);
    if (!ray) return;
    const startHit = intersectRayWithHorizontalPlane(ray, anchorWorld.y);
    if (!startHit) return;
    e.preventDefault(); e.stopPropagation();
    capturePointer(e.currentTarget, e.pointerId);
    dragStateRef.current = { mode: 'xy', startDraft: activeDraft, planeY: anchorWorld.y, startHit };
  }, [activeDraft, anchorWorld.y, projection]);

  const handleRotationPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || dragStateRef.current) return;
    const ray = rayFromPointerEvent(e.clientX, e.clientY);
    const hit = ray && intersectRayWithHorizontalPlane(ray, rotationPlaneY);
    const startPointerAngle = hit && pointerAngleAroundAnchor(hit, rotationHandleCenter);
    if (startPointerAngle === null) return;
    e.preventDefault(); e.stopPropagation();
    capturePointer(e.currentTarget, e.pointerId);
    dragStateRef.current = {
      mode: 'rotation', anchor: rotationHandleCenter, planeY: rotationPlaneY, startPointerAngle,
      startAngle: axisAngleDegrees(guardConversion), startConversion: guardConversion, pivotWorld: rotationPivotWorld,
    };
  }, [guardConversion, rotationHandleCenter, rotationPivotWorld, rotationPlaneY]);

  const handlePointerMove = useCallback((e: React.PointerEvent<Element>) => {
    const dragState = dragStateRef.current;
    if (!dragState) return;
    e.preventDefault(); e.stopPropagation();

    const ray = rayFromPointerEvent(e.clientX, e.clientY);
    if (!ray) return;

    if (dragState.mode === 'rotation') {
      const hit = intersectRayWithHorizontalPlane(ray, dragState.planeY);
      const angle = hit && pointerAngleAroundAnchor(hit, dragState.anchor);
      if (angle !== null) {
        setRotationAngle(dragState.startAngle + angle - dragState.startPointerAngle, dragState.startConversion, dragState.pivotWorld);
      }
      return;
    }

    // The session baseline under this gesture's frozen draft — see the XY
    // note below (unchanged from the original `CesiumPlacementEditor`).
    const dragConversion = { ...baseMapConversion, ...dragState.startDraft };
    if (dragState.mode === 'height') {
      const worldY = closestYOnVerticalLineFromRay(ray, dragState.anchorX, dragState.anchorZ);
      if (worldY === null) return;
      const mus = getMapUnitScale(projectedCRS, lengthUnitScale);
      updateDraft({
        orthogonalHeight: roundToMm(dragState.startDraft.orthogonalHeight
          + viewerHeightDeltaToOrthogonalHeightDeltaForGeometry(
            worldY - dragState.startWorldY, dragConversion, projectedCRS, lengthUnitScale, coordinateInfo), mus),
      });
      return;
    }

    const hit = intersectRayWithHorizontalPlane(ray, dragState.planeY);
    if (!hit) return;
    const deltaX = hit.x - dragState.startHit.x;
    const deltaZ = hit.z - dragState.startHit.z;
    // Known remaining limit, inherited from the guard's design (unchanged
    // from `CesiumPlacementEditor`): on a map-absolute file every placement
    // consumer neutralises the SAVED anchor too, so an applied edit has no
    // effect while the new anchor stays within the 10 km detection window.
    const projectedDelta = viewerDeltaToProjectedDeltaForGeometry(deltaX, deltaZ, dragConversion, projectedCRS, lengthUnitScale, coordinateInfo);
    updateDraft({
      eastings: round2(dragState.startDraft.eastings + projectedDelta.eastings),
      northings: round2(dragState.startDraft.northings + projectedDelta.northings),
    });
  }, [baseMapConversion, coordinateInfo, lengthUnitScale, projectedCRS, setRotationAngle, updateDraft]);

  const handlePointerUp = useCallback((e: React.PointerEvent<Element>) => {
    if (!dragStateRef.current) return;
    dragStateRef.current = null;
    releasePointer(e.currentTarget, e.pointerId);
  }, []);

  if (!editMode) return null;
  if (activeDraft.pickingRotationPivot && !mapAbsoluteActive) {
    return <RotationPivotPicker modelId={modelId} coordinateInfo={coordinateInfo}
      groundY={coordinateInfo?.shiftedBounds?.min.y ?? anchorWorld.y}
      typeHidden={typeHidden} computedIsolatedIds={computedIsolatedIds} />;
  }
  const rotationControls = (
    <>
      <svg className="pointer-events-none absolute inset-0 z-20 h-full w-full">
        {rotationTip && (
          <circle cx={rotationTip.x} cy={rotationTip.y} r="9" fill="none" stroke="white" strokeWidth="3" />
        )}
        {pivotScreen && (
          <g transform={`translate(${pivotScreen.x} ${pivotScreen.y})`} pointerEvents="none">
            <circle r="8" className="fill-background stroke-foreground" strokeWidth="2" />
            <path d="M -5 0 H 5 M 0 -5 V 5" className="stroke-primary" strokeWidth="2" />
            <text x="12" y="4" className="fill-foreground stroke-background" strokeWidth="3"
              paintOrder="stroke" fontSize="12" fontWeight="600">{t('cesiumGeo.placement.pivotLabel')}</text>
          </g>
        )}
      </svg>
      {rotationTip && (
        <PlainButton
          type="button"
          aria-label={t('cesiumGeo.placement.dragRotationAriaLabel')}
          title={t('cesiumGeo.placement.dragRotationAriaLabel')}
          className="absolute z-23 cursor-grab rounded-full bg-transparent p-0 hover:bg-transparent active:cursor-grabbing"
          style={{ left: rotationTip.x - 16, top: rotationTip.y - 16, width: 32, height: 32 }}
          onPointerDown={handleRotationPointerDown} onPointerMove={handlePointerMove} onPointerUp={handlePointerUp} onPointerCancel={handlePointerUp}
        />
      )}
    </>
  );
  if (!projection) return rotationControls;

  const { planeCorners, center: padCenter, heightTip } = projection;
  const planePoints = planeCorners.map((point) => `${point.x},${point.y}`).join(' ');
  const minPlaneX = Math.min(...planeCorners.map((p) => p.x));
  const maxPlaneX = Math.max(...planeCorners.map((p) => p.x));
  const minPlaneY = Math.min(...planeCorners.map((p) => p.y));
  const maxPlaneY = Math.max(...planeCorners.map((p) => p.y));
  const hitPadding = 16;
  const [c0, c1, c2, c3] = planeCorners;
  const xAxisStart = { x: (c0.x + c3.x) / 2, y: (c0.y + c3.y) / 2 };
  const xAxisEnd = { x: (c1.x + c2.x) / 2, y: (c1.y + c2.y) / 2 };
  const zAxisStart = { x: (c0.x + c1.x) / 2, y: (c0.y + c1.y) / 2 };
  const zAxisEnd = { x: (c2.x + c3.x) / 2, y: (c2.y + c3.y) / 2 };

  return (
    <>
      <svg className="absolute inset-0 z-20 h-full w-full pointer-events-none">
        <defs>
          <pattern id="cesium-placement-grid" width="12" height="12" patternUnits="userSpaceOnUse">
            <path d="M 12 0 L 0 0 0 12" fill="none" stroke="rgb(45 212 191)" strokeWidth="0.8" opacity="0.45" />
          </pattern>
        </defs>
        <g style={{ pointerEvents: 'auto' }}>
          <polygon points={planePoints} fill="url(#cesium-placement-grid)" stroke="rgb(45 212 191)" strokeWidth="3" opacity="0.92" pointerEvents="none">
            <title>{t('cesiumGeo.placement.dragPlaneTitle')}</title>
          </polygon>
          <line x1={xAxisStart.x} y1={xAxisStart.y} x2={xAxisEnd.x} y2={xAxisEnd.y} stroke="white" strokeWidth="2" opacity="0.8" pointerEvents="none" />
          <line x1={zAxisStart.x} y1={zAxisStart.y} x2={zAxisEnd.x} y2={zAxisEnd.y} stroke="white" strokeWidth="2" opacity="0.8" pointerEvents="none" />
          <text x={padCenter.x} y={maxPlaneY + 22} textAnchor="middle" fill="rgb(153 246 228)" fontSize="11" fontFamily="monospace" fontWeight="700" pointerEvents="none">
            {t('cesiumGeo.placement.dragXYLabel')}
          </text>
          <line x1={padCenter.x} y1={padCenter.y} x2={heightTip.x} y2={heightTip.y} stroke="rgb(251 191 36)" strokeWidth="3" strokeLinecap="round" opacity="0.95" />
          <circle cx={heightTip.x} cy={heightTip.y} r="10" fill="rgb(251 191 36)" stroke="white" strokeWidth="2" cursor="grab" pointerEvents="none">
            <title>{t('cesiumGeo.placement.dragHeightTitle')}</title>
          </circle>
          <circle cx={padCenter.x} cy={padCenter.y} r="4" fill="white" stroke="rgb(45 212 191)" strokeWidth="2" />
        </g>
      </svg>

      <PlainButton
        type="button"
        aria-label={t('cesiumGeo.placement.dragPlaneAriaLabel')}
        className="absolute z-21 cursor-grab rounded-none bg-transparent p-0 hover:bg-transparent active:cursor-grabbing"
        style={{
          left: minPlaneX - hitPadding, top: minPlaneY - hitPadding,
          width: Math.max(56, maxPlaneX - minPlaneX + hitPadding * 2), height: Math.max(56, maxPlaneY - minPlaneY + hitPadding * 2),
        }}
        onPointerDown={handlePlanePointerDown} onPointerMove={handlePointerMove} onPointerUp={handlePointerUp} onPointerCancel={handlePointerUp}
      />
      <PlainButton
        type="button"
        aria-label={t('cesiumGeo.placement.dragHeightAriaLabel')}
        className="absolute z-22 cursor-grab rounded-full bg-transparent p-0 hover:bg-transparent active:cursor-grabbing"
        style={{ left: heightTip.x - 18, top: heightTip.y - 18, width: 36, height: 36 }}
        onPointerDown={handleHeightPointerDown} onPointerMove={handlePointerMove} onPointerUp={handlePointerUp} onPointerCancel={handlePointerUp}
      />
      {rotationControls}
    </>
  );
}
