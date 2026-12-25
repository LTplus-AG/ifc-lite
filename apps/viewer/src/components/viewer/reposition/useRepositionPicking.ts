/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { refuseCaptureHeldPick } from '@/lib/viewport-capture';
import { isGeometryHeld, isGeometryRestoreHeld } from '@/lib/pick-gating';
import type { EdgeLockInput } from '@ifc-lite/renderer';
import { EDGE_LOCK_DEFAULTS } from '@/store/constants';
import { useEffect, useRef, useState } from 'react';
import { useChanged } from '@/hooks/useChanged';
import { getGlobalRenderer } from '@/hooks/useBCF';
import { resolveEntityRef, useViewerStore } from '@/store';
import { addTranslation, toRenderTranslation, fromRenderTranslation, orthogonalAxis, constrainTranslation, subtractTranslation } from '@/lib/model-placement/translation';
import type { PlacementAnchor } from '@/lib/model-placement/state';
import { explainRaycastFilter, modelEntityIds, hitModelId, isEligiblePickModel, pickableFilter, pickContext, rejectedPickMessage } from '@/lib/model-placement/pick-eligibility';
import { resolve } from '@/i18n/registry';
import { storedFlatElements } from '@/lib/geometry-backing/stored-flat-evidence';
import { repositionInstanceIds } from '@/lib/model-placement/pick-instance-ids';
import { alignCornerHighlight, screenCornerSnapConfig } from '@/lib/snap/corner-assist';
import { afterSurfaceReadbacks, cancelMeasureReadbacks, viaSurfaceHoverReadback, viaSurfaceReadback } from '../measureReadback.js';
import { createIsolationFor } from './repositionIsolation';
import { useInstancedMembershipRevision } from '@/hooks/useSceneTriangleCounts';

export type PickRole = 'source' | 'target' | null;

/** Two-point align (#11505) takes the picks over: a stable callback that files the
 * anchor itself, in place of the move preview's source/target anchors, and
 * returns the role to pick next (null when finished). */
export type PickCapture = (role: 'source' | 'target', anchor: PlacementAnchor) => PickRole;

/** Uses the measurement tool's real mesh/scan snap path. Navigation remains
 * available on the other mouse buttons while left-click selects an anchor. */
