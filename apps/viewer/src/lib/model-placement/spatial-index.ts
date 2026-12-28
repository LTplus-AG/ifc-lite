/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useViewerStore, type ViewerState } from '@/store';
import { instancedShardRevision } from '@/store/instancedShardModels';
import { hasPendingInstancedShards, type InstancedShardQueueEvent } from '@/store/instancedShardQueue';
import { gpuParametricRevision, hasPendingGpuParametricBlobs, type GpuParametricQueueEvent } from '@/store/gpuParametricQueue';
import { invalidateSpatialIndex, buildSpatialIndexForModel } from '@/utils/loadingUtils';
import { instancedEntityBoxes, withInstancedMeshes, withReleasedExportGeometry } from '@/utils/instancedExport';
import { modelIndices } from './model-indices';
import { storedFlatElements } from '@/lib/geometry-backing/stored-flat-evidence';
import { storedShapesDisplaced } from '@/lib/geometry-backing/stored-shapes-frame';
import type { FederatedModel } from '@/store/types';
import { displayedTranslation } from './state';
import { suppressedInstanceBoxes } from './suppressed-boxes';
import { equalTranslation, toRenderTranslation } from './translation';
import { modelLoadTrace, tracePhaseOnce } from '@/lib/perf/activeLoadTrace';
import { afterSceneSettled } from '@/lib/scene-settled';

/** Build (or rebuild) `modelId`'s spatial index from its PLACED geometry — flat
 * meshes plus GPU-instanced occurrences materialized at their current heading
 * and translation (`withInstancedMeshes`), so a raycast or bounds query
 * answers at the model's displayed position rather than its source
 * coordinates. The placement sync is the sole automatic builder; rotation
 * baking signals it through `geometryContentVersion` (#4890, #5275).
 *
 * Passes the renderer's own model index alongside the id-range bracket
 * (#4890 review): two federated models CAN have overlapping global-id
 * ranges (a collab-joined model re-using an id space a normally loaded model
 * already occupies), and the id-range filter alone would leak one model's
 * occurrences into the other's index — the renderer index disambiguates
 * exactly which model's template each materialized occurrence came from.
 *
 * The first build after a load is its `bvh.build` span (#6979): instanced
 * materialization plus the BVH, until the index publishes or is dropped. */
export function buildPlacedSpatialIndex(asked: ViewerState, modelId: string): Promise<boolean> {
  const { ifcDataStore, geometryResult } = asked.models.get(modelId) ?? {};
  if (!ifcDataStore || !geometryResult) return Promise.resolve(false);
  // Released CPU geometry (#10264) is read back first; resident geometry builds as before.
  return withReleasedExportGeometry((context) => {
    // The export queue can outlive this capture: never build from geometry the model replaced meanwhile (r4653239427).
    // It can outlive a move too: take the placement now, in the same tick as the snapshot the builder compares before it publishes.
    const state = useViewerStore.getState(), model = state.models.get(modelId);
    if (!model || model.geometryResult !== geometryResult) return Promise.resolve(false);
    if (storedShapesDisplaced(state, model)) return Promise.resolve(false); // no index rather than one without the stored elements (#14770)
    return tracePhaseOnce(modelLoadTrace(modelId), 'bvh.build').span('bvh.build', () => {
    const range = { modelId, idOffset: model.idOffset, maxExpressId: model.maxExpressId, rendererModelIndex: modelIndices(state.models).get(modelId) };
    // Instanced and GPU-tessellated entities go in as the scene's world boxes; only those it cannot answer for are materialized.
    const instanced = instancedEntityBoxes(range);
    const geometry = withInstancedMeshes(geometryResult, range, context, instanced?.fallbackIds);
    return buildSpatialIndexForModel(geometry.meshes, modelId, ifcDataStore, 'placed', [...instanced?.boxes ?? [], ...suppressedInstanceBoxes(range), ...storedBoxes(state, model)]);
    });
  }, [modelId], undefined, { includeGpuTessellated: false, stored: 'skip' });
}

/** The flat elements a reopened model keeps in its stored copy, as placed boxes: no shape is read for the index (#14770). */
function storedBoxes(state: ViewerState, model: FederatedModel) {
  const [x, y, z] = toRenderTranslation(displayedTranslation(state.modelPlacement, model.id));
  return Array.from(storedFlatElements(state, model, 'piece'), ({ globalId, renderBox: box }) => box && { expressId: globalId, bounds: {
    min: [box.min[0] + x, box.min[1] + y, box.min[2] + z] as [number, number, number],
    max: [box.max[0] + x, box.max[1] + y, box.max[2] + z] as [number, number, number],
  } }).filter((entry) => entry !== undefined);
}

/** Debounce the CPU query index, never geometry uploads. Generation guards in
 * the canonical builder prevent a late load or older move from publishing it. */
