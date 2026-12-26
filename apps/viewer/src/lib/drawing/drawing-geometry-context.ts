/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The live viewer's `DrawingGeometry` for one drawing request (#10264): the
 * store's models, placement and federation, the renderer's instanced
 * occurrences, and, only when something was released, the backing the
 * (test/debug-only) tap keeps. That module is loaded on demand, so a resident
 * drawing never pulls the backing stack into its bundle.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { federationRegistry } from '@ifc-lite/renderer';
import { useViewerStore, type EntityRef, type ViewerState } from '@/store';
import { getGlobalRenderer } from '@/hooks/useBCF';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { displayedTranslation } from '@/lib/model-placement/state';
import { modelInstancesReleased } from '@/lib/geometry-backing/geometry-owner-residency';
import { sceneGeometryReleased } from '@/lib/geometry-backing/scene-released';
import { hasInstancedShards } from '@/store/instancedShardModels';
import { GeometryUnavailableError, meshIsResident } from '@/lib/geometry-backing/geometry-readback';
import { hasRetainedGpuParametricBlobs } from '@/store/gpuParametricQueue';
import type { ModelGeometryBacking } from '@/lib/geometry-backing/geometry-backing-registry';
import { DrawingGeometry } from './drawing-geometry-source';
import { assertInstancedReady, instancedEpoch } from './drawing-instanced-presence';

// Loaded with this module on first drawing (`useDrawingGeneration`).
export { drawingMeshFilter } from './drawing-mesh-filter';

/**
 * The model (and local id) owning a global id by its registered range, or the
 * progressive registry's; `resolveEntityRef` would hand an id outside every
 * range to the first model. Only one model at offset zero, or legacy mode,
 * owns any id. Model choice and class lookup both go through this one lookup.
 */
export function drawingEntityOf(state: Pick<ViewerState, 'models' | 'resolveGlobalIdFromModels'>, globalId: number): EntityRef | undefined {
  if (state.models.size === 0) return { modelId: 'legacy', expressId: globalId };
  const ref = state.resolveGlobalIdFromModels(globalId) ?? federationRegistry.fromGlobalId(globalId);
  if (ref) return state.models.has(ref.modelId) ? { modelId: ref.modelId, expressId: ref.expressId } : undefined;
  const [only] = state.models;
  return state.models.size === 1 && only[1].idOffset === 0 ? { modelId: only[0], expressId: globalId } : undefined;
}

export const drawingModelOf = (state: Pick<ViewerState, 'models' | 'resolveGlobalIdFromModels'>, globalId: number): string | undefined =>
  drawingEntityOf(state, globalId)?.modelId;

function tessellatedDrawingGeometry(
  state: ViewerState, renderer: Renderer | null, scope: ReadonlySet<number> | undefined, visibleModels: readonly string[], isCurrent: () => boolean,
) {
  const scene = renderer?.getScene();
  const batches = () => scene?.getGpuTessellatedBatches?.().filter((batch) => !scope || scope.has(batch.modelIndices?.[0] ?? 0)) ?? [];
  const captured = batches();
  const retained = scope ? visibleModels.some((id) => hasRetainedGpuParametricBlobs(id)) : hasRetainedGpuParametricBlobs();
  if (captured.length === 0 && !retained) return undefined;
  const device = renderer?.getGPUDevice();
  if (!renderer || !device || captured.length === 0) throw new GeometryUnavailableError('GPU-tessellated geometry is unavailable while the viewport recovers');
  const epoch = instancedEpoch();
  const versions = captured.map((batch) => batch.entryRevision);
  const bounds = captured.map((batch) => batch.bounds);
  const fence = () => {
    if (!isCurrent()) throw new DOMException('A newer drawing request superseded this one', 'AbortError');
    assertInstancedReady(useViewerStore.getState(), renderer, epoch);
    const live = batches();
    const current = useViewerStore.getState();
    if (renderer.getGPUDevice() !== device || state.geometryContentVersion !== current.geometryContentVersion
      || state.modelPlacement !== current.modelPlacement || live.length !== captured.length
      || live.some((batch, i) => batch !== captured[i] || batch.entryRevision !== versions[i] || batch.bounds !== bounds[i])) {
      throw new GeometryUnavailableError('GPU-tessellated geometry changed during drawing readback');
    }
  };
  return {
    ids: new Set(captured.flatMap((batch) => batch.expressIds)),
    async *read(ids: ReadonlySet<number>) {
      if (ids.size === 0) return;
      const { readbackGpuBatchesAsMeshData } = await import('@ifc-lite/renderer/gpu-tessellation');
      for (const batch of captured) {
        if (!batch.expressIds.some((id) => ids.has(id))) continue;
        fence();
        const meshes = await readbackGpuBatchesAsMeshData(device, [batch], { entityIds: ids });
        fence();
        const produced = new Set(meshes.map((mesh) => mesh.expressId));
        if (batch.expressIds.some((id) => ids.has(id) && !produced.has(id))) {
          throw new GeometryUnavailableError('GPU-tessellated geometry is incomplete for this drawing');
        }
        if (meshes.length > 0) yield meshes;
      }
    },
  };
}

