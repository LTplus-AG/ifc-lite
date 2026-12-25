/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { FederatedModel, HierarchyMode } from '@/store';
import type {
  TreeNode,
  UnifiedStorey,
  HierarchySortMode,
  ExpansionLookup,
} from './types';
import {
  buildTreeData,
  buildTypeTree,
  buildIfcTypeTree,
  buildMaterialTree,
  buildGroupTree,
  type AuthoredProduct,
  type GroupSubFilter,
  type GeorefMutationsByModel,
} from './treeDataBuilder';
import { buildClassificationTree, type ClassificationTreeLabels } from './classificationTreeBuilder';
import type { LayerGrouping } from './presentationLayerGroups';
import type { PresentationLayerBuilder } from './usePresentationLayerBuilder';
import { findNodePath } from './findNodePath';

/** A node this reveal feature can land a selection on — the same leaf, material
 *  and classification-member rows both `useRevealGlobalId` below and `useRevealSelection`'s cheap
 *  already-visible check (#5881 perf review) match against, so the two
 *  never drift out of sync. */
export function matchesRevealTarget(node: TreeNode, globalId: number): boolean {
  // The element's own row: a part of an assembly may be classified elsewhere.
  if (node.type === 'group-member') return node.followsSelection === true && node.globalIds[0] === globalId;
  return (node.type === 'element' || node.type === 'IfcSpace' || node.type === 'IfcSpatialZone'
    || node.type === 'material-group')
    && node.globalIds.includes(globalId);
}

/** Build the shared structural projection used by display, search and reveal
 *  in `useHierarchyTree`, including edited material stores (#5881, #7890). */
export function buildTreeForGrouping(
  groupingMode: HierarchyMode,
  models: Map<string, FederatedModel>,
  ifcDataStore: IfcDataStore | null | undefined,
  expansion: ExpansionLookup,
  isMultiModel: boolean,
  unifiedStoreys: UnifiedStorey[],
  sortMode: HierarchySortMode,
  geometricIds: ReadonlySet<number>,
  classTreeIds: ReadonlySet<number>,
  authoredProducts: AuthoredProduct[],
  groupFilter: GroupSubFilter,
  geometryReadyModelIds: ReadonlySet<string>,
  georefMutations: GeorefMutationsByModel,
  mutationViews: Map<string, MutablePropertyView>,
  materialSourceStores?: ReadonlyMap<string, IfcDataStore>,
  presentationLayerBuilder?: PresentationLayerBuilder,
  layerGrouping: LayerGrouping = 'none',
  unclassified?: string,
  unavailable?: string,
  noCode?: (source: string) => string,
  classificationLabels?: ClassificationTreeLabels,
): TreeNode[] {
  const treeOverlay = (modelId: string) => mutationViews.get(modelId); // deletes/retypes, re-run per mutationVersion (#5249)
  if (groupingMode === 'type') {
    return buildTypeTree(models, ifcDataStore, expansion, isMultiModel, classTreeIds, authoredProducts, geometryReadyModelIds, treeOverlay);
  }
  if (groupingMode === 'ifc-type') {
    return buildIfcTypeTree(models, ifcDataStore, expansion, isMultiModel, geometricIds, geometryReadyModelIds, treeOverlay);
  }
  if (groupingMode === 'material') {
    return buildMaterialTree(models, ifcDataStore, expansion, isMultiModel, geometricIds, geometryReadyModelIds, materialSourceStores, treeOverlay);
  }
  if (groupingMode === 'presentation-layers') {
    // Curve-only annotations render in the symbolic overlay rather than meshes.
    // Their owner IDs obey the same hide/show contract as meshed products.
    return presentationLayerBuilder?.(models, ifcDataStore, expansion, classTreeIds, geometryReadyModelIds, treeOverlay, layerGrouping, unclassified, unavailable, noCode) ?? [];
  }
  if (groupingMode === 'groups') {
    const groups = buildGroupTree(models, ifcDataStore, expansion, isMultiModel, geometricIds, groupFilter, treeOverlay);
    if (!classificationLabels || (groupFilter !== 'all' && groupFilter !== 'classifications')) return groups;
    return groups.concat(buildClassificationTree(models, ifcDataStore, expansion, geometricIds, geometryReadyModelIds, classificationLabels, treeOverlay));
  }
  return buildTreeData(models, ifcDataStore, expansion, isMultiModel, unifiedStoreys, sortMode, geometricIds, geometryReadyModelIds, georefMutations, treeOverlay);
}

/** Reveal a selection made outside the tree (viewport click, search, BCF,
 *  context menu): find the node under the ACTIVE grouping's fully expanded
 *  projection, built lazily by `getExpandedTree`, via `findNodePath` (reusing `filterNodes`'s
 *  ancestor walk, not a second one), and expand only the ancestors that are
 *  missing so an already-visible target doesn't trigger a needless render
 *  (#5881). */
export function useRevealGlobalId(
  getExpandedTree: () => TreeNode[],
  expandedNodes: Set<string>,
  setExpandedNodes: Dispatch<SetStateAction<Set<string>>>,
): (globalId: number) => string | null {
  return useCallback((globalId: number): string | null => {
    const found = findNodePath(getExpandedTree(), (node) => matchesRevealTarget(node, globalId));
    if (!found) return null;
    if (found.ancestorIds.some((id) => !expandedNodes.has(id))) {
      setExpandedNodes((prev) => {
        const next = new Set(prev);
        for (const id of found.ancestorIds) next.add(id);
        return next;
      });
    }
    return found.targetId;
  }, [getExpandedTree, expandedNodes, setExpandedNodes]);
}
