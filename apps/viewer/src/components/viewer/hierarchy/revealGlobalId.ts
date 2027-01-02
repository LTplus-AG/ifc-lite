/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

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
export { matchesRevealTarget, useRevealGlobalId } from './useRevealGlobalId';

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
  if (groupingMode === 'groups' || groupingMode === 'classifications') {
    const filter = groupingMode === 'classifications' ? 'classifications' : groupFilter;
    const groups: TreeNode[] = filter === 'classifications' ? [] : buildGroupTree(
      models, ifcDataStore, expansion, isMultiModel, geometricIds, filter, treeOverlay);
    if (!classificationLabels || (filter !== 'all' && filter !== 'classifications')) return groups;
    return groups.concat(buildClassificationTree(models, ifcDataStore, expansion, geometricIds, geometryReadyModelIds, classificationLabels, treeOverlay));
  }
  return buildTreeData(models, ifcDataStore, expansion, isMultiModel, unifiedStoreys, sortMode, geometricIds, geometryReadyModelIds, georefMutations, treeOverlay);
}
