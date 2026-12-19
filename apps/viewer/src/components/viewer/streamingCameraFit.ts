/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Initial camera auto-fit for `useGeometryStreaming`, plus the one-time
 * linear-infrastructure hint toast shared with post-stream finalization.
 */

import type { MutableRefObject } from 'react';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { useViewerStore } from '@/store';
import { toast } from '../ui/toast.js';
import type { Bounds, RobustFitBoundsAccumulator } from './robustFitBoundsAccumulator.js';
import { recordProvisionalScoutFit } from '@/hooks/ingest/earlyScoutSlot';
import { noteFinalFitBounds, visibleDirectSnapshotFit } from './sceneSnapshotOwnership.js';
import { captureCameraFit, computeBounds, unionBounds, withoutIds, type CameraFitSnapshot } from './streamingBounds.js';
import { activeLoadTrace, tracePhaseOnce } from '@/lib/perf/activeLoadTrace';

let linearFitHintShown = false;

export function notifyLinearFitHint(): void {
  if (linearFitHintShown) return;
  linearFitHintShown = true;
  toast.info('Linear infrastructure — pan along the alignment, or select an element and press F to zoom in');
}

export interface FitInitialStreamingCameraArgs {
  renderer: Renderer;
  scene: ReturnType<Renderer['getScene']>;
  geometry: MeshData[];
  coordinateInfo: CoordinateInfo | null | undefined;
  isStreaming: boolean;
  fitExcludedIds: ReadonlySet<number> | null | undefined;
  isProvisionalScout: boolean;
  restoreScoutCamera: ReturnType<typeof import('./streamingBounds.js').captureScoutCameraRestore> | undefined;
  cameraFittedRef: MutableRefObject<boolean>;
  robustFitAccRef: MutableRefObject<RobustFitBoundsAccumulator>;
  geometryBoundsRef: MutableRefObject<Bounds>;
  lastFitPolicyKindRef: MutableRefObject<'compact' | 'linear' | null>;
  cameraSnapshotRef: MutableRefObject<CameraFitSnapshot | null>;
}

/**
 * Fit a loaded source once; authoring keeps the user camera.
 */
export function fitInitialStreamingCamera(args: FitInitialStreamingCameraArgs): void {
  const {
    renderer,
    scene,
    geometry,
    coordinateInfo,
    isStreaming,
    fitExcludedIds,
    isProvisionalScout,
    restoreScoutCamera,
    cameraFittedRef,
    robustFitAccRef,
    geometryBoundsRef,
    lastFitPolicyKindRef,
    cameraSnapshotRef,
  } = args;

  if (useViewerStore.getState().session) {
    cameraFittedRef.current = true;
    return;
  }
  if (cameraFittedRef.current) return;

  const fitStart = performance.now();
  // Trim sparse outliers for framing while keeping the full AABB for clipping.
  const rbEarly = geometry.length > 0
    ? robustFitAccRef.current.update(geometry, { streaming: isStreaming, excludedIds: fitExcludedIds })
    : null;
  const robustEarly = rbEarly?.robust ?? null;
  const directFit = visibleDirectSnapshotFit(scene);
  let fitBounds = robustEarly;
  let sceneBoundsFull = robustEarly ? rbEarly!.full : null;
  const sb = coordinateInfo?.shiftedBounds;
  // Compute size first so `{ min: 0, max: 0 }` placeholders fall through to mesh bounds (#871).
  if (!fitBounds && sb) {
    const maxSize = Math.max(sb.max.x - sb.min.x, sb.max.y - sb.min.y, sb.max.z - sb.min.z);
    if (maxSize > 0 && Number.isFinite(maxSize)) {
      fitBounds = { min: { ...sb.min }, max: { ...sb.max } };
      sceneBoundsFull = fitBounds;
    }
  }
  if (!fitBounds && geometry.length > 0 && !isStreaming) {
    fitBounds = computeBounds(withoutIds(geometry, fitExcludedIds)) ?? computeBounds(geometry);
    sceneBoundsFull = fitExcludedIds?.size ? computeBounds(geometry) ?? fitBounds : fitBounds;
  }
  if (!fitBounds) return;

  const camera = renderer.getCamera();
  const canvas = renderer.getCanvas();
  const canvasShort = Math.min(canvas?.clientHeight ?? 0, canvas?.clientWidth ?? 0); // CSS px (#5383)
  geometryBoundsRef.current = unionBounds(directFit?.fitBounds ?? null, fitBounds);
  const policy = camera.fitBoundsAdaptive(geometryBoundsRef.current, { viewportShortPx: canvasShort > 0 ? canvasShort : undefined });
  lastFitPolicyKindRef.current = policy.kind;
  camera.setSceneBounds(unionBounds(directFit?.sceneBounds ?? null, sceneBoundsFull ?? fitBounds));
  camera.setOrbitAnchorBounds(robustEarly || directFit?.orbitAnchorBounds ? geometryBoundsRef.current : null);
  noteFinalFitBounds(geometryBoundsRef.current);
  cameraFittedRef.current = true;
  tracePhaseOnce(activeLoadTrace(), 'camera.fit').record('camera.fit', fitStart, performance.now(), {
    policy: lastFitPolicyKindRef.current ?? 'none',
    robust: robustEarly !== null,
  });
  cameraSnapshotRef.current = captureCameraFit(camera);
  if (isProvisionalScout) {
    recordProvisionalScoutFit(
      geometry,
      { bounds: geometryBoundsRef.current, cameraSnapshot: cameraSnapshotRef.current },
      restoreScoutCamera,
    );
  }
  if (lastFitPolicyKindRef.current === 'linear') {
    notifyLinearFitHint();
  }
}
