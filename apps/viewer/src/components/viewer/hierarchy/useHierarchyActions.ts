/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Row click, visibility toggle, row action (solo / isolate / filter), and
 * source-model sync handlers extracted from `HierarchyPanel.tsx`.
 */

import { useCallback, useRef, useState, type MouseEvent } from 'react';
import { Rule, activeGroupRules, type FilterRule } from '@ifc-lite/rules';
import { toast } from '@/components/ui/toast';
import { useEntityListMultiSelect, type MultiSelectItem } from '@/hooks/useEntityListMultiSelect';
import { syncSourceModel } from '@/lib/sources/syncSourceModel';
import { ensureBuiltInSourceProviders, useSourceHost } from '@/services/sources/source-host-context';
import { resolveEntityRef, useViewerStore, type FederatedModel, type HierarchyMode } from '@/store';
import { applyLevelDisplayMode } from '@/store/levelDisplay';
import { hierarchyRowActions, type HierarchyRowAction } from './HierarchyRowActions';
import {
  hierarchyNodeVisibility,
  hierarchyToggleTargets,
  recordHierarchyOwnState,
  revealMembershipSpatialTypes,
} from './nodeVisibility';
import { withGridCounterparts } from '@/lib/grids/grid-axis-owners';
import { resolveTreeGlobalId } from './productTree';
import { overlayViewFor } from './treeOverlay';
import type { TreeNode } from './types';
import type { NodeActivationModifiers } from './useTreeKeyboard';

export type SelectionSection = 'filtered' | 'storeys' | 'models';

interface UseHierarchyActionsParams {
  models: Map<string, FederatedModel>;
  planModels: Map<string, FederatedModel> | undefined;
  groupingMode: HierarchyMode;
  selectionRows: Record<SelectionSection, MultiSelectItem[][]>;
  getNodeElements: (node: TreeNode) => number[];
  toggleExpand: (nodeId: string) => void;
  markFromTreeClick: () => void;
  addModel: Parameters<typeof syncSourceModel>[0]['addModel'];
  removeModel: Parameters<typeof syncSourceModel>[0]['removeModel'];
}

