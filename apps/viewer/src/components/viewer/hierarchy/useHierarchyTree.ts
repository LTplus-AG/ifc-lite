/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useTranslation } from '@/i18n';
import type { LayerGrouping } from './presentationLayerGroups';

import { useMemo, useState, useCallback, useEffect, useReducer, useRef } from 'react';
import { spatialRoots } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { GeometryResult } from '@ifc-lite/geometry';
import { useViewerStore, type FederatedModel } from '@/store';
import type { TreeNode, UnifiedStorey, HierarchySortMode, ExpansionLookup } from './types';
import { readStoredSortMode, persistSortMode } from './hierarchy-sort-storage';
import { useEffectiveMaterialStores } from '@/hooks/useEffectiveMaterialStores';
import { usePresentationLayerBuilder } from './usePresentationLayerBuilder';
import { presentationMetadataReady } from './presentationMetadataReady';
import { buildTreeData } from './spatialTreeBuilder';
import { buildUnifiedStoreys, getUnifiedStoreyElements as getUnifiedStoreyElementsFn } from './unifiedStoreys';
import { filterNodes, splitNodes } from './treeProjection';
import type { GroupSubFilter } from './groupEntityTypes';
import { useRevealGlobalId } from './useRevealGlobalId';
// Only this exact specifier is aliased to the lazy module in browser builds (`vite-aliases.ts`).
import { useNonSpatialTreeBuilders } from '@/components/viewer/hierarchy/nonSpatialTreeBuilders.entry';
import {
  buildGeometricIdSet,
  collectAnnotationEntityIds,
  collectGeometryReadyModelIds,
} from './hierarchyGeometry';
import { flattenVisibleHierarchy, indexHierarchyTree } from './treeProjection';
import { lazyStructure, scheduleIdle } from './lazyStructure';
import { shareUnchangedNodes } from './sharedTreeNodes';
import { collectAuthoredProducts } from './authoredProducts';
import { createNodeElementsResolver } from './nodeElements';

export type { HierarchyMode } from '@/store';

const EXPAND_ALL = { has: () => true };

interface UseHierarchyTreeParams {
  models: Map<string, FederatedModel>;
  ifcDataStore: IfcDataStore | null | undefined;
  isMultiModel: boolean;
  geometryResult?: GeometryResult | null;
}

