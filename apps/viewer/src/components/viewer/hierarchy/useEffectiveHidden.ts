/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo } from 'react';
import type { IfcDataStore } from '@ifc-lite/parser';
import { effectiveGridHides, type GridModel } from '@/lib/grids/grid-axis-owners';
import { useViewerStore, type FederatedModel } from '@/store';
import { resolveTreeGlobalId } from './productTree';
import { overlayViewFor } from './treeOverlay';

/** The hidden set every hierarchy row reads, whichever tree it is in: the
 *  store's, with each grid and its axes agreeing (#14108). `gridModels` lets a
 *  row's Show plan over the same grids. */
export function useEffectiveHidden(
  models: Map<string, FederatedModel>,
  ifcDataStore: IfcDataStore | null,
): { hiddenIds: ReadonlySet<number>; gridModels: readonly GridModel[] } {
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
  const hiddenIds = useMemo(() => {
    void mutationVersion; // the views mutate in place, and an edit can change a grid's axes
    return effectiveGridHides(hiddenEntities, gridModels);
  }, [hiddenEntities, gridModels, mutationVersion]);
  return { hiddenIds, gridModels };
}
