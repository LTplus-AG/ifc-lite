/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { LayerGroupingControl } from './hierarchy/LayerGroupingControl';

import { useState, useCallback, useRef, useMemo } from 'react';
import { useTranslation } from '@/i18n';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Search, Layers3 } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { useViewerStore, resolveEntityRef } from '@/store';
import { useVisibilityIsolation } from '@/hooks/useVisibilityIsolation';
import { useIfcLoader } from '@/hooks/useIfcLoader';
import { useIfcFederation } from '@/hooks/useIfcFederation';
import { EmptyState } from '@/components/ui/empty-state';

import { HIERARCHY_ROW_HEIGHT, type TreeNode } from './hierarchy/types';
import { useHierarchyTree } from './hierarchy/useHierarchyTree';
import { useRevealSelection } from './hierarchy/useRevealSelection';
import { useHierarchySplit } from './hierarchy/useHierarchySplit';
import { computeTypeIsolationLabel } from './hierarchy/typeIsolationLabel';
import { HierarchyRow, useStableRowHandlers } from './hierarchy/HierarchyRow';
import { CaptureModelPanel } from './hierarchy/CaptureModelPanel';
import { reloadGaussianCapture } from '@/hooks/ingest/gaussianReload';
import type { AriaTreeAttrs } from './hierarchy/ariaTreeAttrs';
import type { UseTreeKeyboardResult } from './hierarchy/useTreeKeyboard';
import { useHierarchyTreeKeyboard } from './hierarchy/useHierarchyTreeKeyboard';
import { HierarchyFooterStatus } from './hierarchy/HierarchyFooterStatus';
import { HierarchySearchEmptyState } from './hierarchy/HierarchySearchEmptyState';
import { useStrippedHierarchyNodes } from './hierarchy/useStrippedHierarchyNodes';
import { useConfirmRemoveModel } from './hierarchy/useConfirmRemoveModel';
import { HierarchyModeSelect } from './hierarchy/HierarchyModeSelect';
import { useModelRowSize } from './hierarchy/ModelRowTags';
import { StoreyDisplayControls, StoreyFloorplanButton } from './hierarchy/StoreyDisplayControls';
import { HierarchySortControl } from './hierarchy/HierarchySortControl';
import { createRowSelectionLookup } from './hierarchy/rowSelection';
import { createSpatialSubtreeResolver, hierarchyNodeAppearance } from './hierarchy/nodeVisibility';
import { useEffectiveHidden } from './hierarchy/useEffectiveHidden';
import { useHierarchyActions, type SelectionSection } from './hierarchy/useHierarchyActions';
import {
  HierarchyEmptyView,
  HierarchyGroupFilterChips,
  HierarchyMetadataLoadingView,
  HierarchySplitContent,
} from './hierarchy/HierarchyTreeLayouts';
import { createHierarchyModelsSelector, selectLegacyHierarchyGeometry } from './hierarchy/hierarchy-models-selector';
import { TOUR_ANCHORS, tourAnchor } from '@/lib/tours/anchors';
import { useStreamingThrottled } from '@/hooks/useStreamingThrottled';