export function useHierarchyTree({ models, ifcDataStore, isMultiModel, geometryResult }: UseHierarchyTreeParams) {
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedNodes, setExpandedNodes] = useState<Set<string>>(new Set());
  const [hasInitializedExpansion, setHasInitializedExpansion] = useState(false);
  const groupingMode = useViewerStore((state) => state.hierarchyMode);
  const setGroupingMode = useViewerStore((state) => state.setHierarchyMode);
  const { t, revision: localeRevision } = useTranslation();
  const [layerGrouping, setLayerGrouping] = useState<LayerGrouping>('none');
  const [sortMode, setSortMode] = useState<HierarchySortMode>(readStoredSortMode);
  // Groups-tab sub-filter (All / Systems / Zones / Other) — session-only state,
  // deliberately not persisted (#1622).
  const [groupFilter, setGroupFilter] = useState<GroupSubFilter>('all');

  // Stable mesh count — only changes when models are added/removed, not on color updates.
  // Used as a dep proxy so the geometric ID set doesn't rebuild on every color change.
  const meshCount = useMemo(() => {
    if (models.size > 0) {
      let count = 0;
      for (const [, model] of models) {
        count += model.geometryResult?.meshes.length ?? 0;
      }
      return count;
    }
    return geometryResult?.meshes.length ?? 0;
  }, [models, geometryResult?.meshes.length]);

  // Pre-computed set of global IDs with geometry — stable across color changes.
  // PERF: Skip when no geometry source exists (during initial streaming before
  // any data is ready). Gate on models OR ifcDataStore so federated scenarios
  // (models.size > 0 but ifcDataStore is null) still build the set correctly.
  const hasGeometrySource = models.size > 0 || !!ifcDataStore;
  const geometricIds = useMemo(
    () => hasGeometrySource ? buildGeometricIdSet(models, geometryResult) : new Set<number>(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- meshCount is a stable proxy; hasGeometrySource gates streaming
    [models, hasGeometrySource ? meshCount : 0]
  );

  // Geometry readiness is per model: one streamed federation member must not
  // make an unstreamed sibling look known-empty. A completed model with zero
  // meshes is still known, so its physical-object count legitimately becomes 0.
  const geometryReadyModelIds = useMemo(
    () => collectGeometryReadyModelIds(models, geometryResult),
    [models, geometryResult],
  );

  const georefMutations = useViewerStore((state) => state.georefMutations); // storey badges only (#4843)
  // The session's edits; the trees read authored rows' name and class through them (#5249, #6233).
  const mutationViews = useViewerStore((s) => s.mutationViews);
  const mutationVersion = useViewerStore((s) => s.mutationVersion);

  // Build unified storey data for multi-model mode.
  const unifiedStoreys = useMemo(
    (): UnifiedStorey[] => buildUnifiedStoreys(models, sortMode, geometricIds, geometryReadyModelIds, georefMutations,
      (modelId) => mutationViews.get(modelId)),
    // mutationVersion: the views mutate in place, so their identity alone never changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [models, sortMode, geometricIds, geometryReadyModelIds, georefMutations, mutationViews, mutationVersion]
  );

  // Keep the initial expansion with the loaded hierarchy until all data is cleared.
  const projects = spatialRoots(models.size === 1
    ? models.values().next().value?.ifcDataStore?.spatialHierarchy
    : models.size === 0 ? ifcDataStore?.spatialHierarchy : undefined);
  if (!hasInitializedExpansion && (projects.length > 0 || models.size > 1)) {
    const initial = new Set<string>();
    for (const project of projects) {
      const rootId = `root-${project.expressId}`;
      initial.add(rootId);
      for (const site of project.children ?? []) {
        const siteId = `${rootId}-${site.expressId}`;
        initial.add(siteId);
        for (const building of site.children ?? []) initial.add(`${siteId}-${building.expressId}`);
      }
    }
    if (projects.length === 0) {
      // Roughly 60% of the viewport is available for 36px hierarchy rows.
      const maxVisibleItems = Math.floor((window.innerHeight * 0.6) / 36);
      if (unifiedStoreys.length + models.size <= maxVisibleItems) {
        for (const modelId of models.keys()) initial.add(`model-${modelId}`);
      }
    }
    if (initial.size > 0) setExpandedNodes(initial);
    setHasInitializedExpansion(true);
  } else if (models.size === 0 && !ifcDataStore) {
    if (hasInitializedExpansion) setHasInitializedExpansion(false);
    if (expandedNodes.size > 0) setExpandedNodes(new Set());
  }

  // Get all element IDs for a unified storey (as global IDs)
  const getUnifiedStoreyElements = useCallback(
    (unifiedStorey: UnifiedStorey): number[] => getUnifiedStoreyElementsFn(unifiedStorey, models),
    [models]
  );

  // `IfcAnnotation` and `IfcGrid` entities are a fixed set per loaded model (independent of
  // streaming mesh count), so this is keyed on model identity only. Unioned
  // into the "By Class" inclusion set so curve-only annotations and grids appear as
  // selectable / hideable rows (issues #1480, #14108).
  const annotationEntityIds = useMemo(
    () => hasGeometrySource ? collectAnnotationEntityIds(models, ifcDataStore) : new Set<number>(),
    // static per model; toGlobalId reads live store
    [models, ifcDataStore, hasGeometrySource]
  );
  const classTreeIds = useMemo(() => {
    if (annotationEntityIds.size === 0) return geometricIds;
    const merged = new Set(geometricIds);
    for (const id of annotationEntityIds) merged.add(id);
    return merged;
  }, [geometricIds, annotationEntityIds]);

  const toGlobalIdsForModel = useCallback((modelId: string, expressIds: number[]): number[] => {
    if (modelId === 'legacy') return expressIds;
    const state = useViewerStore.getState();
    return expressIds.map((expressId) => state.toGlobalId(modelId, expressId));
  }, []);

  // Authored (overlay) products with geometry. They live in the mutation overlay,
  // not the columnar parse the class/type builders scan, so a baked IfcSpace was
  // absent from the "By Class" tree. Filtering by geometricIds keeps it to real
  // products (the space has a mesh; its helper points/placements/solids don't).
  const { stores: materialSourceStores, ready: materialReady } = useEffectiveMaterialStores(
    models, ifcDataStore, groupingMode === 'material',
  );
  const loading = useViewerStore((state) => state.loading);
  const presentationLayers = usePresentationLayerBuilder(groupingMode === 'presentation-layers');
  const needsNonSpatial = groupingMode !== 'spatial' && groupingMode !== 'presentation-layers';
  const nonSpatial = useNonSpatialTreeBuilders(needsNonSpatial);
  const builderReady = (groupingMode !== 'material' || materialReady) && presentationLayers.ready && nonSpatial.ready;
  const groupingReady = builderReady && (groupingMode !== 'presentation-layers'
    || presentationMetadataReady(models, ifcDataStore, loading));
  const authoredProducts = useMemo(
    () => collectAuthoredProducts(mutationViews, models, ifcDataStore, geometricIds),
    // mutationVersion bumps on every authoring edit; geometricIds tracks the mesh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mutationViews, models, ifcDataStore, geometricIds, mutationVersion],
  );
  // One builder call per model/mode/mutation input, at any expansion.
  // hiddenEntities intentionally NOT in deps - visibility computed lazily.
  const noCode = useCallback((source: string) =>
    t('hierarchy.layerGrouping.noCode', { source: source || t('hierarchy.layerGrouping.classification') }), [t]);
  const buildFor = useCallback(
    (expansion: ExpansionLookup): TreeNode[] => {
      if (!builderReady) return [];
      const treeOverlay = (modelId: string) => mutationViews.get(modelId);
      if (groupingMode === 'spatial') {
        return buildTreeData(models, ifcDataStore, expansion, isMultiModel, unifiedStoreys, sortMode, geometricIds, geometryReadyModelIds, georefMutations, treeOverlay);
      }
      if (groupingMode === 'presentation-layers') {
        return presentationLayers.builder?.(models, ifcDataStore, expansion, classTreeIds, geometryReadyModelIds, treeOverlay, layerGrouping, t('hierarchy.layerGrouping.unclassified'), t('hierarchy.layerGrouping.unavailable'), noCode) ?? [];
      }
      const b = nonSpatial.builders;
      if (!b) return [];
      if (groupingMode === 'type') {
        return b.buildTypeTree(models, ifcDataStore, expansion, isMultiModel, classTreeIds, authoredProducts, geometryReadyModelIds, treeOverlay);
      }
      if (groupingMode === 'ifc-type') {
        return b.buildIfcTypeTree(models, ifcDataStore, expansion, isMultiModel, geometricIds, geometryReadyModelIds, treeOverlay);
      }
      if (groupingMode === 'material') {
        return b.buildMaterialTree(models, ifcDataStore, expansion, isMultiModel, geometricIds, geometryReadyModelIds, materialSourceStores, treeOverlay);
      }
      const filter = groupingMode === 'classifications' ? 'classifications' : groupFilter;
      const groups: TreeNode[] = filter === 'classifications' ? [] : b.buildGroupTree(
        models, ifcDataStore, expansion, isMultiModel, geometricIds, filter, treeOverlay);
      if (filter !== 'all' && filter !== 'classifications') return groups;
      return groups.concat(b.buildClassificationTree(models, ifcDataStore, expansion, geometricIds, geometryReadyModelIds, {
        unclassified: t('hierarchy.layerGrouping.unclassified'),
        noSystem: t('hierarchy.classification.noSystem'), unavailable: t('hierarchy.layerGrouping.unavailable'), noCode,
        editions: (name, count) => t('hierarchy.classification.editions', { name, count }),
        editionNotSpecified: t('hierarchy.classification.editionNotSpecified'),
      }, treeOverlay));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the views are edited in place and `t` keeps its identity, so mutationVersion and localeRevision mark new content
    [groupingMode, models, ifcDataStore, isMultiModel, unifiedStoreys, sortMode,
      geometricIds, classTreeIds, authoredProducts, groupFilter, geometryReadyModelIds,
      georefMutations, mutationViews, mutationVersion, materialSourceStores, builderReady, presentationLayers.builder, nonSpatial.builders, layerGrouping, localeRevision, noCode, t],
  );
  // The complete structure (every branch expanded) is what search and reveal
  // walk and what expansion projects (#5886). It is built lazily: the first
  // commit of a populated store builds only the rows that can be seen, since
  // every storey starts collapsed, and the structure follows at idle once the
  // load has settled, or at once if search or reveal needs it first (NEW-4).
  const structure = useMemo(() => lazyStructure(() => buildFor(EXPAND_ALL)), [buildFor]);
  // Once built (idle, search or reveal), expansion projects it: identical rows, no builder call.
  // The idle build only bumps a counter to re-render: keeping the structure itself in
  // state would keep the model it was built from (stores, geometry) alive through the
  // whole next load, whose own idle build cannot run before it settles (#9629 review).
  const [, structureBuilt] = useReducer((n: number) => n + 1, 0);
  const projecting = structure.built;
  useEffect(() => {
    if (projecting || !builderReady || loading) return;
    return scheduleIdle(() => { structure.get(); structureBuilt(); });
  }, [structure, projecting, builderReady, loading]);
  const treeIndex = useMemo(() => projecting ? indexHierarchyTree(structure.get()) : null, [projecting, structure]);
  const getExpandedTreeForReveal = useCallback(() => structure.get(), [structure]);
  const revealGlobalId = useRevealGlobalId(getExpandedTreeForReveal, expandedNodes, setExpandedNodes);
  // Unchanged rows keep their objects, so an edit the tree does not show re-renders no row (#10535).
  const sharedRows = useRef<TreeNode[]>([]);
  const treeData = useMemo(() => {
    const rows = searchQuery.trim()
      ? filterNodes(structure.get(), searchQuery)
      : treeIndex ? flattenVisibleHierarchy(treeIndex, expandedNodes) : buildFor(expandedNodes);
    return sharedRows.current = shareUnchangedNodes(sharedRows.current, rows);
  }, [structure, treeIndex, buildFor, searchQuery, expandedNodes]);

  const filteredNodes = treeData;

  // Split filtered nodes into storeys and models sections (for multi-model mode)
  const { storeysNodes, modelsNodes } = useMemo(
    () => splitNodes(filteredNodes, isMultiModel),
    [filteredNodes, isMultiModel]
  );

  const toggleExpand = useCallback((nodeId: string) => {
    if (searchQuery.trim()) return;
    // The first expansion builds the complete structure once, as search and
    // reveal do, so this and every later toggle only project it (#5886);
    // rebuilding the visible rows instead rescans membership per toggle.
    structure.get();
    setExpandedNodes(prev => {
      const next = new Set(prev);
      if (next.has(nodeId)) {
        next.delete(nodeId);
      } else {
        next.add(nodeId);
      }
      return next;
    });
  }, [searchQuery, structure]);

  // One resolver per input generation; views mutate in place, so mutationVersion starts a new one (#10535).
  const getNodeElements = useMemo(
    () => createNodeElementsResolver(models, ifcDataStore, unifiedStoreys, getUnifiedStoreyElements, toGlobalIdsForModel, mutationViews),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [models, ifcDataStore, unifiedStoreys, getUnifiedStoreyElements, toGlobalIdsForModel, mutationViews, mutationVersion],
  );

  // Persist storey sort-order preference (issue #1296)
  const handleSetSortMode = useCallback((mode: HierarchySortMode) => {
    setSortMode(mode);
    persistSortMode(mode);
  }, []);

  return {
    searchQuery,
    setSearchQuery,
    groupingMode,
    setGroupingMode,
    layerGrouping, setLayerGrouping,
    sortMode,
    setSortMode: handleSetSortMode,
    groupFilter,
    setGroupFilter,
    unifiedStoreys,
    groupingReady,
    groupingError: presentationLayers.error ?? nonSpatial.error,
    retryGrouping: presentationLayers.error ? presentationLayers.retry : nonSpatial.retry,
    treeData,
    filteredNodes,
    storeysNodes,
    modelsNodes,
    toggleExpand,
    getNodeElements,
    getUnifiedStoreyElements,
    revealGlobalId,
  };
}
