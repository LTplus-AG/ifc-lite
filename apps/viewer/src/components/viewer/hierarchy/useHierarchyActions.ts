/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Row click, visibility toggle, row action (solo / isolate / filter), and
 * source-model sync handlers extracted from `HierarchyPanel.tsx`.
 */

import { resolve as translate } from '@/i18n/registry';
import { useCallback, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Rule, activeGroupRules, type FilterRule } from '@ifc-lite/rules';
import { toast } from '@/components/ui/toast';
import { useEntityListMultiSelect, type MultiSelectItem } from '@/hooks/useEntityListMultiSelect';
import { syncSourceModel } from '@/lib/sources/syncSourceModel';
import { ensureBuiltInSourceProviders, useSourceHost } from '@/services/sources/source-host-context';
import { resolveEntityRef, useViewerStore, type FederatedModel, type HierarchyMode } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import type { EntityRef } from '@/store/types';
import { applyLevelDisplayMode } from '@/store/levelDisplay';
import { hierarchyRowActions, isStoreyNode, type HierarchyRowAction } from './HierarchyRowActions';
import { showOnlyChoices, showOnlyOnStorey } from './storeyShowOnly';
import {
  hierarchyNodeVisibility,
  hierarchyToggleTargets,
  recordHierarchyOwnState,
  revealMembershipSpatialTypes,
} from './nodeVisibility';
import type { TreeNode, UnifiedStorey } from './types';
import type { NodeActivationModifiers } from './useTreeKeyboard';

export type SelectionSection = 'filtered' | 'storeys' | 'models';

interface UseHierarchyActionsParams {
  models: Map<string, FederatedModel>;
  planModels: Map<string, FederatedModel> | undefined;
  unifiedStoreys: readonly UnifiedStorey[];
  groupingMode: HierarchyMode;
  sectionNodes: Record<SelectionSection, readonly TreeNode[]>;
  getRowSelection: (node: TreeNode) => MultiSelectItem[];
  getNodeElements: (node: TreeNode) => number[];
  /** From `useEffectiveHidden`: the hidden set the rows are drawn from, and its Show. */
  hiddenIds: ReadonlySet<number>;
  showIds: (ids: readonly number[]) => void;
  toggleExpand: (nodeId: string) => void;
  markFromTreeClick: () => void;
  addModel: Parameters<typeof syncSourceModel>[0]['addModel'];
  removeModel: Parameters<typeof syncSourceModel>[0]['removeModel'];
}

const SELECTED_FLOORS: readonly HierarchyRowAction[] = ['soloSelected', 'solo', 'filter'];
const ADD_FLOOR: readonly HierarchyRowAction[] = ['addToSolo', 'solo', 'filter'];
const REMOVE_FLOOR: readonly HierarchyRowAction[] = ['removeFromSolo', 'solo', 'filter'];

/** The storeys a row stands for: one per model it unifies. */
function storeyRefsOf(node: TreeNode): EntityRef[] {
  return node.expressIds.map((expressId, index) => ({ modelId: node.modelIds[index] ?? 'legacy', expressId }));
}

/** With one floor in Solo, choosing another floor shows that one. A set of floors put together by hand stays. */
function followSolo(node: TreeNode, unifiedStoreys: readonly UnifiedStorey[]): void {
  const { levelDisplayMode, selectedStoreys, models } = useViewerStore.getState();
  if (levelDisplayMode !== 'solo' || !isStoreyNode(node) || node.globalIds.some((id) => selectedStoreys.has(id))) return;
  // One floor of several models is one row, and several ids.
  if (selectedStoreys.size > 1 && !unifiedStoreys.some(({ storeys }) => {
    const floor = new Set(storeys.map(({ modelId, storeyId }) => toGlobalIdFromModels(models, modelId, storeyId)));
    // Some of its models only is a choice made by hand too.
    return floor.size === selectedStoreys.size && [...selectedStoreys].every((id) => floor.has(id));
  })) return;
  applyLevelDisplayMode('solo', storeyRefsOf(node));
}

