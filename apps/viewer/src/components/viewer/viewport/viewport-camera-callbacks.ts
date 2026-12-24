/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { RefObject } from 'react';
import type { Renderer } from '@ifc-lite/renderer/core';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { applyViewpointToCamera } from '@/lib/presentation/apply-viewpoint';
import { useViewerStore, type CameraViewpoint } from '@/store';
import type { CameraCallbacks } from '@/store/types';
import { presetViewRotation } from '@/lib/preset-view-orientation';
import { rotateAboutVertical } from '@/lib/viewpoint-rotate-vertical';
import { frameSelectionBounds } from '@/lib/clash/capture-framing';
import { noModelShown } from '@/lib/visibility/visible-bounds';
import { getPlacementGeorefContext, transformBoundsForPlacementDraft } from '@/lib/geo/placement-georef-runtime';
import { wakeSceneProjectors } from '@/components/viewport-ui/scene/SceneProjectorProvider';
import { projectToCssScreen } from '../../../utils/projectScreen.js';
import { unionEntityBounds, type BoundingBox3D } from '../../../utils/viewportUtils.js';
import { createCentreSurfaceZoom } from '../zoomSurface.js';
import { deferSelectionFrameWhileHeld } from '../heldSelection.js';
import type { useAuthoringOverlay } from '../useAuthoringOverlay.js';
import { createStreamedFraming } from './viewport-streamed-framing.js';
import {
  computeBuildingExtentBounds,
  computeSceneFitBounds,
  createRenderableBoundsLookup,
  isValidFrameSpan,
  resolveRenderableIds,
  wholeModelBounds,
  type ViewportBoundsContext,
} from './viewport-bounds-resolution.js';

export interface ViewportCameraCallbacksContext extends ViewportBoundsContext {
  canvas: HTMLCanvasElement;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  renderer: Renderer;
  coordinateInfoRef: RefObject<CoordinateInfo | undefined>;
  selectedEntityIdRef: RefObject<number | null>;
  selectedEntityIdsRef: RefObject<Set<number>>;
  clashHighlightColorsRef: RefObject<Map<number, [number, number, number, number]> | null>;
  authoringOverlay: ReturnType<typeof useAuthoringOverlay>;
  updateCameraRotationRealtime: (rotation: { azimuth: number; elevation: number }) => void;
  calculateScale: () => void;
  getPickOptions: () => {
    isStreaming: boolean;
    hiddenIds: Set<number>;
    isolatedIds: Set<number> | null;
  };
}

/**
 * Build the `CameraCallbacks` bridge registered with the viewer store once a
 * `Renderer` finishes initializing.
 */
