/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { placementGraph } from '@/lib/model-placement/placement-dependents';
import type { ViewerState } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import type { FederatedModel } from '@/store/types';
import { expandAffectedSet, type RemeshCause } from './affected-set';
import { colourMergedAmong } from './remesh-mesh-groups';

export type EditCause = RemeshCause | 'turned' | 'moved';
export type MeshRequestCause = EditCause | 'gpu-fallback';
export interface PlacementTargets {
  turnedId?: number;
  primaryId?: number;
  movedIds: readonly number[];
}

/** An attached move rebuilds the edited body and its refits together. Products carried only by its placement can be rebuilt independently. */
export function prepareRemeshTargets(
  store: IfcDataStore, view: MutablePropertyView | null, model: FederatedModel, models: ViewerState['models'],
  requested: number[], cause: MeshRequestCause, exact: boolean, placement: PlacementTargets,
) {
  const shape = cause === 'moved' || cause === 'gpu-fallback' ? 'shape' : cause === 'turned' ? 'hostsChanged' : cause;
  const targets = exact
    ? new Set(requested.filter((id) => !view?.isDeleted(id)))
    : expandAffectedSet(store, view, requested, shape);
  if (cause === 'gpu-fallback') {
    const fallback = new Set(requested);
    for (const id of targets) if (!fallback.has(id)) targets.delete(id);
  }
  // History can request a shape rebuild for the same batch that moved a product.
  // Its carried meshes are still independent of the bodies the edit reshaped.
  const required = placement.movedIds.length ? new Set(targets) : undefined;
  if (required && !exact) {
    const roots = placement.movedIds.filter((id) => targets.has(id));
    for (const id of placementGraph(store, view).dependents(roots)) targets.add(id);
  }
  const toGlobal = (id: number) => toGlobalIdFromModels(models, model.id, id);
  const colourMerged = colourMergedAmong(model, new Set([...targets].map(toGlobal)));
  const merged = new Set([...targets].filter((id) => colourMerged.has(toGlobal(id))));
  const allMerged = merged.size > 0 && merged.size === targets.size;
  const primaryMerged = placement.primaryId !== undefined
    ? merged.has(placement.primaryId)
    : cause === 'turned'
      ? placement.turnedId !== undefined && merged.has(placement.turnedId)
      : required
        ? [...required].some((id) => merged.has(id))
        : requested.every((id) => merged.has(id));
  const refused = merged.size > 0 && (allMerged || primaryMerged || (cause === 'shape' && !required) || cause === 'gpu-fallback');
  for (const id of merged) targets.delete(id);
  return { targets, globalIds: new Set([...targets].map(toGlobal)), partial: merged.size > 0, refused };
}
