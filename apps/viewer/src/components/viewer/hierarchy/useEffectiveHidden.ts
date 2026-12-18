/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useMemo } from 'react';
import type { IfcDataStore } from '@ifc-lite/parser';
import { effectiveGridHides, gridReferenceIds, gridShowPlan, type GridModel } from '@/lib/grids/grid-axis-owners';
import { useViewerStore, type FederatedModel } from '@/store';
import { resolveTreeGlobalId } from './productTree';
import { overlayViewFor } from './treeOverlay';

interface EffectiveHidden {
  /** The store's hidden set with each grid and its axes agreeing (#14108). */
  hiddenIds: ReadonlySet<number>;
  /** Every grid and grid axis. Isolation leaves these drawn. */
  gridIds: ReadonlySet<number>;
  /** Bring `ids` back: a grid with its axes, an axis of a hidden grid alone. */
  showIds: (ids: readonly number[]) => void;
}

/** What every hierarchy row and the Properties header read and do about hidden
 *  elements, so they agree on a grid whichever of its ids was hidden. */
export function useEffectiveHidden(
  models: Map<string, FederatedModel>,
  ifcDataStore: IfcDataStore | null,
): EffectiveHidden {
  const hiddenEntities = useViewerStore((s) => s.hiddenEntities);
  const mutationViews = useViewerStore((s) => s.mutationViews);
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const gridModels = useMemo(() => {
    const stores = models.size > 0
      ? Array.from(models, ([modelId, model]) => [modelId, model.ifcDataStore] as const)
      : [['legacy', ifcDataStore] as const];
    return stores.map(([modelId, store]): GridModel => ({
      store,
      view: overlayViewFor((id) => mutationViews.get(id), modelId),
      toGlobal: (expressId) => resolveTreeGlobalId(modelId, expressId, models),
    }));
  }, [models, ifcDataStore, mutationViews]);
  // mutationVersion: the views mutate in place, and an edit can change a grid's axes.
  const hiddenIds = useMemo(() => {
    void mutationVersion;
    return effectiveGridHides(hiddenEntities, gridModels);
  }, [hiddenEntities, gridModels, mutationVersion]);
  const gridIds = useMemo(() => {
    void mutationVersion;
    return gridReferenceIds(gridModels);
  }, [gridModels, mutationVersion]);
  const showIds = useCallback((ids: readonly number[]) => {
    const state = useViewerStore.getState();
    const { show, hide } = gridShowPlan(ids, state.hiddenEntities, gridModels);
    if (hide.length > 0) state.hideEntities(hide); // before the Show, so no sibling axis is drawn in between
    state.showEntities(show);
  }, [gridModels]);
  return { hiddenIds, gridIds, showIds };
}