export function createPlacementIndexSync() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Cancels the wait for the settled, drawn scene, between the debounce and the build. */
  let cancelSettleWait: (() => void) | undefined;
  const cancelPending = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    cancelSettleWait?.();
    cancelSettleWait = undefined;
  };
  const pending = new Set<string>();
  const ready = (state: ViewerState, id: string): boolean => {
    const model = state.models.get(id);
    return !!model?.ifcDataStore && !!model.geometryResult
      && (model.loadState === undefined || model.loadState === 'complete')
      && !hasPendingInstancedShards(id)
      && !hasPendingGpuParametricBlobs(id)
      && !storedShapesDisplaced(state, model);
  };
  const signature = (state: ViewerState, id: string) => {
    const model = state.models.get(id)!;
    return { store: model.ifcDataStore!, meshes: model.geometryResult!.meshes,
      content: state.geometryContentVersion, instances: instancedShardRevision(id),
      gpuParametric: gpuParametricRevision(id),
      offset: model.idOffset, maxId: model.maxExpressId,
      rendererIndex: modelIndices(state.models).get(id),
      translation: displayedTranslation(state.modelPlacement, id),
      frame: state.modelPlacement.realignedFrameKey };
  };
  const indexed = new Map<string, ReturnType<typeof signature>>();
  const same = (a: ReturnType<typeof signature> | undefined, b: ReturnType<typeof signature>) =>
    !!a && a.store === b.store && a.meshes === b.meshes && a.content === b.content
    && a.instances === b.instances && a.gpuParametric === b.gpuParametric
    && a.offset === b.offset && a.maxId === b.maxId
    && a.rendererIndex === b.rendererIndex && a.frame === b.frame
    && equalTranslation(a.translation, b.translation);
  const schedule = (reset = false) => {
    if (!pending.size) return;
    if (timer || cancelSettleWait) {
      if (!reset) return;
      cancelPending();
    }
    timer = setTimeout(() => {
      timer = undefined;
      // A query index is not a load step: building it (instanced
      // materialisation plus the BVH) during the drain and finalize delays
      // the load. Keep the models pending until the scene has settled and
      // the viewport has drawn it: the build (~300 ms on large models) must
      // not run in front of that frame.
      const cancel = afterSceneSettled(build, () => true, Infinity);
      if (pending.size) cancelSettleWait = cancel; // build clears pending: a wait that already ended keeps no cancel
    }, 200);
  };
  const build = () => {
    cancelSettleWait = undefined;
    const latest = useViewerStore.getState();
    pending.clear();
    for (const [id] of latest.models) {
      if (!ready(latest, id)) continue;
      const next = signature(latest, id);
      if (same(indexed.get(id), next)) continue;
      indexed.set(id, next);
      void Promise.resolve().then(() => buildPlacedSpatialIndex(latest, id)).then(published => {
        // Keep the in-flight signature to avoid repeated builds on ordinary
        // store updates. A failed/stale build must be retryable on refresh.
        if (!published && indexed.get(id) === next) indexed.delete(id);
      }).catch(err => {
        if (indexed.get(id) === next) indexed.delete(id);
        console.warn('[spatial-index] Failed to start placed index build:', err);
      });
    }
  };
  const refresh = (state: ViewerState, reset = false) => {
    for (const [id, model] of state.models) {
      // Turned or moved to a shared frame: the index is from before that, and there is no other until the shapes are in place (#14770).
      if (model.ifcDataStore && storedShapesDisplaced(state, model) && (indexed.delete(id) || model.ifcDataStore.spatialIndex)) invalidateSpatialIndex(model.ifcDataStore);
      if (!ready(state, id)) continue;
      const next = signature(state, id);
      if (!same(indexed.get(id), next)) {
        if (!pending.has(id) && (indexed.has(id) || model.ifcDataStore!.spatialIndex)) invalidateSpatialIndex(model.ifcDataStore!);
        pending.add(id);
      }
    }
    schedule(reset);
  };
  return {
    refreshMissing(state: ViewerState) { refresh(state); },
    update(state: ViewerState, previous: ViewerState) {
      let moved = false;
      for (const [id, model] of state.models) {
        if (!model.ifcDataStore) continue;
        if (state.modelPlacement.realignedFrameKey !== previous.modelPlacement.realignedFrameKey || !equalTranslation(
          displayedTranslation(state.modelPlacement, id), displayedTranslation(previous.modelPlacement, id))) {
          invalidateSpatialIndex(model.ifcDataStore);
          indexed.delete(id);
          moved = true;
        } else if (state.geometryContentVersion !== previous.geometryContentVersion) {
          invalidateSpatialIndex(model.ifcDataStore);
        }
      }
      for (const id of indexed.keys()) if (!state.models.has(id)) indexed.delete(id);
      refresh(state, moved);
    },
    /** Shards travel outside the store (`instancedShardQueue`), so their
     * arrival and their upload reach the index here instead of via `update`. */
    instancedShards(event: InstancedShardQueueEvent, state: ViewerState) {
      if (event.kind === 'enqueued') {
        for (const modelId of event.modelIds) {
          const store = state.models.get(modelId)?.ifcDataStore;
          if (store) invalidateSpatialIndex(store);
        }
        return;
      }
      refresh(state);
    },
    /** GPU parametric blobs travel outside the store (`gpuParametricQueue`), so their
     * arrival and upload reach the spatial index here instead of via `update`. */
    gpuParametricBlobs(event: GpuParametricQueueEvent, state: ViewerState) {
      if (event.kind === 'enqueued') {
        if (event.modelId === '*') {
          indexed.clear();
          for (const model of state.models.values()) {
            if (model.ifcDataStore) invalidateSpatialIndex(model.ifcDataStore);
          }
        } else {
          indexed.delete(event.modelId);
          const store = state.models.get(event.modelId)?.ifcDataStore;
          if (store) invalidateSpatialIndex(store);
        }
        return;
      }
      refresh(state);
    },
    dispose() { cancelPending(); pending.clear(); },
  };
}