export async function liveDrawingGeometry(meshes: readonly MeshData[], isCurrent: () => boolean,
  renderer: Renderer | null = getGlobalRenderer(), copiesReady = false): Promise<DrawingGeometry> {
  const state = useViewerStore.getState();
  const indices = modelIndices(state.models);
  // Legacy single-model mode keeps no `models` entry: everything is one model.
  const legacy = state.models.size === 0;
  const visibleModels = legacy ? ['legacy'] : [...state.models].filter(([, model]) => model.visible).map(([id]) => id);
  // One model's instances stay released when another model joins and the scene as a whole is resident again. The other
  // model needs no stored copy then, and has no complete one while it loads. So each model has its own source (#15013).
  const allReleased = renderer ? sceneGeometryReleased(renderer) : false;
  const instancedReleased = new Set(renderer ? visibleModels.filter((id) => allReleased || modelInstancesReleased(renderer.getScene(), indices.get(id) ?? 0)) : []);
  let backing: (modelId: string) => ModelGeometryBacking | undefined = () => undefined;
  if (instancedReleased.size > 0 || !meshes.every(meshIsResident)) {
    const { activeGeometryBackingTap } = await import('@/lib/geometry-backing/backing-debug-hook');
    const tap = activeGeometryBackingTap();
    // Stored again after a turn (#14908), or not completed yet (#15013). Asked once: a copy that lost its instances stays open.
    if (!copiesReady && await tap?.replacements.ready()) return liveDrawingGeometry(meshes, isCurrent, renderer, true);
    backing = (modelId) => tap?.backing(modelId);
  }
  // The caller has already asserted every instanced occurrence is visible (`assertInstancedReady`), on this state.
  const visibleIndices = legacy ? undefined : new Set(visibleModels.map((id) => indices.get(id) ?? 0));
  return new DrawingGeometry(meshes, {
    modelOf: (globalId) => drawingModelOf(state, globalId),
    visibleModels,
    modelIndexOf: (modelId) => indices.get(modelId) ?? 0,
    headingFor: (modelId) => renderer?.getScene().getModelRotation?.(indices.get(modelId) ?? 0) ?? null,
    translationFor: (modelId) => displayedTranslation(state.modelPlacement, modelId),
    typeOf: (globalId) => {
      const ref = drawingEntityOf(state, globalId);
      const store = legacy ? state.ifcDataStore : ref && state.models.get(ref.modelId)?.ifcDataStore;
      return (ref && store?.entities.getTypeName(ref.expressId)) || undefined;
    },
    scene: renderer && !allReleased ? renderer.getScene() : null,
    tessellated: tessellatedDrawingGeometry(state, renderer, visibleIndices, visibleModels, isCurrent),
    instancedReleased,
    hasInstanced: (modelId) => hasInstancedShards(modelId),
    // The scene keeps listing its instanced entities after releasing their templates.
    listedInstanced: renderer && instancedReleased.size > 0 ? () => renderer.getScene().getInstancedEntityIds() : undefined,
    backing,
    isCurrent,
  });
}
