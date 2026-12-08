/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { useViewerStore } from '@/store';
import { effectiveSpatialMembers } from '@/lib/effective-spatial-members';
import { influxStores, type InfluxTarget } from './targets';

/** Sensors directly contained in the selected IfcSpace (IfcRelContainedInSpatialStructure),
 * read through the viewer's effective spatial-member helper so edits and deletions apply.
 * Empty unless the selection is a space target. */
export function sensorsInSpace(
  state: ReturnType<typeof useViewerStore.getState>,
  selected: { modelId: string; expressId: number } | null,
  targets: readonly InfluxTarget[],
): InfluxTarget[] {
  if (!selected) return [];
  const space = targets.find(target => target.modelId === selected.modelId && target.expressId === selected.expressId);
  if (space?.type !== 'IFCSPACE') return [];
  const store = influxStores(state).find(entry => entry.modelId === space.modelId)?.store;
  if (!store) return [];
  const members = new Set(effectiveSpatialMembers(store, state.mutationViews.get(space.modelId), space.expressId));
  return targets.filter(target => target.modelId === space.modelId && target.type === 'IFCSENSOR' && members.has(target.expressId));
}