export function useHierarchyActions({
  models,
  planModels,
  unifiedStoreys,
  groupingMode,
  sectionNodes,
  getRowSelection,
  getNodeElements,
  hiddenIds,
  showIds,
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
  const hideEntities = useViewerStore((s) => s.hideEntities);
  const clearSelection = useViewerStore((s) => s.clearSelection);

  const [syncingSourceModelIds, setSyncingSourceModelIds] = useState<Set<string>>(new Set());
  const { selectGroupFromSource, setAnchor: setMultiSelectAnchor } = useEntityListMultiSelect();
  const anchorSection = useRef('');

  // Toggle visibility for a node
  const handleVisibilityToggle = useCallback((node: TreeNode) => {
    const elements = getNodeElements(node);
    const { visibilityAction } = hierarchyNodeVisibility(node, elements, hiddenIds, planModels);
    if (!visibilityAction) return;
    const targets = planModels ? hierarchyToggleTargets(node, elements, visibilityAction, planModels) : [...elements];

    if (visibilityAction === 'hide') {
      hideEntities(targets);
      // Read at click time: a layer row's hide reaches sub-layers whose rows may not have re-rendered.
      const selection = useViewerStore.getState();
      if ((selection.selectedEntityId !== null && targets.includes(selection.selectedEntityId))
        || targets.some((id) => selection.selectedEntityIds.has(id))) {
        clearSelection();
      }
    } else {
      showIds(targets);
    }
    if (planModels) recordHierarchyOwnState(node, visibilityAction, planModels);
  }, [getNodeElements, hiddenIds, showIds, hideEntities, clearSelection, planModels]);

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
      toast.success(translate('notices.sources.synced', { file: latestFile.name, provider: providerTitle }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : translate('notices.sources.syncFailed'));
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
  // Except while Solo shows one floor: then another floor means "this one instead".
  const handleNodeClick = useCallback((
    node: TreeNode,
    event: NodeActivationModifiers,
    section: SelectionSection,
    index: number,
  ) => {
    const nodes = sectionNodes[section];
    const targetNode = nodes[index];
    const rows = targetNode ? getRowSelection(targetNode) : undefined;
    if (!rows?.length) return;
    try {
      const sectionKey = section === 'filtered' ? `filtered:${groupingMode}` : section;
      if (anchorSection.current !== sectionKey) {
        setMultiSelectAnchor(-1);
        anchorSection.current = sectionKey;
      }
      selectGroupFromSource(
        nodes.length,
        (rowIndex) => {
          const itemNode = nodes[rowIndex];
          return itemNode ? getRowSelection(itemNode) : undefined;
        },
        index,
        event,
      );
      const refs = rows.map(({ modelId, expressId }) => ({ modelId, expressId }));
      setHierarchyBasketSelection(refs);
      if (node.type === 'unified-storey' && refs.length > 1 &&
          !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        // Preserve the combined properties view for a multi-model storey.
        setSelectedEntities(refs);
      }
      const firstModelId = rows[0].modelId;
      let singleOwner = true;
      for (let i = 1; i < rows.length; i++) {
        if (rows[i].modelId !== firstModelId) {
          singleOwner = false;
          break;
        }
      }
      if (singleOwner && firstModelId !== 'legacy') {
        setActiveModel(firstModelId);
      }
      if (!event.ctrlKey && !event.metaKey && !event.shiftKey) followSolo(node, unifiedStoreys);
    } finally {
      markFromTreeClick();
    }
  }, [sectionNodes, getRowSelection, groupingMode, selectGroupFromSource, setMultiSelectAnchor, setHierarchyBasketSelection, setSelectedEntities, setActiveModel, markFromTreeClick, unifiedStoreys]);

  // Use the full inventory so collapsing or filtering a branch doesn't lose
  // a chosen floor. Names, displayed elevations and local ids can all repeat.
  const selectedIds = useViewerStore((s) => s.selectedEntityIds);
  const soloIds = useViewerStore((s) => s.selectedStoreys);
  const selectedFloors = useMemo(() => {
    const refs = new Map<number, EntityRef>();
    if (selectedIds.size > 1) {
      for (const level of unifiedStoreys) {
        for (const { modelId, storeyId } of level.storeys) {
          const id = toGlobalIdFromModels(models, modelId, storeyId);
          if (selectedIds.has(id)) refs.set(id, { modelId, expressId: storeyId });
        }
      }
    }
    return refs;
  }, [models, selectedIds, unifiedStoreys]);

  const handleShowOnlyChoices = useCallback((node: TreeNode) => showOnlyChoices(getNodeElements(node)), [getNodeElements]);
  const handleShowOnly = useCallback((node: TreeNode, family: string | null, label: string) => {
    showOnlyOnStorey(storeyRefsOf(node), getNodeElements(node), family, label);
  }, [getNodeElements]);

  const handleRowAction = useCallback((node: TreeNode, action: HierarchyRowAction) => {
    const isStorey = isStoreyNode(node);
    const storeyRefs = isStorey ? storeyRefsOf(node) : [];
    if (action === 'soloSelected') {
      if (selectedFloors.size > 1) applyLevelDisplayMode('solo', [...selectedFloors.values()]);
      return;
    }
    if (action === 'addToSolo' || action === 'removeFromSolo') {
      const ids = new Set(useViewerStore.getState().selectedStoreys);
      if (action === 'addToSolo') ids.add(node.globalIds[0]);
      else ids.delete(node.globalIds[0]);
      if (ids.size) applyLevelDisplayMode('solo', [...ids].map(resolveEntityRef));
      else applyLevelDisplayMode('stacked');
      return;
    }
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
  }, [getNodeElements, isolateEntities, setClassFilter, upsertSearchRule, selectedFloors]);

  const rowActions = useCallback((node: TreeNode): readonly HierarchyRowAction[] => {
    if (models.size > 1 && node.type === 'IfcBuildingStorey' && node.globalIds.length) {
      const id = node.globalIds[0];
      if (soloIds.has(id)) return REMOVE_FLOOR;
      if (selectedFloors.size > 1 && selectedFloors.has(id)) return SELECTED_FLOORS;
      if (soloIds.size) return ADD_FLOOR;
    }
    return hierarchyRowActions(node, getNodeElements(node).length > 0);
  }, [getNodeElements, models.size, selectedFloors, soloIds]);

  return {
    syncingSourceModelIds,
    handleVisibilityToggle,
    handleModelVisibilityToggle,
    handleSyncSourceModel,
    handleModelHeaderClick,
    handleNodeClick,
    handleRowAction,
    handleShowOnlyChoices,
    handleShowOnly,
    rowActions,
  };
}