export function HierarchyPanel() {
  const { t } = useTranslation();
  // Narrow subscriptions (#6232 perf): `useIfc()` re-rendered the panel and
  // every row on each geometry update, a re-meshed element included.
  const [selectHierarchyModels] = useState(createHierarchyModelsSelector);
  const models = useViewerStore(selectHierarchyModels);
  const ifcDataStore = useViewerStore((s) => s.ifcDataStore);
  // Legacy single-model geometry is held while streaming like the models above,
  // but never across a data-store swap (a different model) (#6411).
  const legacyGeometry = useViewerStore(selectLegacyHierarchyGeometry);
  const geometryResult = useStreamingThrottled(
    useMemo(() => ({ store: ifcDataStore, geometry: legacyGeometry }), [ifcDataStore, legacyGeometry]),
    (held, next) => held.store === next.store,
  ).geometry;
  const { addModel, removeModel } = useIfcFederation(useIfcLoader().loadFile);
  const selectedEntityId = useViewerStore((s) => s.selectedEntityId);
  const selectedEntityIds = useViewerStore((s) => s.selectedEntityIds);
  const selectedStoreys = useViewerStore((s) => s.selectedStoreys);
  const clearStoreySelection = useViewerStore((s) => s.clearStoreySelection);
  const isolatedEntities = useViewerStore((s) => s.isolatedEntities);
  // The set the viewport draws (storey Solo ∩ class filter ∩ isolation), so
  // row dimming agrees with the renderer for every isolation channel (#8802).
  const viewportIsolation = useVisibilityIsolation();
  const clearIsolation = useViewerStore((s) => s.clearIsolation);
  const classFilter = useViewerStore((s) => s.classFilter);
  const clearClassFilter = useViewerStore((s) => s.clearClassFilter);
  const clearAllFilters = useViewerStore((s) => s.clearAllFilters);
  const sourceTags = useViewerStore((s) => s.sourceTags);
  const { hiddenIds, gridIds, showIds } = useEffectiveHidden(models, ifcDataStore);

  // Derive label for type isolation (from the Type tab, or any other
  // isolation source — e.g. the Filter tab's "Isolate in 3D", #2532) by
  // resolving each isolated id's IFC type through the data-store index
  // (O(1) per id via entities.getTypeName) rather than scanning
  // geometryResult.meshes per id. Only label with a single type name when
  // EVERY isolated id shares it — a heterogeneous isolation must not claim
  // a class the user never isolated (#2532 review: the chip mislabelled a
  // mixed-class Filter result by sampling only the first id). Extracted to
  // `hierarchy/typeIsolationLabel.ts` (pure, unit-tested) — it also skips ids
  // that don't resolve to any federated model rather than querying the
  // fallback store with a raw, un-offset id (#2532 review: could hit an
  // unrelated entity in a multi-model scene and mislabel the chip).
  // Classes come through the session's mutation views (#6233); they mutate in
  // place, so mutationVersion re-runs the label.
  const mutationViews = useViewerStore((s) => s.mutationViews);
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const typeIsolationLabel = useMemo(
    () => computeTypeIsolationLabel(isolatedEntities, models, ifcDataStore, (modelId) => mutationViews.get(modelId)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isolatedEntities, models, ifcDataStore, mutationViews, mutationVersion],
  );

  const hasActiveFilters = selectedStoreys.size > 0 || isolatedEntities !== null || classFilter !== null;

  const containerRef = useRef<HTMLDivElement>(null);
  const { splitRatio, isDragging, handleResizeStart, handleResizeKeyDown } = useHierarchySplit(containerRef);

  // Check if we have multiple models loaded
  const isMultiModel = models.size > 1;

  // Use extracted hook for tree data management
  const {
    searchQuery,
    setSearchQuery,
    groupingMode,
    setGroupingMode,
    layerGrouping, setLayerGrouping,
    sortMode,
    setSortMode,
    groupFilter,
    setGroupFilter,
    groupingReady,
    groupingError,
    retryGrouping,
    filteredNodes: rawFilteredNodes,
    unifiedStoreys,
    storeysNodes: rawStoreysNodes,
    modelsNodes: rawModelsNodes,
    toggleExpand,
    getNodeElements,
    revealGlobalId,
  } = useHierarchyTree({ models, ifcDataStore, isMultiModel, geometryResult });

  const { filteredNodes, storeysNodes, modelsNodes } = useStrippedHierarchyNodes(rawFilteredNodes, rawStoreysNodes, rawModelsNodes);
  const normalizedSearch = searchQuery.trim().toLowerCase();
  const searchEmptyState = groupingReady && normalizedSearch && !filteredNodes.some((node) =>
    node.name.toLowerCase().includes(normalizedSearch) || node.secondaryName?.toLowerCase().includes(normalizedSearch))
    ? <HierarchySearchEmptyState query={searchQuery.trim()} onClear={() => setSearchQuery('')} />
    : null;

  // Lazy per-node selection lookup cached across renders so 60K trees resolve only visible/clicked rows.
  const sectionNodes = useMemo(
    () => ({ filtered: filteredNodes, storeys: storeysNodes, models: modelsNodes }),
    [filteredNodes, storeysNodes, modelsNodes],
  );
  const getRowSelection = useMemo(() => {
    void mutationVersion;
    return createRowSelectionLookup(models, resolveEntityRef);
  }, [models, mutationVersion]);

  // Refs for both scroll areas
  const storeysRef = useRef<HTMLDivElement>(null);
  const modelsRef = useRef<HTMLDivElement>(null);
  const parentRef = useRef<HTMLDivElement>(null); // Legacy single-model mode

  // Virtualizers for both sections
  const storeysVirtualizer = useVirtualizer({
    count: storeysNodes.length,
    getScrollElement: () => storeysRef.current,
    estimateSize: () => HIERARCHY_ROW_HEIGHT,
    overscan: 10,
  });

  const modelsVirtualizer = useVirtualizer({
    count: modelsNodes.length,
    getScrollElement: () => modelsRef.current,
    estimateSize: useModelRowSize(modelsNodes, () => modelsVirtualizer.measure()), // #4215: a tagged model row carries a chips line
    overscan: 10,
  });

  // Legacy virtualizer for single-model mode
  const virtualizer = useVirtualizer({
    count: filteredNodes.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => HIERARCHY_ROW_HEIGHT,
    overscan: 10,
  });

  // Reveal an outside selection by expanding its ancestors and scrolling to it (#5881).
  const { markFromTreeClick } = useRevealSelection({
    selectedEntityId, groupingMode, revealGlobalId, storeysNodes, modelsNodes, filteredNodes,
    isMultiModel: isMultiModel && groupingMode === 'spatial', storeysVirtualizer, modelsVirtualizer, virtualizer, container: parentRef, setSearchQuery, searchQuery, groupingReady,
  });

  // A source's container plan (a Rhino layer, #10214) is the layer tree's: only
  // the spatial grouping's rows follow it, and only they record own states.
  const planModels = groupingMode === 'spatial' ? models : undefined;
  const { handleRemoveModel, removeModelDialog } = useConfirmRemoveModel(removeModel);
  const {
    syncingSourceModelIds,
    handleVisibilityToggle,
    handleModelVisibilityToggle,
    handleSyncSourceModel,
    handleModelHeaderClick,
    handleNodeClick,
    handleRowAction, handleShowOnlyChoices, handleShowOnly,
    rowActions,
  } = useHierarchyActions({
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
  });

  // ARIA tree semantics + roving-tabIndex keyboard nav (#5883), see `useHierarchyTreeKeyboard.ts`.
  const {
    storeysAriaAttrs, modelsAriaAttrs, filteredAriaAttrs,
    storeysTreeKeyboard, modelsTreeKeyboard, legacyTreeKeyboard, singleTreeSectionTitle,
  } = useHierarchyTreeKeyboard({
    storeysRef, modelsRef, parentRef,
    storeysNodes, modelsNodes, filteredNodes, storeysVirtualizer, modelsVirtualizer, virtualizer,
    toggleExpand, groupingMode, handleNodeClick, handleModelHeaderClick,
  });

  // Rows call these through one stable object, so a panel render re-renders only rows whose state changed (#10535).
  const rowHandlers = useStableRowHandlers({ click: handleNodeClick, onToggleExpand: toggleExpand, onVisibilityToggle: handleVisibilityToggle, onAction: handleRowAction, showOnlyChoices: handleShowOnlyChoices, onShowOnly: handleShowOnly,
    onModelVisibilityToggle: handleModelVisibilityToggle, onRemoveModel: handleRemoveModel, onSyncSourceModel: handleSyncSourceModel, onModelHeaderClick: handleModelHeaderClick });

  const spatialSubtreeOf = useMemo(() => {
    void mutationVersion;
    return createSpatialSubtreeResolver(models, ifcDataStore, (modelId) => mutationViews.get(modelId));
  }, [models, ifcDataStore, mutationViews, mutationVersion]);
  // Compute selection and visibility state for a node
  const computeNodeState = useCallback((node: TreeNode, rows: ReadonlyArray<{ globalId: number }>) => {
    const isSelected = rows.length > 0 && rows.every(({ globalId }) =>
      selectedEntityId === globalId || selectedEntityIds.has(globalId));

    const appearance = hierarchyNodeAppearance(node, getNodeElements(node), hiddenIds, viewportIsolation, spatialSubtreeOf, gridIds, planModels);

    // Model visibility for model-header nodes
    let modelVisible: boolean | undefined;
    if (node.type === 'model-header' && node.id.startsWith('model-')) {
      const model = models.get(node.modelIds[0]);
      modelVisible = model?.visible;
    }

    return { isSelected, ...appearance, modelVisible };
  }, [selectedEntityId, selectedEntityIds, hiddenIds, gridIds, viewportIsolation, getNodeElements, models, planModels, spatialSubtreeOf]);

  // Every branch carries the tour anchor: the welcome tour's "Browse the
  // structure" step must find the panel while a model is absent or loading.
  if (!ifcDataStore && models.size === 0) {
    return <HierarchyEmptyView />;
  }

  const singleModel = models.size === 1 ? Array.from(models.values())[0] : null;
  if (singleModel?.gaussianSplat) { // #8566: a capture has no tree; its row carries the model controls
    return <>{removeModelDialog}<CaptureModelPanel model={singleModel} title={t('hierarchy.panel.title')} rootProps={tourAnchor(TOUR_ANCHORS.hierarchyPanel)}
      onRemove={handleRemoveModel} onReload={(id) => reloadGaussianCapture(id, { addModel, removeModel })} /></>;
  }
  if (!ifcDataStore && singleModel && !singleModel.ifcDataStore) {
    return <HierarchyMetadataLoadingView model={singleModel} />;
  }

  // Each virtualized section has its own selection rows and ARIA keyboard state.
  const searchActive = Boolean(searchQuery.trim());
  const renderNode = (node: TreeNode, virtualRow: { index: number; size: number; start: number }, section: SelectionSection, keyboard: UseTreeKeyboardResult, ariaAttrs: AriaTreeAttrs[]) => {
    const { isSelected, nodeHidden, visibilityAction, modelVisible, outsideIsolation } = computeNodeState(node, getRowSelection(node));
    const modelId = node.type === 'model-header' && node.id.startsWith('model-')
      ? node.modelIds[0]
      : undefined;
    const attrs = ariaAttrs[virtualRow.index] ?? { level: node.depth + 1, posInSet: 1, setSize: 1 };

    return (
      <HierarchyRow
        key={node.id}
        node={node}
        section={section} index={virtualRow.index} start={virtualRow.start} size={virtualRow.size} handlers={rowHandlers}
        isSelected={isSelected}
        nodeHidden={nodeHidden}
        outsideIsolation={outsideIsolation}
        visibilityAction={visibilityAction}
        isMultiModel={isMultiModel}
        modelsCount={models.size}
        searchActive={searchActive}
        modelVisible={modelVisible}
        actions={rowActions(node)}
        sourceBacked={modelId ? sourceTags.has(modelId) : false}
        sourceSyncing={modelId ? syncingSourceModelIds.has(modelId) : false}
        ariaLevel={attrs.level} ariaSetSize={attrs.setSize} ariaPosInSet={attrs.posInSet}
        tabIndex={keyboard.getTabIndex(node.id)} registerRow={keyboard.registerRow} focusRow={keyboard.onRowFocus}
      />
    );
  };

  const isSplitSpatial = isMultiModel && groupingMode === 'spatial';

  return (
    <div ref={containerRef} {...tourAnchor(TOUR_ANCHORS.hierarchyPanel)} className="h-full flex flex-col bg-background">
      {removeModelDialog}
      {/* Always-labeled mode switcher + count + section actions */}
      <HierarchyModeSelect
        value={groupingMode}
        onChange={setGroupingMode}
        count={isSplitSpatial ? undefined : filteredNodes.length}
        actions={isSplitSpatial
          ? undefined
          : groupingMode === 'presentation-layers'
          ? <LayerGroupingControl value={layerGrouping} onChange={setLayerGrouping} />
          : groupingMode === 'spatial'
          ? <><HierarchySortControl value={sortMode} onChange={setSortMode} /><StoreyFloorplanButton /></>
          : undefined}
      />

      {/* Compact tree filter */}
      <div className="border-b border-border px-2 py-1.5">
        <Input
          placeholder={t('hierarchy.panel.filterTreePlaceholder')}
          aria-label={t('hierarchy.panel.searchInputLabel')}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          leftIcon={<Search className="h-3.5 w-3.5" />}
          className="h-7 text-xs"
        />
        {groupingMode === 'groups' && <HierarchyGroupFilterChips groupFilter={groupFilter} onChange={setGroupFilter} />}
      </div>

      {isSplitSpatial ? (
        searchEmptyState ?? (
          <HierarchySplitContent
            splitRatio={splitRatio}
            isDragging={isDragging}
            onResizeStart={handleResizeStart}
            onResizeKeyDown={handleResizeKeyDown}
            sortMode={sortMode}
            onSortModeChange={setSortMode}
            storeysRef={storeysRef}
            modelsRef={modelsRef}
            storeysNodes={storeysNodes}
            modelsNodes={modelsNodes}
            modelsCount={models.size}
            storeysVirtualizer={storeysVirtualizer}
            modelsVirtualizer={modelsVirtualizer}
            storeysTreeKeyboard={storeysTreeKeyboard}
            modelsTreeKeyboard={modelsTreeKeyboard}
            storeysAriaAttrs={storeysAriaAttrs}
            modelsAriaAttrs={modelsAriaAttrs}
            renderNode={renderNode}
          />
        )
      ) : (
        <>
          {/* Level display (Stacked / Solo / Exploded) — only in spatial view with >= 2 storeys. */}
          {groupingMode === 'spatial' && <StoreyDisplayControls />}

          {/* Tree */}
          {groupingError ? <EmptyState className="flex-1" icon={<Layers3 className="size-8" />}
            title={t(groupingMode === 'presentation-layers' ? 'hierarchy.panel.presentationLayersError' : 'hierarchy.panel.groupingError')}
            action={<Button variant="outline" onClick={retryGrouping}>{t('common.retry')}</Button>} />
            : searchEmptyState ?? (groupingReady && groupingMode === 'presentation-layers' && filteredNodes.length === 0
            ? <EmptyState className="flex-1" icon={<Layers3 className="size-8" />} title={t('hierarchy.panel.noPresentationLayersTitle')} description={t('hierarchy.panel.noPresentationLayersHint')} />
            : <div ref={parentRef} role="tree" aria-busy={!groupingReady} tabIndex={legacyTreeKeyboard.containerTabIndex} aria-label={singleTreeSectionTitle} onKeyDown={legacyTreeKeyboard.onKeyDown} className="flex-1 overflow-auto scrollbar-thin bg-background">
            {!groupingReady && groupingMode === 'presentation-layers' && <output className="block p-4 text-sm text-muted-foreground">{t('hierarchy.panel.loadingPresentationLayers')}</output>}
            <div
              style={{
                height: `${virtualizer.getTotalSize()}px`,
                width: '100%',
                position: 'relative',
              }}
            >
              {virtualizer.getVirtualItems().map((virtualRow) => {
                const node = filteredNodes[virtualRow.index];
                return renderNode(node, virtualRow, 'filtered', legacyTreeKeyboard, filteredAriaAttrs);
              })}
            </div>
          </div>)}
        </>
      )}

      {/* Footer status */}
      <HierarchyFooterStatus
        hasActiveFilters={hasActiveFilters} selectedStoreys={selectedStoreys} classFilter={classFilter}
        isolatedEntities={isolatedEntities} typeIsolationLabel={typeIsolationLabel}
        clearStoreySelection={clearStoreySelection} clearClassFilter={clearClassFilter}
        clearIsolation={clearIsolation} clearAllFilters={clearAllFilters}
      />
    </div>
  );
}
