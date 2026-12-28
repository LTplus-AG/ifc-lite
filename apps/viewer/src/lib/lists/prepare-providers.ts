/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { extractProjectUnits, ProjectUnits } from '@ifc-lite/parser';
import type { ViewerState } from '@/store';
import type { RenderFrameOffsets } from '@/components/viewer/tools/measure-modes/coordinates';
import { createProjectUnitListDataProvider, namedListSetReads } from './project-unit-quantities';
import type { ModelProviderPair } from './run-list';
import { makeWorldPositionGetter } from '../geo/entity-world-position';
import { zoneVolumeSiScale } from '../units/zone-volume-scale';
import { readSceneTriangleCounts } from '@/hooks/useSceneTriangleCounts';
import { modelTrianglesReady } from '../model-triangle-counts';
import { getLegacyMutationView } from '@/sdk/adapters/model-compat';
import { hasPendingSceneDrains } from '@/lib/zones/scene-drain-state';
import { storedFlatRenderBox } from '@/lib/geometry-backing/stored-flat-evidence';
import { peekViewerStore } from '@/store/viewerStoreHandle';

export type ListProviderState = Pick<ViewerState,
  'models' | 'ifcDataStore' | 'geometryResult' | 'zoneSets' | 'zoneAssignments' |
  'zoneApportionment' | 'toGlobalId' | 'mutationViews'>
  & Partial<Pick<ViewerState, 'pendingMeshEdits' | 'pendingMeshRemovals' | 'pendingMeshTranslations' | 'pendingMeshRotations'>>;

/** The provider inputs are explicit so document export does not depend on mounted panels. */
export function prepareListProviders(state: ListProviderState, renderFrame: RenderFrameOffsets) {
  const pairs: ModelProviderPair[] = [];
  const entries = state.models.size > 0
    ? [...state.models].flatMap(([modelId, model]) => model.ifcDataStore
      ? [{ modelId, store: model.ifcDataStore, name: model.name, geometry: model.geometryResult ?? state.geometryResult, view: state.mutationViews.get(modelId) }] : [])
    : state.ifcDataStore ? [{ modelId: 'default', store: state.ifcDataStore, name: '', geometry: state.geometryResult,
      view: getLegacyMutationView(state.mutationViews) }] : [];
  const modelUnits = new Map<string, ProjectUnits>();
  for (const { modelId, store, name, geometry, view } of entries) {
    const units = store.source.length > 0 ? extractProjectUnits(store.source, store.entityIndex) : ProjectUnits.empty();
    modelUnits.set(modelId, units);
    const toGlobalId = (expressId: number) => state.toGlobalId(modelId, expressId);
    const zoneContext = {
      zoneSets: state.zoneSets, zoneAssignments: state.zoneAssignments,
      apportionment: hasPendingSceneDrains(state) ? undefined : state.zoneApportionment,
      volumeSiScale: store.source.length > 0 ? zoneVolumeSiScale(units) : 1, toGlobalId,
      getTriangleCount: (expressId: number) => {
        const counts = readSceneTriangleCounts();
        return counts && modelTrianglesReady(state, modelId, counts) ? counts.get(toGlobalId(expressId)) ?? 0 : null;
      },
      getWorldPosition: makeWorldPositionGetter(store, geometry, renderFrame, toGlobalId, (globalId) => {
        // The live store, as for the meshes: a deleted element, or a model turned since, has no place in the stored copy.
        const live = peekViewerStore()?.getState();
        return live?.models.get(modelId)?.ifcDataStore === store ? storedFlatRenderBox(live, modelId, globalId) : undefined;
      }),
    };
    const provider = createProjectUnitListDataProvider(store, name, zoneContext, view);
    const { getPropertySets, getQuantitySets } = provider;
    pairs.push({ modelId, store, mutationView: view, provider,
      // Only the native provider's set methods can be replaced with direct
      // named reads. A wrapper may change what a set read means.
      setReadsForRun: current => namedListSetReads(current, () =>
        current.getPropertySets === getPropertySets && current.getQuantitySets === getQuantitySets
          && !current.getPropertySetsByName && !current.getQuantitySetsByName, store, view),
    });
  }
  return { pairs, providers: pairs.map((pair) => pair.provider), stores: pairs.map((pair) => pair.store), modelUnits, hasData: pairs.length > 0 };
}
