/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Lists table's "Visible only" filter: keep the rows whose entity is
 * visible in 3D, re-filtering whenever any visibility input changes.
 *
 * While the list itself is isolating (a group row's Isolate action, #6368),
 * that isolation is ignored here, or isolating one group would collapse the
 * table to that group and hide the rows the user isolates from. An isolation
 * any OTHER feature installed still filters, because the list does not own it.
 */

import { useMemo } from 'react';
import type { ListRow } from '@ifc-lite/lists';
import { useViewerStore } from '@/store';
import { getVisibleBasketEntityRefsFromStore } from '@/store/basketVisibleSet';
import { ownsCurrentIsolation } from '@/lib/visibility/ownership';
import { instancedPassDrawn } from '@/lib/visibility/visible-bounds';
import { useInstancedMembershipRevision } from '@/hooks/useSceneTriangleCounts';

export function useVisibleListRows(rows: ListRow[], filterByVisibility: boolean): ListRow[] {
  const hiddenEntities = useViewerStore((s) => s.hiddenEntities);
  const isolatedEntities = useViewerStore((s) => s.isolatedEntities);
  const classFilter = useViewerStore((s) => s.classFilter);
  const lensHiddenIds = useViewerStore((s) => s.lensHiddenIds);
  const selectedStoreys = useViewerStore((s) => s.selectedStoreys);
  const typeVisibility = useViewerStore((s) => s.typeVisibility);
  const structuralViewMode = useViewerStore((s) => s.structuralViewMode);
  const instancedDrawn = useViewerStore(instancedPassDrawn);
  const instancedRevision = useInstancedMembershipRevision(filterByVisibility && instancedDrawn);
  const models = useViewerStore((s) => s.models);
  const activeBasketViewId = useViewerStore((s) => s.activeBasketViewId);
  const geometryResult = useViewerStore((s) => s.geometryResult);
  const listVisibilityOwned = useViewerStore((s) => s.listVisibilityOwned);
  // Retypes and deletes change the structural mask; a collab reconstruct
  // replaces the store and views without bumping the version.
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const ifcDataStore = useViewerStore((s) => s.ifcDataStore);
  const mutationViews = useViewerStore((s) => s.mutationViews);

  return useMemo(() => {
    if (!filterByVisibility) return rows;
    const ownIsolation = ownsCurrentIsolation({ isolatedEntities }, listVisibilityOwned);
    const visibleSet = new Set<string>();
    for (const ref of getVisibleBasketEntityRefsFromStore(ownIsolation)) {
      visibleSet.add(`${ref.modelId}:${ref.expressId}`);
    }
    return rows.filter((row) => {
      const modelId = row.modelId === 'default' ? 'legacy' : row.modelId;
      return visibleSet.has(`${modelId}:${row.entityId}`);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- getVisibleBasketEntityRefsFromStore reads the other store inputs through getState(), so they are listed as change keys
  }, [
    rows, filterByVisibility, hiddenEntities, isolatedEntities, classFilter, lensHiddenIds,
    selectedStoreys, typeVisibility, structuralViewMode, instancedDrawn, instancedRevision, models, activeBasketViewId, geometryResult, listVisibilityOwned,
    mutationVersion, ifcDataStore, mutationViews,
  ]);
}
