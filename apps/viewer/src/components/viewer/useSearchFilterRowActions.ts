/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Row-selection, export, and list-draft actions for `SearchModalFilter`.
 */

import { useCallback, useMemo } from 'react';
import type { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { downloadResult } from '@/lib/search/result-export';
import { scanFilterResultRows } from '@/lib/search/isolate-filter-result';
import { filterResultToSearchResults } from '@/lib/search/filter-result-to-search-results';
import { selectionKeyColumnIndex } from '@/lib/search/selection-key-column';
import type { ListDefinition } from '@/lib/lists';
import { memberKey } from './properties/memberKey';
import type { EvaluatedFilter } from './search-filter-evaluation';

type StoreState = ReturnType<typeof useViewerStore.getState>;

/**
 * Freeze a filter result + its property/quantity rule columns into a new
 * `ListDefinition` draft, or return `null` when no rows resolve.
 */
export function buildFilterListDraft(
  result: NonNullable<StoreState['searchFilterResult']>,
  groups: StoreState['searchFilter']['groups'],
  defaultModelId: string,
): ListDefinition | null {
  const byModel: Record<string, number[]> = {};
  for (const row of scanFilterResultRows(result, defaultModelId)) {
    (byModel[row.modelId] ??= []).push(row.expressId);
  }
  const total = Object.values(byModel).reduce((n, ids) => n + ids.length, 0);
  if (total === 0) return null;

  // Seed columns from the property / quantity rules the filter used (#1462).
  const columns: ListDefinition['columns'] = [
    { id: 'attr-name', source: 'attribute', propertyName: 'Name', label: 'Name' },
    { id: 'attr-class', source: 'attribute', propertyName: 'Class', label: 'Class' },
  ];
  const seenCol = new Set<string>();
  for (const rule of groups.flatMap((g) => g.rules)) {
    if (rule.kind === 'property' && rule.setName && rule.propertyName) {
      const key = `property:${memberKey(rule.setName, rule.propertyName)}`;
      if (seenCol.has(key)) continue;
      seenCol.add(key);
      columns.push({
        id: `col-${columns.length}`,
        source: 'property',
        psetName: rule.setName,
        propertyName: rule.propertyName,
        label: rule.propertyName,
      });
    } else if (rule.kind === 'quantity' && rule.setName && rule.quantityName) {
      const key = `quantity:${memberKey(rule.setName, rule.quantityName)}`;
      if (seenCol.has(key)) continue;
      seenCol.add(key);
      columns.push({
        id: `col-${columns.length}`,
        source: 'quantity',
        psetName: rule.setName,
        propertyName: rule.quantityName,
        label: rule.quantityName,
      });
    }
  }

  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    name: 'Filter result',
    createdAt: now,
    updatedAt: now,
    entityTypes: [],
    expressIdsByModel: byModel,
    groups: [],
    columns,
  };
}

export interface UseSearchFilterRowActionsParams {
  searchFilter: StoreState['searchFilter'];
  searchFilterResult: StoreState['searchFilterResult'];
  withCurrentResult: (act: (evaluated: EvaluatedFilter) => void) => void;
  filterRuleCount: number;
  models: StoreState['models'];
  activeModelId: StoreState['activeModelId'];
  setSelectedEntity: StoreState['setSelectedEntity'];
  setSelectedEntityId: StoreState['setSelectedEntityId'];
  setSelectedEntityIds: StoreState['setSelectedEntityIds'];
  enterVimCycle: StoreState['enterVimCycle'];
  cameraCallbacks: StoreState['cameraCallbacks'];
  setPendingListDraft: StoreState['setPendingListDraft'];
  setListPanelVisible: StoreState['setListPanelVisible'];
  setSearchModalOpen: StoreState['setSearchModalOpen'];
}

export function useSearchFilterRowActions({
  searchFilter,
  searchFilterResult,
  withCurrentResult,
  filterRuleCount,
  models,
  activeModelId,
  setSelectedEntity,
  setSelectedEntityId,
  setSelectedEntityIds,
  enterVimCycle,
  cameraCallbacks,
  setPendingListDraft,
  setListPanelVisible,
  setSearchModalOpen,
}: UseSearchFilterRowActionsParams) {
  const modelIdColumnIndex = useMemo(() => {
    const cols = searchFilterResult?.columns;
    if (!cols) return -1;
    return cols.indexOf('model_id');
  }, [searchFilterResult]);

  const selectionKeyIndex = useMemo(() => {
    const cols = searchFilterResult?.columns;
    if (!cols) return -1;
    return selectionKeyColumnIndex(cols);
  }, [searchFilterResult]);

  const cycleResults = useMemo(
    () => (searchFilterResult ? filterResultToSearchResults(searchFilterResult, activeModelId) : []),
    [searchFilterResult, activeModelId],
  );

  const handleRowClick = useCallback((row: unknown[]) => {
    if (selectionKeyIndex < 0) return;
    const rowModelId = modelIdColumnIndex >= 0 && typeof row[modelIdColumnIndex] === 'string'
      ? (row[modelIdColumnIndex] as string)
      : activeModelId;
    if (!rowModelId) return;
    const raw = row[selectionKeyIndex];
    const expressId = typeof raw === 'number'
      ? raw
      : typeof raw === 'string'
        ? Number(raw)
        : null;
    if (expressId === null || !Number.isInteger(expressId) || expressId <= 0) return;
    const globalId = toGlobalIdFromModels(models, rowModelId, expressId);
    // Clear any live multi-selection FIRST (`setSelectedEntityIds([])` also resets `selectedEntityId`).
    setSelectedEntityIds([]);
    setSelectedEntityId(globalId);
    setSelectedEntity({ modelId: rowModelId, expressId });
    if (cameraCallbacks.frameSelection) {
      window.setTimeout(() => cameraCallbacks.frameSelection?.(), 50);
    }
    const cycleIndex = cycleResults.findIndex(
      (r) => r.modelId === rowModelId && r.expressId === expressId,
    );
    if (cycleIndex >= 0) {
      enterVimCycle(`filter: ${filterRuleCount} rule${filterRuleCount === 1 ? '' : 's'}`, cycleResults, cycleIndex);
    }
    setSearchModalOpen(false);
  }, [
    activeModelId,
    cameraCallbacks,
    cycleResults,
    enterVimCycle,
    models,
    modelIdColumnIndex,
    filterRuleCount,
    selectionKeyIndex,
    setSearchModalOpen,
    setSelectedEntity,
    setSelectedEntityId,
    setSelectedEntityIds,
  ]);

  const handleExport = useCallback((format: 'csv' | 'json') => withCurrentResult(({ result }) => {
    if (result.rows.length === 0) return;
    downloadResult(result, format);
  }), [withCurrentResult]);

  const handleCreateList = useCallback(() => withCurrentResult(({ result }) => {
    if (result.rows.length === 0) return;
    const draft = buildFilterListDraft(result, searchFilter.groups, activeModelId ?? 'default');
    if (!draft) return;
    setPendingListDraft(draft);
    setListPanelVisible(true);
    setSearchModalOpen(false);
  }), [withCurrentResult, searchFilter.groups, activeModelId, setPendingListDraft, setListPanelVisible, setSearchModalOpen]);

  return { selectionKeyIndex, handleRowClick, handleExport, handleCreateList };
}