export function useRepositionPicking(role: PickRole, finish: (role: PickRole) => void, onError: (message: string) => void, reference = '', capture?: PickCapture) {
  const [hover, setHover] = useState<PlacementAnchor | null>(null);
  const currentRenderer = getGlobalRenderer();
  if ((useChanged([role]) || !role || !currentRenderer?.getCanvas()) && hover !== null) setHover(null);
  const models = useViewerStore((state) => state.models);
  const previewModelIds = useViewerStore((state) => state.modelPlacement.preview?.modelIds);
  const instanceRevision = useInstancedMembershipRevision(role !== null);
  const instances = useRef<ReturnType<typeof repositionInstanceIds>>(new Map());
  // Refresh the inventory without replacing gesture listeners mid-click.
  useEffect(() => {
    instances.current = role ? repositionInstanceIds() : new Map();
  }, [role, models, instanceRevision]);
  useEffect(() => {
    const renderer = getGlobalRenderer(), canvas = renderer?.getCanvas();
    if (!role || !renderer || !canvas) return;
    const state = useViewerStore.getState(), preview = state.modelPlacement.preview;
    if (!preview) return;
    state.setRepositionPicking(true);
    let alive = true;
    const baked = new Set<number>();
    const ctx = pickContext(new Set(preview.before.keys()), reference, state.models);
    const accepts = (id: string) => isEligiblePickModel(role, id, ctx);
    for (const [id, model] of state.models) {
      if (!accepts(id)) continue;
      for (const entityId of modelEntityIds(model)) baked.add(entityId);
      for (const stored of storedFlatElements(state, model)) baked.add(stored.globalId);
    }
    let currentInstances: typeof instances.current | undefined;
    let isolationFor = createIsolationFor(baked);
    const pickIsolation = (isolated: Set<number> | null) => {
      if (currentInstances !== instances.current) {
        currentInstances = instances.current;
        const allowed = new Set(baked);
        for (const [modelId, ids] of currentInstances) {
          if (accepts(modelId)) for (const id of ids) allowed.add(id);
        }
        isolationFor = createIsolationFor(allowed);
      }
      return isolationFor(isolated);
    };
    let edgeLock: EdgeLockInput = { edge: null, meshExpressId: null, lockStrength: 0 };
    let lastRevision = state.modelPlacement.revision;
    const previousCursor = canvas.style.cursor;
    canvas.style.cursor = 'crosshair';
    const cast = (point: { clientX: number; clientY: number }, current: ReturnType<typeof useViewerStore.getState>,
      filter: { hiddenIds: Set<number>; isolatedIds: Set<number> | undefined }, lock: EdgeLockInput, searchCorners = false) => {
      const rect = canvas.getBoundingClientRect();
      return renderer.raycastSceneMagnetic(point.clientX - rect.left, point.clientY - rect.top,
        lock, {
          hiddenIds: filter.hiddenIds, isolatedIds: filter.isolatedIds,
          snapOptions: { snapToVertices: current.snapEnabled, snapToEdges: current.snapEnabled,
            snapToFaces: current.snapEnabled, snapToPointClouds: true, screenSnapRadius: 12,
            ...(searchCorners ? { screenCornerSnap: screenCornerSnapConfig(current.snapXray) } : {}) },
        });
    };
    /** Click-only: what an unrestricted raycast (same hidden/isolation) hit, to explain a refusal. */
    const explainMiss = (point: { clientX: number; clientY: number }): string => {
      const current = useViewerStore.getState();
      // Unlocked: the live edge lock may sit on an eligible edge and snap this cast back onto it.
      const result = cast(point, current, explainRaycastFilter(current), { edge: null, meshExpressId: null, lockStrength: 0 });
      const hitModel = hitModelId(result, (id) => resolveEntityRef(id).modelId);
      const message = rejectedPickMessage(role, hitModel, pickContext(ctx.moving, reference, current.models),
        current.models.keys(), (modelId) => current.models.get(modelId)?.name ?? modelId,
        pickableFilter(current.models, current.hiddenEntities, current.isolatedEntities, instances.current));
      return resolve(message.key, message.params);
    };
    const pick = (point: { clientX: number; clientY: number }): PlacementAnchor | null => {
      const current = useViewerStore.getState();
      if (!current.modelPlacement.preview) return null;
      if (!current.snapEnabled || (role === 'source' && lastRevision !== current.modelPlacement.revision)) {
        edgeLock = { edge: null, meshExpressId: null, lockStrength: 0 };
      }
      lastRevision = current.modelPlacement.revision;
      const isolatedIds = pickIsolation(current.isolatedEntities);
      const result = cast(point, current, { hiddenIds: current.hiddenEntities, isolatedIds }, edgeLock, true);
      if (result.edgeLock.shouldRelease) edgeLock = { edge: null, meshExpressId: null, lockStrength: 0 };
      else if (result.edgeLock.shouldLock && result.edgeLock.edge) edgeLock = {
        edge: result.edgeLock.edge, meshExpressId: result.edgeLock.meshExpressId, lockStrength: EDGE_LOCK_DEFAULTS.INITIAL_STRENGTH,
      };
      const target = result.snapTarget;
      const hitPoint = target?.position ?? result.intersection?.point;
      const id = target?.expressId ?? result.intersection?.expressId;
      if (!hitPoint || id === undefined) return null;
      const ref = resolveEntityRef(id);
      if (!accepts(ref.modelId)) return null;
      return { modelId: ref.modelId, point: fromRenderTranslation(hitPoint),
        kind: target?.type === 'vertex' ? 'vertex' : target?.type === 'edge' ? 'edge'
          : target?.type === 'face' || target?.type === 'face_center' ? 'face' : 'point' };
    };
    let ortho: 'x' | 'y' | undefined | 'z';
    const updateAnchor = (shiftKey: boolean, hit: PlacementAnchor) => {
      const current = useViewerStore.getState();
      current.setMoveAnchor(role, hit);
      const active = useViewerStore.getState().modelPlacement.preview;
      if (role === 'target' && shiftKey && active?.source) {
        const direction = subtractTranslation(hit.point, active.source.point);
        ortho = orthogonalAxis(direction, active.constraint, ortho);
        current.previewModelTranslation(constrainTranslation(direction, ortho));
      } else ortho = undefined;
      if (role === 'target') {
        const placed = useViewerStore.getState().modelPlacement.preview;
        if (placed?.source) {
          const endpoint = addTranslation(placed.source.point, placed.delta);
          alignCornerHighlight(renderer, toRenderTranslation(endpoint));
        }
      }
    };
    const readbackHost = {
      renderer,
      canvas,
      visibility: () => {
        const current = useViewerStore.getState();
        return { hiddenIds: current.hiddenEntities, isolatedIds: current.isolatedEntities };
      },
    };
    let moveEpoch = 0;
    let pendingDown = 0;
    const move = (event: PointerEvent) => {
      if (event.buttons !== 0 || pendingDown > 0) return;
      if (isGeometryHeld(useViewerStore.getState())) { setHover(null); return; }
      if (refuseCaptureHeldPick(renderer)) return;
      const pt = { clientX: event.clientX, clientY: event.clientY };
      const shiftKey = event.shiftKey;
      const rect = canvas.getBoundingClientRect();
      const epoch = moveEpoch;
      const runMove = () => {
        if (!alive || epoch !== moveEpoch || isGeometryHeld(useViewerStore.getState()) || refuseCaptureHeldPick(renderer)) return;
        const hit = pick(pt);
        setHover(hit);
        if (hit && role === 'target' && !capture) {
          try { updateAnchor(shiftKey, hit); }
          catch (error) { onError(error instanceof Error ? error.message : String(error)); }
        }
      };
      if (viaSurfaceHoverReadback(
        readbackHost, pt.clientX - rect.left, pt.clientY - rect.top,
        () => alive && epoch === moveEpoch && !isGeometryHeld(useViewerStore.getState()) && Boolean(useViewerStore.getState().modelPlacement.preview),
        runMove,
        () => { if (alive && epoch === moveEpoch) setHover(null); },
      )) return;
      runMove();
    };
    let nextRole: PickRole | undefined;
    let pendingCapture: { hit: PlacementAnchor; revision: number } | undefined;
    const down = (event: PointerEvent) => {
      if (event.button !== 0) return;
      event.preventDefault(); event.stopImmediatePropagation(); nextRole = undefined; pendingCapture = undefined;
      moveEpoch++;
      cancelMeasureReadbacks();
      if (isGeometryRestoreHeld(useViewerStore.getState())) {
        return;
      }
      if (refuseCaptureHeldPick(renderer)) return;
      const pt = { clientX: event.clientX, clientY: event.clientY };
      const shiftKey = event.shiftKey;
      const rect = canvas.getBoundingClientRect();
      const runDown = () => {
        if (!alive || isGeometryRestoreHeld(useViewerStore.getState()) || refuseCaptureHeldPick(renderer)) return;
        const hit = pick(pt);
        if (!hit) {
          // A preview that ended mid-pick leaves nothing to explain.
          if (useViewerStore.getState().modelPlacement.preview) onError(explainMiss(pt));
          return;
        }
        try {
          if (capture) pendingCapture = { hit, revision: useViewerStore.getState().modelPlacement.revision };
          else { updateAnchor(shiftKey, hit); nextRole = role === 'source' ? 'target' : null; }
        } catch (error) { onError(error instanceof Error ? error.message : String(error)); }
      };
      if (viaSurfaceReadback(
        readbackHost, pt.clientX - rect.left, pt.clientY - rect.top,
        () => alive && !isGeometryRestoreHeld(useViewerStore.getState()) && Boolean(useViewerStore.getState().modelPlacement.preview),
        () => { pendingDown--; runDown(); },
        () => { pendingDown--; },
      )) {
        pendingDown++;
        return;
      }
      runDown();
    };
    // Finish on click, after consuming the whole gesture. Changing the role on
    // pointerdown removed these listeners before release and also selected the
    // IFC entity through the ordinary viewer click handler.
    const release = (event: MouseEvent) => {
      if (event.button !== 0) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.type !== 'click') return;
      const runRelease = () => {
        const captured = pendingCapture;
        const next = nextRole;
        pendingCapture = undefined;
        nextRole = undefined;
        const current = useViewerStore.getState();
        // A click during a reopen's restore hold is ignored, even for a press picked just before it began.
        if (isGeometryRestoreHeld(current)) return;
        if (capture && captured?.revision === current.modelPlacement.revision) finish(capture(role, captured.hit));
        else if (next !== undefined) finish(next);
      };
      if (afterSurfaceReadbacks(renderer, () => alive, runRelease)) return;
      runRelease();
    };
    canvas.addEventListener('pointerup', release, true);
    canvas.addEventListener('click', release, true);
    canvas.addEventListener('pointermove', move, true);
    canvas.addEventListener('pointerdown', down, true);
    return () => {
      alive = false;
      moveEpoch++;
      cancelMeasureReadbacks();
      canvas.removeEventListener('pointerup', release, true);
      canvas.removeEventListener('click', release, true);
      canvas.removeEventListener('pointermove', move, true);
      canvas.removeEventListener('pointerdown', down, true);
      canvas.style.cursor = previousCursor;
      renderer.cornerMarkers?.set(null);
      useViewerStore.getState().setRepositionPicking(false);
    };
  }, [role, finish, onError, models, previewModelIds, reference, capture]);
  return hover;
}
