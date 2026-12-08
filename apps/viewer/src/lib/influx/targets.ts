/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { iterateEffectiveEntityIds } from '@ifc-lite/mutations';
import type { MatchAttribute } from './config';
import type { useViewerStore } from '@/store';
import { effectiveTreeEntityName } from '@/components/viewer/hierarchy/effectiveTypeEntities';
import { resolveEntityRefGlobalIdFromState } from '@/store/resolveEntityRef';

type ViewerState = ReturnType<typeof useViewerStore.getState>;
export interface InfluxTarget { modelId: string; expressId: number; GlobalId: string; Name: string; attributeName: string; type: 'IFCSPACE' | 'IFCSENSOR' }

/** The value a series tag is compared with. */
export function influxMatchKey(attribute: MatchAttribute) {
  return (target: InfluxTarget) => attribute === 'Name' ? target.attributeName : target.GlobalId;
}

/** The loaded models' data stores, or the single legacy store. */
export function influxStores(state: ViewerState) {
  return state.models.size ? [...state.models].map(([modelId, model]) => ({ modelId, store: model.ifcDataStore }))
    : [{ modelId: 'legacy', store: state.ifcDataStore }];
}

export function influxTargets(state: ViewerState) {
  const stores = influxStores(state);
  const targets: InfluxTarget[] = [];
  for (const { modelId, store } of stores) {
    if (!store) continue;
    // Effective enumeration: skips deleted spaces/sensors and includes ones created in the mutation overlay (#5236).
    const view = state.mutationViews.get(modelId);
    for (const { expressId, type } of iterateEffectiveEntityIds(store, view, ['IFCSPACE', 'IFCSENSOR'])) {
      const ref = { modelId, expressId };
      const GlobalId = resolveEntityRefGlobalIdFromState(state, ref);
      if (!GlobalId) continue;
      // Empty when the entity has no Name: display falls back to the GlobalId, matching must not.
      const attributeName = effectiveTreeEntityName(store, view, expressId, '');
      targets.push({ ...ref, GlobalId, Name: attributeName || GlobalId, attributeName, type: type === 'IFCSPACE' ? 'IFCSPACE' : 'IFCSENSOR' });
    }
  }
  return targets;
}