export function createViewportCameraCallbacks(
  ctx: ViewportCameraCallbacksContext,
): CameraCallbacks {
  const {
    canvas,
    canvasRef,
    renderer,
    rendererRef,
    geometryRef,
    coordinateInfoRef,
    selectedEntityIdRef,
    selectedEntityIdsRef,
    clashHighlightColorsRef,
    authoringOverlay,
    updateCameraRotationRealtime,
    calculateScale,
    getPickOptions,
  } = ctx;

  const camera = renderer.getCamera();
  const renderCurrent = () => {
    renderer.requestRender();
    wakeSceneProjectors();
  };

  const streamed = createStreamedFraming(camera, () => rendererRef.current === renderer);

  const applyViewpoint = (viewpoint: CameraViewpoint, animate = true, durationMs = 300) => {
    applyViewpointToCamera(camera, viewpoint, animate, durationMs);
    // Unchanged mode: skip the store write, which notifies every subscriber.
    if (useViewerStore.getState().projectionMode !== viewpoint.projectionMode) {
      useViewerStore.setState({ projectionMode: viewpoint.projectionMode });
    }
    renderCurrent();
    updateCameraRotationRealtime(camera.getRotation());
    calculateScale();
  };

  const orbitCamera = (deltaX: number, deltaY: number) => {
    camera.orbit(deltaX, deltaY, false);
    renderCurrent();
    updateCameraRotationRealtime(camera.getRotation());
    calculateScale();
  };

  const animateHorizontalRotation = (angle: number) => {
    const projectionMode = camera.getProjectionMode();
    // Keep CameraControls' spherical-orbit convention, then use the
    // shared viewpoint path so the ViewCube's animator interpolates it.
    applyViewpoint(
      {
        ...rotateAboutVertical(
          { position: camera.getPosition(), target: camera.getTarget(), up: camera.getUp() },
          angle,
        ),
        fov: camera.getFOV(),
        projectionMode,
        orthoSize: projectionMode === 'orthographic' ? camera.getOrthoSize() : undefined,
      },
      true,
      300,
    );
  };

  const idsToFrame = (): number[] => {
    const set = selectedEntityIdsRef.current;
    const single = selectedEntityIdRef.current;
    // A focused clash glows its pair via the clash-highlight channel WITHOUT
    // selecting it, so frame those ids too when there's no selection (#1277).
    // The glow outlives the click on another element, so that click wins (#13864).
    const hl = clashHighlightColorsRef.current;
    return set && set.size > 0
      ? Array.from(set)
      : single !== null
        ? [single]
        : hl && hl.size > 0 ? Array.from(hl.keys()) : [];
  };

  // The toolbar zoom-in stops short of the surface at the viewport centre (#5924).
  const centreZoom = createCentreSurfaceZoom(renderer, camera, canvas, getPickOptions);
  const zoomStep = (delta: number) => {
    centreZoom(delta);
    renderCurrent();
    calculateScale();
  };

  return {
    setPresetView: (view) => {
      // Pass actual geometry bounds to avoid distance drift. When the Cesium
      // world-context basemap is actually rendering, TOP/BOTTOM read as a map
      // (north up) instead of the building's IfcSite axes; elsewhere they stay
      // building-aligned (#1532). cesiumAvailable gates out a stale
      // cesiumEnabled after georef disappears (no basemap = no north-up).
      const { cesiumEnabled, cesiumAvailable } = useViewerStore.getState();
      const rotation = presetViewRotation(
        view,
        coordinateInfoRef.current?.buildingRotation,
        cesiumEnabled && cesiumAvailable,
      );
      camera.setPresetView(view, wholeModelBounds(ctx), rotation);
      renderCurrent();
      calculateScale();
    },
    setPresetDirection: (direction) => {
      // Diagonals are never north-up: the Cesium top remap only concerns the pole views.
      camera.setPresetDirection(
        direction,
        wholeModelBounds(ctx),
        coordinateInfoRef.current?.buildingRotation,
      );
      renderCurrent();
      calculateScale();
    },
    fitAll: () => {
      // Zoom to fit without changing view direction, framing what is VISIBLE (#5884).
      // While Cesium georeference placement editing is active, frame the current
      // transformed draft + gizmo ring without mutating the draft; outside edit
      // mode (or after cancel), ordinary scene bounds are preserved untouched.
      const baseTarget = computeSceneFitBounds(ctx, renderer, true);
      const state = useViewerStore.getState();
      const placementCtx = state.cesiumPlacementEditMode ? getPlacementGeorefContext() : null;
      const draftFit = placementCtx
        && state.cesiumPlacementDraftModelId === placementCtx.modelId
        && state.cesiumPlacementDraft
        ? placementCtx.draftFitTransform ?? null
        : null;
      const transformed = baseTarget && draftFit
        ? transformBoundsForPlacementDraft(baseTarget, draftFit)
        : null;
      const target = transformed && isValidFrameSpan(transformed.min, transformed.max)
        ? transformed
        : baseTarget;
      if (target) {
        camera.zoomExtent(target.min, target.max, 300);
        wakeSceneProjectors();
      }
      calculateScale();
    },
    home: () => {
      const models = useViewerStore.getState().models;
      const box = noModelShown(models.values())
        ? null
        : models.size > 1
          ? computeSceneFitBounds(ctx, renderer, false)
          : wholeModelBounds(ctx);
      if (!box) return; // all hidden: stay
      const currentCanvas = rendererRef.current?.getCanvas();
      const canvasShort = Math.min(currentCanvas?.clientHeight ?? 0, currentCanvas?.clientWidth ?? 0); // CSS px (#5383)
      camera.fitBoundsAdaptive(
        { min: box.min, max: box.max },
        { animate: true, duration: 500, viewportShortPx: canvasShort > 0 ? canvasShort : undefined },
      );
      wakeSceneProjectors();
      calculateScale();
    },
    zoomIn: () => zoomStep(-50),
    zoomOut: () => zoomStep(50),
    setInteractionMode: (mode) => {
      camera.setInteractionMode(mode);
    },
    setCameraRotation: ({ azimuth, elevation }) => {
      camera.setRotation(azimuth, elevation);
      renderCurrent();
      calculateScale();
    },
    rotateLeft: () => {
      animateHorizontalRotation(-Math.PI / 2);
    },
    rotateRight: () => {
      animateHorizontalRotation(Math.PI / 2);
    },
    selectionBounds: () => {
      const geom = geometryRef.current;
      const ids = idsToFrame();
      if (!geom || ids.length === 0) {
        console.warn('[Viewport] frameSelection: No selection or geometry');
        return null;
      }
      const boundsOf = createRenderableBoundsLookup(ctx);
      const framedIds = resolveRenderableIds(ctx, ids, 'frameSelection', boundsOf);
      const bounds = unionEntityBounds(null, framedIds, boundsOf);
      if (!bounds) console.warn('[Viewport] frameSelection: Could not get bounds for selected element');
      return bounds;
    },
    frameSelection: (durationMs = 300) => {
      if (deferSelectionFrameWhileHeld(durationMs)) return false;
      const ids = idsToFrame();
      const selection = () => [selectedEntityIdsRef.current, selectedEntityIdRef.current, clashHighlightColorsRef.current];
      let checked = selection();
      // Asked many times a second: the elements are compared only when the selection has been set again.
      const isStillSelected = () => {
        const current = selection();
        if (current.every((part, i) => part === checked[i])) return true;
        const now = idsToFrame();
        const same = now.length === ids.length && now.every((id, i) => id === ids[i]);
        if (same) checked = current;
        return same;
      };
      const streamedFrame = streamed.frame(ids, ({ min, max }) => {
        wakeSceneProjectors();
        return frameSelectionBounds(camera, renderer, min, max, durationMs, calculateScale);
      }, isStillSelected);
      if (streamedFrame) return streamedFrame;
      const bounds = useViewerStore.getState().cameraCallbacks.selectionBounds?.();
      if (!bounds) return false;
      wakeSceneProjectors();
      return frameSelectionBounds(camera, renderer, bounds.min, bounds.max, durationMs, calculateScale);
    },
    // A caller's NaN duration must not reach the camera animation, which would never finish.
    frameBounds: (min, max, options) => {
      const rawDuration = options?.durationMs;
      const durationMs = typeof rawDuration === 'number' && Number.isFinite(rawDuration) ? rawDuration : 300;
      wakeSceneProjectors();
      return frameSelectionBounds(camera, renderer, min, max, durationMs, calculateScale, options?.padding);
    },
    resolveHighlightIds: (ids) => resolveRenderableIds(ctx, ids, 'resolveHighlightIds'),
    frameEntities: (ids: number[]) => {
      // Deliberately NOT gated on `geometryRef.current`: once streaming has
      // released the mesh arrays, the renderer scene is the only source of bounds.
      if (ids.length === 0) return;
      const frame = (min: BoundingBox3D['min'], max: BoundingBox3D['max']) => {
        if (!isValidFrameSpan(min, max)) return false;
        camera.frameBounds(min, max, 300);
        wakeSceneProjectors();
        calculateScale();
        return true;
      };
      if (streamed.frame(ids, ({ min, max }) => frame(min, max))) return;
      const bounds = unionEntityBounds(null, ids, createRenderableBoundsLookup(ctx));
      if (bounds) frame(bounds.min, bounds.max);
    },
    frameBuildingExtent: () => {
      const target = computeBuildingExtentBounds(ctx, renderer);
      if (!target) return;
      if (isValidFrameSpan(target.min, target.max)) {
        camera.frameBounds(target.min, target.max, 300);
        wakeSceneProjectors();
        calculateScale();
      }
    },
    ...authoringOverlay,
    frameClashRegion: (min, max) => {
      const currentCanvas = rendererRef.current?.getCanvas();
      const canvasShort = Math.min(currentCanvas?.clientHeight ?? 0, currentCanvas?.clientWidth ?? 0); // CSS px (#5383)
      camera.fitBoundsAdaptive(
        { min, max },
        { animate: true, duration: 300, viewportShortPx: canvasShort > 0 ? canvasShort : undefined },
      );
      wakeSceneProjectors();
      calculateScale();
    },
    orbit: orbitCamera,
    projectToScreen: (worldPos: { x: number; y: number; z: number }) => {
      const c = canvasRef.current;
      if (!c) return null;
      return projectToCssScreen(camera, c, worldPos);
    },
    unprojectToFloor: (clientX, clientY, worldY) => {
      const c = canvasRef.current;
      if (!c) return null;
      const rect = c.getBoundingClientRect();
      const cssX = clientX - rect.left;
      const cssY = clientY - rect.top;
      // `rect.width > 0` before dividing (#2473).
      const x = rect.width > 0 ? (cssX / rect.width) * c.width : cssX;
      const y = rect.height > 0 ? (cssY / rect.height) * c.height : cssY;
      const ray = camera.unprojectToRay(x, y, c.width, c.height);
      if (!ray) return null;
      const dy = ray.direction.y;
      if (Math.abs(dy) < 1e-6) return null;
      const t = (worldY - ray.origin.y) / dy;
      if (!Number.isFinite(t) || t <= 0) return null;
      return {
        x: ray.origin.x + ray.direction.x * t,
        y: worldY,
        z: ray.origin.z + ray.direction.z * t,
      };
    },
    setProjectionMode: (mode) => {
      camera.setProjectionMode(mode);
      renderCurrent();
      calculateScale();
    },
    toggleProjectionMode: () => {
      camera.toggleProjectionMode();
      renderCurrent();
      calculateScale();
    },
    getProjectionMode: () => camera.getProjectionMode(),
    getViewpoint: () => ({
      position: camera.getPosition(),
      target: camera.getTarget(),
      up: camera.getUp(),
      fov: camera.getFOV(),
      projectionMode: camera.getProjectionMode(),
      orthoSize: camera.getProjectionMode() === 'orthographic' ? camera.getOrthoSize() : undefined,
    }),
    isCameraTweening: () => camera.isTweening(),
    applyViewpoint,
  };
}
