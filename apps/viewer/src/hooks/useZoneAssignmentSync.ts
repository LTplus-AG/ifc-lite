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

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { shallow } from 'zustand/shallow';
import { useShallow } from 'zustand/react/shallow';
import { keepsFlatMeshesStored, ModelShapesChangedError } from '@/lib/geometry-backing/stored-flat-meshes';
import { storedSceneRead, storedSceneReadRevision, subscribeStoredSceneRead } from '@/lib/geometry-backing/stored-scene-read';
import { selectModelEvidenceInputs } from '@/lib/model-evidence-inputs';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { gatherZoneElementBounds } from '@/lib/zones/element-bounds';
import { recordZoneEvaluationOwner } from '@/lib/zones/evaluation-owner';
import { hasPendingSceneDrains, sceneDrainRevision, subscribeSceneDrain } from '@/lib/zones/zone-wait-gate';
import { useViewerStore, type ViewerState } from '@/store';
import { assignElementsToZoneSets } from '../lib/zones/index.js';

const RECOMPUTE_DEBOUNCE_MS = 200;
const NO_MODEL_INPUTS: readonly unknown[] = [];

interface AssignmentInputsStamp {
  readonly modelInputs: readonly unknown[];
  readonly geometryUpdateTick: number;
  readonly geometryContentVersion: number;
  readonly modelPlacementRevision: number;
  readonly mutationVersion: number;
  readonly zoneSets: ViewerState['zoneSets'];
  readonly sceneReadRev: number;
  readonly drainRev: number;
}

const assignmentInputStamps = new WeakMap<ViewerState['zoneAssignments'], AssignmentInputsStamp>();
let pendingSyncDebounce = false;

function captureAssignmentInputs(state: ViewerState): AssignmentInputsStamp {
  return {
    modelInputs: state.zoneSets.length ? selectModelEvidenceInputs(state) : NO_MODEL_INPUTS,
    geometryUpdateTick: state.geometryUpdateTick,
    geometryContentVersion: state.geometryContentVersion,
    modelPlacementRevision: state.modelPlacement.revision,
    mutationVersion: state.mutationVersion,
    zoneSets: state.zoneSets,
    sceneReadRev: storedSceneReadRevision(),
    drainRev: sceneDrainRevision(),
  };
}

function sameAssignmentInputs(a: AssignmentInputsStamp, b: AssignmentInputsStamp): boolean {
  return a.geometryUpdateTick === b.geometryUpdateTick
    && a.geometryContentVersion === b.geometryContentVersion
    && a.modelPlacementRevision === b.modelPlacementRevision
    && a.mutationVersion === b.mutationVersion
    && a.zoneSets === b.zoneSets
    && a.sceneReadRev === b.sceneReadRev
    && a.drainRev === b.drainRev
    && (a.modelInputs === b.modelInputs || shallow(a.modelInputs, b.modelInputs));
}

function hasStoredFlatModel(state: ViewerState): boolean {
  for (const model of state.models.values()) {
    if (keepsFlatMeshesStored(model)) return true;
  }
  return false;
}

/** Run the assignment engine once, synchronously, and write the result +
 *  timing into the store. Exported for tests / manual re-trigger (e.g. a
 * "recompute now" button); `useZoneAssignmentSync` is the auto-recompute
 * wiring. */
export function recomputeZoneAssignmentsNow(): void {
  const state = useViewerStore.getState();
  if (storedSceneRead() || hasPendingSceneDrains(state)) return;
  if ((state.models.size > 0 || state.geometryResult !== null) && !getGlobalRenderer()?.getScene()) return;
  pendingSyncDebounce = false;
  const stamp = captureAssignmentInputs(state);
  if (state.zoneSets.length === 0) {
    if (state.zoneAssignments.size > 0 || state.zoneAssignmentTiming !== null) {
      state.setZoneAssignments(new Map(), { elapsedMs: 0, elementCount: 0, zoneSetCount: 0, computedAt: Date.now() });
    }
    assignmentInputStamps.set(useViewerStore.getState().zoneAssignments, stamp);
    return;
  }
  const elements = gatherZoneElementBounds(state);
  const t0 = performance.now();
  const assignments = assignElementsToZoneSets(elements, state.zoneSets);
  const elapsedMs = performance.now() - t0;
  state.setZoneAssignments(assignments, {
    elapsedMs,
    elementCount: elements.length,
    zoneSetCount: state.zoneSets.length,
    computedAt: Date.now(),
  });
  const after = useViewerStore.getState();
  assignmentInputStamps.set(after.zoneAssignments, stamp);
  recordZoneEvaluationOwner(after, elements);
}

/**
 * Flush stale `zoneAssignments` synchronously when `force` is set or when the
 * computed map predates the live models, placement, mutations, zone sets, or
 * stored-scene-read revision (including inside the 200 ms sync debounce window).
 */
export function ensureZoneAssignmentsCurrent(force = false): void {
  const state = useViewerStore.getState();
  if (storedSceneRead() || hasPendingSceneDrains(state)) return;
  let needsRefresh = force || pendingSyncDebounce;
  if (!needsRefresh) {
    const stamp = assignmentInputStamps.get(state.zoneAssignments);
    if (stamp) {
      needsRefresh = !sameAssignmentInputs(stamp, captureAssignmentInputs(state));
    } else if (state.zoneAssignments.size === 0 && state.zoneSets.length > 0
      && (Boolean(getGlobalRenderer()?.getScene()) || hasStoredFlatModel(state))) {
      needsRefresh = true;
    }
  }
  if (!needsRefresh) return;
  if ((state.models.size > 0 || state.geometryResult !== null) && !getGlobalRenderer()?.getScene()) {
    const first = state.models.entries().next().value;
    throw new ModelShapesChangedError({ id: first?.[0] ?? '', name: first?.[1]?.name ?? '' });
  }
  recomputeZoneAssignmentsNow();
}

/** Mount once (e.g. in `ViewportContainer`) to keep `zoneAssignments` live
 *  as models load/unload and zones are authored. Renders nothing. */
export function useZoneAssignmentSync(): void {
  const modelInputs = useViewerStore(useShallow(s => s.zoneSets.length ? selectModelEvidenceInputs(s) : NO_MODEL_INPUTS));
  const geometryUpdateTick = useViewerStore((s) => s.geometryUpdateTick);
  const modelPlacement = useViewerStore((s) => s.modelPlacement);
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const zoneSets = useViewerStore((s) => s.zoneSets);
  const sceneReadRev = useSyncExternalStore(subscribeStoredSceneRead, storedSceneReadRevision);
  const drainRev = useSyncExternalStore(subscribeSceneDrain, sceneDrainRevision);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    pendingSyncDebounce = true;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      pendingSyncDebounce = false;
      // Always recompute on timer expiry: scene mesh drains (`useMeshEditDrain`,
      // streamed uploads) can update scene bounds after the store tick bumped.
      recomputeZoneAssignmentsNow();
    }, RECOMPUTE_DEBOUNCE_MS);
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      pendingSyncDebounce = false;
    };
  }, [modelInputs, geometryUpdateTick, modelPlacement, mutationVersion, zoneSets, sceneReadRev, drainRev]);
}
