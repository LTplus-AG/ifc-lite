/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useViewerStore } from '@/store';
import type { MutableRefObject } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import { activeLoadTrace, tracePhaseOnce } from '@/lib/perf/activeLoadTrace';
import { visibleDirectSnapshotFit } from './sceneSnapshotOwnership.js';
import { peekShardHandoffScoutFit, takeAuthoritativeScoutReplacement } from '@/hooks/ingest/earlyScoutSlot';
import { robustFitBoundsFull } from './robustFitBoundsAccumulator.js';
import type { MeshData } from '@ifc-lite/geometry';
import { captureCameraFit, computeBounds, unionBounds, userMovedCamera, type Bounds } from './streamingBounds.js';

interface FitParams {
  renderer: Renderer;
  cameraFittedRef: MutableRefObject<boolean>;
  cameraSnapshotRef: MutableRefObject<Parameters<typeof userMovedCamera>[1]>;
  geometryBoundsRef: MutableRefObject<Bounds>;
  finalBoundsRefittedRef: MutableRefObject<boolean>;
  lastFitPolicyKindRef: MutableRefObject<'compact' | 'linear' | null>;
  complete: boolean;
  /** At completion, fit even without an earlier partial fit: an exact load under the global
   *  instance plan whose shards drain only after its stream ended has had no partial fit. */
  initialAtCompletion?: boolean;
}

/** Whether a COMPLETED load may hold instanced geometry only: the retained kernel (#7955), or a load the global instance
 * plan applied to (its keyed records joined the scene's templates; the flag alone does not say so, small files keep the
 * per-batch decision). An exact load under the plan takes the partial instance-only fit while it streams too, and keeps that
 * camera when its first flat batch arrives ({@link keepShardPartialFit}); its completion refit frames both. */
export function instanceOnlyLoadPossible(geometryKernel: string | undefined, scene: { hasKeyedTemplates?(): boolean }): boolean {
  return geometryKernel === 'retained' || scene.hasKeyedTemplates?.() === true;
}

/** Viewports (by their fitted flag) whose camera a streaming, partial instance-only fit framed last, with the fit
 *  bounds it set: every reset or refit replaces that object, so a mark outlives neither its fit nor its load. */
const partialShardFits = new WeakMap<MutableRefObject<boolean>, Bounds>();

/** #11390: on the first flat batch of an exact load under the global instance plan that a shard-only arrival already
 * framed while streaming, keep that camera and the user's moves since: a reset jumped the view mid-load. Scene bounds,
 * the orbit anchor and the fit bounds widen to the flat geometry at once; the completion refit frames flat and
 * instanced geometry together unless the user moved the camera. Consumes the partial-fit mark; true when kept. */
export function keepShardPartialFit(p: Pick<FitParams, 'renderer' | 'cameraFittedRef' | 'finalBoundsRefittedRef' | 'geometryBoundsRef'> & {
  geometryKernel: string | undefined; isStreaming: boolean | undefined; geometry: MeshData[]; shiftedBounds: Bounds | undefined;
}): boolean {
  const marked = partialShardFits.get(p.cameraFittedRef);
  partialShardFits.delete(p.cameraFittedRef);
  if (!marked || marked !== p.geometryBoundsRef.current || p.geometryKernel === 'retained' || !p.isStreaming || !p.cameraFittedRef.current
    || p.finalBoundsRefittedRef.current || p.renderer.getScene().hasKeyedTemplates?.() !== true) return false;
  const sb = p.shiftedBounds; // always set, but empty until real bounds exist
  const size = sb ? Math.max(sb.max.x - sb.min.x, sb.max.y - sb.min.y, sb.max.z - sb.min.z) : 0;
  const flat = sb && size > 0 && Number.isFinite(size) ? sb : computeBounds(p.geometry);
  if (!flat) return false; // nothing to widen to: reset and fit the flat geometry as before
  const camera = p.renderer.getCamera(), anchor = camera.getOrbitAnchorBounds();
  camera.setSceneBounds(unionBounds(camera.getSceneBounds(), flat));
  if (anchor) camera.setOrbitAnchorBounds(unionBounds(anchor, flat));
  p.geometryBoundsRef.current = unionBounds(p.geometryBoundsRef.current, flat);
  return true;
}

/** #7955: called only after a shard-only arrival (or its empty-flat completion).
 * Use renderer-owned, already transformed bounds; never compose another frame. */
export function fitInstanceOnlyBounds(p: FitParams): void {
  const initial = p.complete && !p.cameraFittedRef.current && p.initialAtCompletion === true;
  if (p.complete ? (!p.cameraFittedRef.current && !initial) || p.finalBoundsRefittedRef.current : p.cameraFittedRef.current) return;
  const scene = p.renderer.getScene();
  const boxes = Array.from(scene.getInstancedEntityIds()).flatMap(id => {
    const b = scene.getInstancedEntityBounds(id);
    return b ? [{ positions: Float64Array.of(b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z) }] : [];
  });
  const bounds = robustFitBoundsFull(boxes, { quiet: true });
  if (!bounds) return;
  const directFit = visibleDirectSnapshotFit(scene);
  const anchor = directFit ? unionBounds(directFit.orbitAnchorBounds ?? directFit.fitBounds, bounds.robust ?? bounds.full) : bounds.robust;
  const fit = anchor ?? bounds.full;
  const started = performance.now(), camera = p.renderer.getCamera();
  const scoutFit = peekShardHandoffScoutFit();
  const scoutMoved = scoutFit && userMovedCamera(p.renderer, scoutFit.cameraSnapshot);
  if (scoutMoved) p.cameraSnapshotRef.current = scoutFit.cameraSnapshot;
  if (scoutFit && p.complete) takeAuthoritativeScoutReplacement();
  if (!scoutMoved && !useViewerStore.getState().session && (!p.complete || !userMovedCamera(p.renderer, p.cameraSnapshotRef.current))) {
    // An authoritative shard fit supersedes the scout pose, including before its store mirror commits.
    if (scoutFit && !p.complete) takeAuthoritativeScoutReplacement();
    const canvas = p.renderer.getCanvas();
    const short = Math.min(canvas?.clientHeight ?? 0, canvas?.clientWidth ?? 0);
    const policy = camera.fitBoundsAdaptive(fit, { viewportShortPx: short > 0 ? short : undefined });
    p.lastFitPolicyKindRef.current = policy.kind;
    p.cameraSnapshotRef.current = captureCameraFit(camera);
  }
  camera.setSceneBounds(unionBounds(directFit?.sceneBounds ?? null, bounds.full));
  camera.setOrbitAnchorBounds(anchor);
  p.geometryBoundsRef.current = fit;
  p.cameraFittedRef.current = true;
  if (p.complete) p.finalBoundsRefittedRef.current = true;
  if (p.complete) partialShardFits.delete(p.cameraFittedRef); else partialShardFits.set(p.cameraFittedRef, fit);
  const phase = p.complete ? 'camera.refit' : 'camera.fit';
  tracePhaseOnce(activeLoadTrace(), phase).record(phase, started, performance.now(), { instancedOnly: true });
}

/** Refit when a shard-only federation arrival reset the camera flags after its
 * shards were uploaded. The direct snapshot is the primary model (index 0). */
export function fitDirectSnapshotFederation(p: Omit<FitParams, 'complete' | 'initialAtCompletion'>): void {
  if (p.cameraFittedRef.current || !p.renderer.getScene().getInstancedModelIndices().some(index => index !== 0)) return;
  fitInstanceOnlyBounds({ ...p, complete: true, initialAtCompletion: true });
}
