/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Orchestrates zone assignment (issue #1810 v1): gathers a world-space AABB
 * for every element across EVERY loaded model (mirrors `useClash` owning
 * clash's gather-and-run step while `clashSlice` only holds state), runs
 * the pure `assignElementsToZoneSets` engine, and writes the result into
 * `zonesSlice`.
 *
 * Recomputes when:
 *  - the model inputs change, including when a model is added or removed.
 *    Snapshot-cache progress does not affect zone membership;
 *  - `geometryUpdateTick` bumps — geometry for a model can finish uploading
 *    to the `Scene` AFTER the model entry itself appears (streamed/async
 *    load), so relying on `models` alone would compute against incomplete
 *    bounding boxes;
 *  - `zoneSets` changes — any zone create/edit/delete/move.
 *
 * Debounced by `RECOMPUTE_DEBOUNCE_MS` so a burst of geometry ticks during a
 * big streamed load coalesces into one recompute instead of one per tick.
 * Mount once near the viewport root (`ZoneAssignmentSync` below), same
 * lifetime as the renderer.
 */

import { useEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { selectModelEvidenceInputs } from '@/lib/model-evidence-inputs';
import { recordZoneEvaluationOwner } from '@/lib/zones/evaluation-owner';
import { useViewerStore } from '@/store';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { storedFlatElements } from '@/lib/geometry-backing/stored-flat-evidence';
import { displayedTranslation } from '@/lib/model-placement/state';
import { toRenderTranslation } from '@/lib/model-placement/translation';
import { assignElementsToZoneSets, type ElementAABB } from '../lib/zones/index.js';

const RECOMPUTE_DEBOUNCE_MS = 200;
const NO_MODEL_INPUTS: readonly unknown[] = [];

/** Gather a world-space AABB for every entity the renderer's `Scene` has
 *  mesh data for — this already includes every loaded model (the scene is
 *  shared across federation) and already folds `MeshData.origin` (see
 *  `Scene.getEntityBoundingBox`), so no separate per-model AABB folding is
 *  needed here. */
function gatherElementBounds(): ElementAABB[] {
  const renderer = getGlobalRenderer();
  const scene = renderer?.getScene();
  if (!scene) return [];
  const byId = new Map<number, ElementAABB>();
  const add = (globalId: number, min: [number, number, number], max: [number, number, number]) => {
    const prev = byId.get(globalId);
    if (!prev) {
      byId.set(globalId, { globalId, min, max });
      return;
    }
    byId.set(globalId, {
      globalId,
      min: [Math.min(prev.min[0], min[0]), Math.min(prev.min[1], min[1]), Math.min(prev.min[2], min[2])],
      max: [Math.max(prev.max[0], max[0]), Math.max(prev.max[1], max[1]), Math.max(prev.max[2], max[2])],
    });
  };
  for (const globalId of scene.getAllMeshDataExpressIds()) {
    const bbox = scene.getEntityBoundingBox(globalId);
    if (!bbox) continue;
    add(globalId, [bbox.min.x, bbox.min.y, bbox.min.z], [bbox.max.x, bbox.max.y, bbox.max.z]);
  }
  const state = useViewerStore.getState();
  for (const model of state.models.values()) {
    const [dx, dy, dz] = toRenderTranslation(displayedTranslation(state.modelPlacement, model.id));
    for (const { globalId, renderBox } of storedFlatElements(state, model)) {
      if (!renderBox) continue;
      add(
        globalId,
        [renderBox.min[0] + dx, renderBox.min[1] + dy, renderBox.min[2] + dz],
        [renderBox.max[0] + dx, renderBox.max[1] + dy, renderBox.max[2] + dz],
      );
    }
  }
  return Array.from(byId.values());
}

/** Run the assignment engine once, synchronously, and write the result +
 *  timing into the store. Exported for tests / manual re-trigger (e.g. a
 * "recompute now" button); `useZoneAssignmentSync` is the auto-recompute
 * wiring. */
export function recomputeZoneAssignmentsNow(): void {
  const state = useViewerStore.getState();
  if (state.zoneSets.length === 0) {
    if (state.zoneAssignments.size > 0 || state.zoneAssignmentTiming !== null) {
      state.setZoneAssignments(new Map(), { elapsedMs: 0, elementCount: 0, zoneSetCount: 0, computedAt: Date.now() });
    }
    return;
  }
  const elements = gatherElementBounds();
  const t0 = performance.now();
  const assignments = assignElementsToZoneSets(elements, state.zoneSets);
  const elapsedMs = performance.now() - t0;
  state.setZoneAssignments(assignments, {
    elapsedMs,
    elementCount: elements.length,
    zoneSetCount: state.zoneSets.length,
    computedAt: Date.now(),
  });
  recordZoneEvaluationOwner(useViewerStore.getState(), elements);
}

/** Mount once (e.g. in `ViewportContainer`) to keep `zoneAssignments` live
 *  as models load/unload and zones are authored. Renders nothing. */
export function useZoneAssignmentSync(): void {
  const modelInputs = useViewerStore(useShallow(s => s.zoneSets.length ? selectModelEvidenceInputs(s) : NO_MODEL_INPUTS));
  const geometryUpdateTick = useViewerStore((s) => s.geometryUpdateTick);
  const modelPlacement = useViewerStore((s) => s.modelPlacement);
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const zoneSets = useViewerStore((s) => s.zoneSets);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      recomputeZoneAssignmentsNow();
    }, RECOMPUTE_DEBOUNCE_MS);
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, [modelInputs, geometryUpdateTick, modelPlacement, mutationVersion, zoneSets]);
}
