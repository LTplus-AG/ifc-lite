/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useEffect, useRef, type MutableRefObject } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import { useViewerStore, type ViewerState } from '@/store';
import { endClashScenePresentation } from '@/lib/clash/visibility-ownership';
import { displayedTranslation } from '@/lib/model-placement/state';
import { createPlacementIndexSync } from '@/lib/model-placement/spatial-index';
import { subscribeInstancedShards } from '@/store/instancedShardQueue';
import { subscribeGpuParametricBlobs } from '@/store/gpuParametricQueue';
import { placeInstances } from '@/lib/model-placement/instance-turns';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { placementMoved, staleMeasurementIds } from '@/lib/model-placement/spatial-invalidation';
import { equalTranslation, toRenderTranslation } from '@/lib/model-placement/translation';
import { createPreviewAnalysis } from '@/lib/model-placement/preview-analysis';
import { publishPlacementBounds } from '@/lib/model-placement/bounds-revision';
import { syncModelRotationsToRenderer } from './useModelRotationSync';

/** The same model index map as mesh/instance upload, never a second allocator. */
export function syncModelPlacements(renderer: Renderer, state: ViewerState, indices?: ReadonlyMap<string, number>, previous?: ViewerState): void {
  for (const [id, model] of state.models) {
    const displayed = displayedTranslation(state.modelPlacement, id);
    if (previous && equalTranslation(displayed, displayedTranslation(previous.modelPlacement, id))) continue;
    const translation = toRenderTranslation(displayed);
    const index = indices?.get(id) ?? 0;
    placeInstances(index, () => renderer.getScene?.()?.getModelTranslation?.(index).join(), () => renderer.setModelTranslation(index, translation));
    if (model.pointCloudHandleId !== undefined) {
      renderer.setPointCloudTranslation({ id: model.pointCloudHandleId }, translation);
    }
  }
  // Only on the INITIAL pass (no `previous`): `useModelRotationSync`'s own
  // subscription already pushes every heading change from here on, but it can
  // run before this hook's renderer/indices exist (mount ordering), and that
  // first push would then silently do nothing — so this hook's own first sync
  // pushes the declared headings once more, once the renderer is known (#4890).
  if (!previous) syncModelRotationsToRenderer(renderer, state, indices ?? modelIndices(state.models));
  publishPlacementBounds();
}

/** Mounted after geometry/point-cloud upload effects. Subscribe synchronously so
 * a pointer pick cannot observe the state revision before the renderer moves. */
export function useModelPlacementSync(
  rendererRef: MutableRefObject<Renderer | null>, initialized: boolean,
  indices: ReadonlyMap<string, number> | undefined, geometry: unknown,
): void {
  const previewAnalysis = useRef(createPreviewAnalysis());
  const placementIndex = useRef<ReturnType<typeof createPlacementIndexSync> | null>(null);
  placementIndex.current ??= createPlacementIndexSync();
  useEffect(() => {
    if (!initialized || !rendererRef.current) return;
    const sync = (state: ViewerState, previous?: ViewerState) => {
      const renderer = rendererRef.current;
      if (renderer) syncModelPlacements(renderer, state, indices, previous);
    };
    sync(useViewerStore.getState());
    const index = placementIndex.current!;
    index.refreshMissing(useViewerStore.getState());
    const unsubscribeShards = subscribeInstancedShards((event) => index.instancedShards(event, useViewerStore.getState()));
    const unsubscribeGpuParam = subscribeGpuParametricBlobs((event) => index.gpuParametricBlobs(event, useViewerStore.getState()));
    const unsubscribe = useViewerStore.subscribe((state, previous) => {
      index.update(state, previous);
      if (state.modelPlacement === previous.modelPlacement) return;
      sync(state, previous);
      const restored = previewAnalysis.current(state, previous, rendererRef.current!);
      if (!placementMoved(state, previous)) return;
      if (restored) { useViewerStore.setState(restored); state.resetMeasureGesture(); return; }
      useViewerStore.setState({ placementStaleMeasurements: staleMeasurementIds(state) });
      state.resetMeasureGesture();
      if (state.clashResult || state.clashSelectedId !== null || state.clashSolidStatus !== 'none') {
        endClashScenePresentation(useViewerStore.getState, 'model-removed'); // Surviving-model cleanup also cancels in-flight solids.
      }
      state.setPointCloudDeviationComputed(false);
      if (state.pointCloudColorMode === 'deviation') state.setPointCloudColorMode('rgb');
    });
    return () => { unsubscribe(); unsubscribeShards(); unsubscribeGpuParam(); index.dispose(); };
  }, [rendererRef, initialized, indices, geometry]);
}