export function useHierarchyActions({
  models,
  planModels,
  groupingMode,
  selectionRows,
  getNodeElements,
  toggleExpand,
  markFromTreeClick,
  addModel,
  removeModel,
}: UseHierarchyActionsParams) {
  const sourceHost = useSourceHost();
  const setActiveModel = useViewerStore((s) => s.setActiveModel);
  const setModelVisibility = useViewerStore((s) => s.setModelVisibility);
  const setSelectedEntities = useViewerStore((s) => s.setSelectedEntities);
  const setSelectedModelId = useViewerStore((s) => s.setSelectedModelId);
  const isolateEntities = useViewerStore((s) => s.isolateEntities);
  const setClassFilter = useViewerStore((s) => s.setClassFilter);
  const addFilterRule = useViewerStore((s) => s.addFilterRule);
  const updateFilterRule = useViewerStore((s) => s.updateFilterRule);
  const removeFilterRule = useViewerStore((s) => s.removeFilterRule);
  const setSearchFilterAutoRunPending = useViewerStore((s) => s.setSearchFilterAutoRunPending);
  const setHierarchyBasketSelection = useViewerStore((s) => s.setHierarchyBasketSelection);
  const sourceTags = useViewerStore((s) => s.sourceTags);
  const hiddenEntities = useViewerStore((s) => s.hiddenEntities);
  const hideEntities = useViewerStore((s) => s.hideEntities);
  const showEntities = useViewerStore((s) => s.showEntities);
  const clearSelection = useViewerStore((s) => s.clearSelection);

  const [syncingSourceModelIds, setSyncingSourceModelIds] = useState<Set<string>>(new Set());
  const { selectGroups, setAnchor: setMultiSelectAnchor } = useEntityListMultiSelect();
  const anchorSection = useRef('');

  // Toggle visibility for a node
  const handleVisibilityToggle = useCallback((node: TreeNode) => {
    const elements = getNodeElements(node);
    const { visibilityAction } = hierarchyNodeVisibility(node, elements, hiddenEntities, planModels);
    const targets = planModels ? hierarchyToggleTargets(node, elements, visibilityAction, planModels) : [...elements];
    if (targets.length === 0) return;

    if (visibilityAction === 'hide') {
      hideEntities(targets);
      // Read at click time: a layer row's hide reaches sub-layers whose rows may not have re-rendered.
      const selection = useViewerStore.getState();
      if ((selection.selectedEntityId !== null && targets.includes(selection.selectedEntityId))
        || targets.some((id) => selection.selectedEntityIds.has(id))) {
        clearSelection();
      }
    } else {
      const { ifcDataStore, mutationViews } = useViewerStore.getState();
      const stores = models.size > 0
        ? Array.from(models, ([modelId, model]) => [modelId, model.ifcDataStore] as const)
        : [['legacy', ifcDataStore] as const];
      showEntities(withGridCounterparts(targets, stores.map(([modelId, store]) => ({
        store,
        view: overlayViewFor((id) => mutationViews.get(id), modelId),
        toGlobal: (expressId: number) => resolveTreeGlobalId(modelId, expressId, models),
      }))));
    }
    if (planModels) recordHierarchyOwnState(node, visibilityAction, planModels);
  }, [getNodeElements, hiddenEntities, hideEntities, showEntities, clearSelection, models, planModels]);

  // Handle model visibility toggle
  const handleModelVisibilityToggle = useCallback((modelId: string, e: MouseEvent) => {
    e.stopPropagation();
    const model = models.get(modelId);
    if (model) {
      setModelVisibility(modelId, !model.visible);
    }
  }, [models, setModelVisibility]);

  const handleSyncSourceModel = useCallback(async (modelId: string, e: MouseEvent) => {
    e.stopPropagation();

    const model = models.get(modelId);
    const tag = sourceTags.get(modelId);
    if (!model || !tag) return;

    setSyncingSourceModelIds((previous) => new Set(previous).add(modelId));
    try {
      await ensureBuiltInSourceProviders(sourceHost);
      const { latestFile } = await syncSourceModel({
        modelId,
        tag,
        sourceHost,
        addModel,
        removeModel,
      });
      const providerTitle = sourceHost.get(tag.provider)?.manifest.title ?? tag.provider;
      toast.success(`Synced ${latestFile.name} from ${providerTitle}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to sync source model');
    } finally {
      setSyncingSourceModelIds((previous) => {
        const next = new Set(previous);
        next.delete(modelId);
        return next;
      });
    }
  }, [addModel, models, removeModel, sourceHost, sourceTags]);

  // Handle model header click (select model + toggle expand)
  const handleModelHeaderClick = useCallback((modelId: string, nodeId: string, hasChildren: boolean) => {
    setSelectedModelId(modelId);
    if (hasChildren) toggleExpand(nodeId);
  }, [setSelectedModelId, toggleExpand]);

  // The explicit Filter by this action upserts one rule per dimension (#1107).
  const upsertSearchRule = useCallback(
    (matches: (r: FilterRule) => boolean, rule: FilterRule | null) => {
      const hs = useViewerStore.getState(); // targets the ACTIVE group only (#4904)
      const idx = activeGroupRules(hs.searchFilter.groups, hs.searchFilterActiveGroup).findIndex(matches);
      if (rule === null) {
        if (idx < 0) return; // nothing to clear — don't arm an empty run
        removeFilterRule(idx);
      } else if (idx >= 0) {
        updateFilterRule(idx, rule);
      } else {
        addFilterRule(rule);
      }
      // The Filter panel may mount later, so keep this explicit action pending.
      setSearchFilterAutoRunPending(true);
    },
    [addFilterRule, updateFilterRule, removeFilterRule, setSearchFilterAutoRunPending],
  );

  // #5885: activation only selects. Every visibility or filter transition has
  // its own row action, so Enter, click and modifier selection agree.
  const handleNodeClick = useCallback((
    node: TreeNode,
    event: NodeActivationModifiers,
    section: SelectionSection,
    index: number,
  ) => {
    const rows = selectionRows[section][index];
    if (!rows?.length) return;
    try {
      const sectionKey = section === 'filtered' ? `filtered:${groupingMode}` : section;
      if (anchorSection.current !== sectionKey) {
        setMultiSelectAnchor(-1);
        anchorSection.current = sectionKey;
      }
      selectGroups(selectionRows[section], index, event);
      const refs = rows.map(({ modelId, expressId }) => ({ modelId, expressId }));
      setHierarchyBasketSelection(refs);
      if (node.type === 'unified-storey' && refs.length > 1 &&
          !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        // Preserve the combined properties view for a multi-model storey.
        setSelectedEntities(refs);
      }
      const owners = new Set(rows.map((row) => row.modelId));
      if (owners.size === 1) {
        const modelId = rows[0].modelId;
        if (modelId !== 'legacy') setActiveModel(modelId);
      }
    } finally {
      markFromTreeClick();
    }
  }, [selectionRows, groupingMode, selectGroups, setMultiSelectAnchor, setHierarchyBasketSelection, setSelectedEntities, setActiveModel, markFromTreeClick]);

  const handleRowAction = useCallback((node: TreeNode, action: HierarchyRowAction) => {
    const isStorey = node.type === 'unified-storey' || node.type === 'IfcBuildingStorey';
    const storeyRefs = isStorey
      ? node.expressIds.map((expressId, index) => ({ modelId: node.modelIds[index] ?? 'legacy', expressId }))
      : [];
    if (action === 'solo') {
      if (storeyRefs.length > 0) applyLevelDisplayMode('solo', storeyRefs);
      return;
    }
    if (action === 'isolate') {
      const elements = getNodeElements(node);
      if (elements.length === 0) return;
      revealMembershipSpatialTypes(node, elements, useViewerStore.getState(), resolveEntityRef);
      isolateEntities(elements);
      return;
    }

    if (action !== 'filter') return;
    if (node.type === 'type-group') {
      const className = node.ifcType ?? node.name;
      setClassFilter(getNodeElements(node), className);
      upsertSearchRule((rule) => rule.kind === 'ifcType' && rule.op === 'in', Rule.ifcType([className], 'in'));
    } else if (node.type === 'ifc-type') {
      upsertSearchRule((rule) => rule.kind === 'type', Rule.typeName('eq', node.name));
    } else if (node.type === 'material-group') {
      upsertSearchRule((rule) => rule.kind === 'material', Rule.material('eq', node.name));
    } else if (node.type === 'group') {
      upsertSearchRule((rule) => rule.kind === 'group', Rule.group('eq', node.name, node.ifcType));
    } else if (isStorey) {
      upsertSearchRule((rule) => rule.kind === 'storey', Rule.storey([node.name], 'in', storeyRefs));
    }
  }, [getNodeElements, isolateEntities, setClassFilter, upsertSearchRule]);

  const rowActions = useCallback((node: TreeNode): readonly HierarchyRowAction[] => {
    return hierarchyRowActions(node, getNodeElements(node).length > 0);
  }, [getNodeElements]);

  return {
    syncingSourceModelIds,
    handleVisibilityToggle,
    handleModelVisibilityToggle,
    handleSyncSourceModel,
    handleModelHeaderClick,
    handleNodeClick,
    handleRowAction,
    rowActions,
  };
}
