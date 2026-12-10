/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useMemo, useState } from 'react';
import { useViewerStore, type EntityRef } from '@/store';
import { resolveEntityRef } from '@/store/resolveEntityRef';
import { selectedExtrusionCache, type ProductExtrusions } from '@/lib/analytic/extrusion-cache';
import type { AnalyticSourceModel } from '@/lib/analytic/analytic-product-cache';
import { loadSelectedSourceGroups, selectedSourceProducts, withoutMeasuredOverlayItems } from '@/lib/analytic/selected-source-products';

export interface SelectedExtrusion {
  ref: EntityRef;
  product: ProductExtrusions;
}

export interface SelectedExtrusionsState {
  items: SelectedExtrusion[];
  loading: boolean;
  error: string | null;
}

const EMPTY: SelectedExtrusionsState = { items: [], loading: false, error: null };
const LOADING: SelectedExtrusionsState = { items: [], loading: true, error: null };

/** Read authored extrusions for selected products, preserving model-local IDs. */
export function useSelectedExtrusions(enabled: boolean): SelectedExtrusionsState {
  const models = useViewerStore((state) => state.models);
  const legacyStore = useViewerStore((state) => state.ifcDataStore);
  const selectedIds = useViewerStore((state) => state.selectedEntityIds);
  const primaryId = useViewerStore((state) => state.selectedEntityId);
  const selectedRefs = useViewerStore((state) => state.selectedEntitiesSet);
  const primaryRef = useViewerStore((state) => state.selectedEntity);
  const hidden = useViewerStore((state) => state.hiddenEntities);
  const isolated = useViewerStore((state) => state.isolatedEntities);
  const classFilter = useViewerStore((state) => state.classFilter);
  const lensHidden = useViewerStore((state) => state.lensHiddenIds);


  useEffect(() => selectedExtrusionCache.retain(), []);
  useEffect(() => {
    const sources: AnalyticSourceModel[] = [...models.values()];
    if (models.size === 0 && legacyStore) sources.push({ id: 'legacy', ifcDataStore: legacyStore });
    selectedExtrusionCache.prune(sources);
  }, [models, legacyStore]);

  const request = useMemo(() => {
    if (!enabled) return null;
    const snapshot = useViewerStore.getState();
    const { grouped, overlayRefs, diagnostics } = selectedSourceProducts({
      ...snapshot,
      models,
      ifcDataStore: models.size === 0 ? legacyStore : snapshot.ifcDataStore,
      selectedEntityIds: selectedIds,
      selectedEntityId: primaryId,
      selectedEntitiesSet: selectedRefs,
      selectedEntity: primaryRef,
      hiddenEntities: hidden,
      isolatedEntities: isolated,
      classFilter,
      lensHiddenIds: lensHidden,
    }, 'extrusion inspection', resolveEntityRef);
    const overlayItems: SelectedExtrusion[] = overlayRefs.map(ref => ({ ref, product: {
      occurrences: [], lengthUnitScale: 1,
      diagnostics: [`product #${ref.expressId}: created in the overlay; no authored extrusion source is available`],
    } }));
    return { token: {}, grouped, overlayItems, diagnostics, models, legacyStore };
  }, [enabled, models, legacyStore, selectedIds, primaryId, selectedRefs, primaryRef,
    hidden, isolated, classFilter, lensHidden]);
  const [settled, setSettled] = useState<{ token: object; result: SelectedExtrusionsState }>();

  useEffect(() => {
    if (!request || request.grouped.size === 0) return;
    let active = true;
    const { token, grouped, overlayItems, diagnostics, models, legacyStore } = request;
    const publish = (result: SelectedExtrusionsState) => {
      if (active) setSettled({ token, result });
    };
    void loadSelectedSourceGroups(grouped, async (modelId, ids) => {
      const model = models.get(modelId) ?? (modelId === 'legacy' && legacyStore
        ? { id: 'legacy', ifcDataStore: legacyStore } : null);
      if (!model) return [];
      const products = await selectedExtrusionCache.get(model, ids);
      return ids.map((expressId): SelectedExtrusion => ({
        ref: { modelId, expressId }, product: products.get(expressId) ?? {
          occurrences: [], diagnostics: [], lengthUnitScale: 1,
        },
      }));
    }).then(({ items, errors }) => {
      publish({ items: [...items, ...overlayItems], loading: false,
        error: [...diagnostics, ...errors].join('; ') || null });
    }).catch((error: unknown) => {
      publish({ items: [], loading: false, error: String(error) });
    });
    return () => { active = false; };
  }, [request]);

  const result = !request ? EMPTY : request.grouped.size === 0
    ? { items: request.overlayItems, loading: false, error: request.diagnostics.join('; ') || null }
    : settled?.token === request.token ? settled.result : LOADING;
  const mutationVersion = useViewerStore((state) => state.mutationVersion);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the version is what a set gained or lost changes.
  return useMemo(() => withoutMeasuredOverlayItems(useViewerStore.getState(), result), [result, mutationVersion]);
}
