/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { overlayViewFor, type TreeOverlay } from './treeOverlay.js';
import { effectiveSpatialProject } from './effectiveStoreyNodes.js';
export { buildGroupTree, resolveMemberGeometry, type ResolvedMemberGeometry } from './groupTreeBuilder.js';
// Re-exported so callers and tests keep importing these from here.
export { GROUP_ENTITY_TYPES, groupMatchesSubFilter } from './groupEntityTypes.js';
export type { GroupSubFilter } from './groupEntityTypes.js';
export {
  elevationKey,
  compareStoreyEntries,
  getNodeType,
  buildUnifiedStoreys,
  getUnifiedStoreyElements,
  type GeorefMutationsByModel,
} from './unifiedStoreys.js';
export { buildTypeTree, buildIfcTypeTree, type AuthoredProduct } from './typeTreeBuilder.js';
export { buildMaterialTree } from './materialTreeBuilder.js';
export { filterNodes, splitNodes } from './treeProjection.js';

import {
  isSpaceLikeSpatialType,
  isStoreyLikeSpatialType,
  type SpatialNode,
} from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { FederatedModel } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { effectiveEntityCount } from '@/lib/effective-entity-count';
import { summarizeObjects } from './objectCountSummary';
import { elementRowType, emitElementsWithOtherBucket, makeShapeTest, type ElementRowView } from './elementSubtree';
import { resolveTreeGlobalId } from './productTree';
import type { TreeNode, UnifiedStorey, HierarchySortMode, ExpansionLookup } from './types';
import { DEFAULT_HIERARCHY_SORT } from './types';
import { getSpatialNodeElements } from './spatialElements';
import {
  compareStoreyEntries,
  getNodeType,
  isLevelLikeSpatialType,
  storeyDisplayElevationFor,
  type GeorefMutationsByModel,
  type StoreyDisplayElevation,
} from './unifiedStoreys.js';

/** Recursively build spatial nodes (Project -> Site -> Building) */
function buildSpatialNodes(
  spatialNode: SpatialNode,
  modelId: string,
  models: Map<string, FederatedModel>,
  dataStore: IfcDataStore,
  depth: number,
  parentNodeId: string,
  stopAtBuilding: boolean,
  idOffset: number,
  expandedNodes: ExpansionLookup,
  nodes: TreeNode[],
  descendantSpaceCache: Map<number, Set<number>>,
  sortMode: HierarchySortMode,
  hasShape: ((id: number) => boolean) | null = null,
  displayElevationOf: StoreyDisplayElevation | null = null,
  view: ElementRowView = null,
): void {
  const nodeId = `${parentNodeId}-${spatialNode.expressId}`;
  const nodeType = getNodeType(spatialNode.type);
  const isNodeExpanded = expandedNodes.has(nodeId);

  // Skip storeys in multi-model mode (they're shown in unified list)
  if (stopAtBuilding && nodeType === 'IfcBuildingStorey') {
    return;
  }

  const elements = getSpatialNodeElements(spatialNode, dataStore, nodeType, descendantSpaceCache, view);
  const hasDirectElements = elements.length > 0;
  // The badge answers "how many objects are on this storey"; the rows below
  // still list everything it contains, so an annotation or a shapeless element
  // stays selectable without being counted as an object. A space is a spatial
  // element, so neither it nor its contents roll up here — the count is what
  // the container directly holds.
  const spaceChildren = (spatialNode.children ?? []).filter((c) => isSpaceLikeSpatialType(c.type));
  const objects = summarizeObjects(
    elements,
    (id) => elementRowType(dataStore, view, id),
    hasShape,
    spaceChildren.length,
  );

  // Primary label: the entity Name, falling back to the type when absent
  // ("unknown"). LongName rides alongside as a muted secondary so an ISO 19650
  // code and its meaning read together, e.g. "01" + "Main Residence" (#1634).
  const primaryName = (spatialNode.name && spatialNode.name.toLowerCase() !== 'unknown')
    ? spatialNode.name
    : nodeType;
  const secondaryName =
    spatialNode.longName && spatialNode.longName !== primaryName
      ? spatialNode.longName
      : undefined;

  // Check if has children
  // In stopAtBuilding mode, buildings have no children (storeys shown separately)
  const hasNonStoreyChildren = spatialNode.children?.some(
    (c: SpatialNode) => !isStoreyLikeSpatialType(c.type)
  );
  const hasChildren = stopAtBuilding
    ? Boolean(hasNonStoreyChildren || hasDirectElements)
    : (spatialNode.children?.length > 0) || hasDirectElements;

  nodes.push({
    id: nodeId,
    expressIds: [spatialNode.expressId],
    globalIds: [resolveTreeGlobalId(modelId, spatialNode.expressId, models)],
    modelIds: [modelId],
    modelId,
    name: primaryName,
    secondaryName,
    type: nodeType,
    depth,
    hasChildren,
    isExpanded: isNodeExpanded,
    isVisible: true, // Visibility computed lazily during render
    elementCount: hasDirectElements ? objects.counted : undefined,
    countSummary: hasDirectElements ? objects : undefined,
    storeyDisplayElevation: spatialNode.elevation === undefined
      ? undefined
      : (displayElevationOf?.(spatialNode.expressId, spatialNode.elevation) ?? spatialNode.elevation),
    // Store idOffset for lazy visibility computation
    _idOffset: idOffset,
  });

  if (isNodeExpanded) {
    // Reorder the level-like children (storeys + facility parts) by the chosen
    // browser sort mode (#1296), sorting only those rows IN PLACE so non-level
    // siblings (Site, Building, Space) keep their document position.
    const children = spatialNode.children || [];
    const levelChildren = children.filter((child) => isLevelLikeSpatialType(child.type));
    let sortedChildren = children;
    if (levelChildren.length > 1) {
      const sortedLevels = [...levelChildren].sort((a, b) => compareStoreyEntries(a, b, sortMode));
      let li = 0;
      sortedChildren = children.map((child) =>
        isLevelLikeSpatialType(child.type) ? sortedLevels[li++] : child,
      );
    }

    for (const child of sortedChildren) {
      buildSpatialNodes(
        child,
        modelId,
        models,
        dataStore,
        depth + 1,
        nodeId,
        stopAtBuilding,
        idOffset,
        expandedNodes,
        nodes,
        descendantSpaceCache,
        sortMode,
        hasShape,
        displayElevationOf,
        view,
      );
    }

    // Add direct spatial children elements for expanded nodes — each may itself
    // decompose into nested parts via IfcRelAggregates (issue #1133). Order them
    // by the active name sort so it reaches inside the storey/space, not just the
    // storey rows (issue #1476).
    if (hasDirectElements) {
      emitElementsWithOtherBucket(
        elements,
        modelId,
        models,
        dataStore,
        view,
        depth + 1,
        expandedNodes,
        nodes,
        sortMode,
        hasShape,
        `${nodeId}-other`,
      );
    }
  }
}

/** Build the complete tree data structure */
export function buildTreeData(
  models: Map<string, FederatedModel>,
  ifcDataStore: IfcDataStore | null | undefined,
  expandedNodes: ExpansionLookup,
  isMultiModel: boolean,
  unifiedStoreys: UnifiedStorey[],
  sortMode: HierarchySortMode = DEFAULT_HIERARCHY_SORT,
  geometricIds?: ReadonlySet<number>,
  geometryReadyModelIds?: ReadonlySet<string>,
  georefMutations?: GeorefMutationsByModel,
  overlay?: TreeOverlay,
): TreeNode[] {
  const nodes: TreeNode[] = [];

  // Multi-model mode: unified storeys + MODELS section
  if (isMultiModel) {
    // 1. Add unified storeys at the top
    for (const unified of unifiedStoreys) {
      const storeyNodeId = `unified-${unified.key}`;
      const isExpanded = expandedNodes.has(storeyNodeId);
      const allStoreyIds = unified.storeys.map(s => s.storeyId);

      nodes.push({
        id: storeyNodeId,
        expressIds: allStoreyIds,
        globalIds: unified.storeys.map((s) => toGlobalIdFromModels(models, s.modelId, s.storeyId)),
        modelIds: unified.storeys.map(s => s.modelId),
        name: unified.name,
        type: 'unified-storey',
        depth: 0,
        hasChildren: unified.totalElements > 0,
        isExpanded,
        isVisible: true, // Computed lazily during render
        elementCount: unified.objects.counted,
        countSummary: unified.objects,
        storeyDisplayElevation: unified.displayElevation,
      });

      // If expanded, show elements grouped by model
      if (isExpanded) {
        for (const storey of unified.storeys) {
          const model = models.get(storey.modelId);
          const modelName = model?.name || storey.modelId;
          const offset = model?.idOffset ?? 0;

          // Add model contribution header
          const contribNodeId = `contrib-${storey.modelId}-${storey.storeyId}`;
          const contribExpanded = expandedNodes.has(contribNodeId);

          nodes.push({
            id: contribNodeId,
            expressIds: [storey.storeyId],
            globalIds: [resolveTreeGlobalId(storey.modelId, storey.storeyId, models)],
            modelIds: [storey.modelId],
            modelId: storey.modelId,
            name: modelName,
            type: 'model-header',
            depth: 1,
            hasChildren: storey.elements.length > 0,
            isExpanded: contribExpanded,
            isVisible: true, // Computed lazily during render
            elementCount: storey.objects.counted,
            countSummary: storey.objects,
            // Federated models can sit at different absolute heights even when
            // their relative elevations group them together; label each one.
            storeyDisplayElevation: unified.displayElevation === undefined
              ? storey.displayElevation
              : undefined,
            _idOffset: offset,
          });

          // If contribution expanded, show elements (assemblies nest their
          // IfcRelAggregates parts — issue #1133), ordered by the active name
          // sort so it reaches inside the storey (issue #1476).
          if (contribExpanded && model?.ifcDataStore) {
            const view = overlayViewFor(overlay, storey.modelId);
            emitElementsWithOtherBucket(
              storey.elements,
              storey.modelId,
              models,
              model.ifcDataStore,
              view,
              2,
              expandedNodes,
              nodes,
              sortMode,
              makeShapeTest(
                model.ifcDataStore,
                view,
                storey.modelId,
                models,
                geometricIds,
                geometryReadyModelIds?.has(storey.modelId),
              ),
              `${contribNodeId}-other`,
            );
          }
        }
      }
    }

    // 2. Add MODELS section header
    nodes.push({
      id: 'models-header',
      expressIds: [],
      globalIds: [],
      modelIds: [],
      name: 'Models',
      type: 'model-header',
      depth: 0,
      hasChildren: false,
      isExpanded: false,
      isVisible: true,
    });

    // 3. Add each model with Project -> Site -> Building (NO storeys)
    for (const [modelId, model] of models) {
      const modelNodeId = `model-${modelId}`;
      const isModelExpanded = expandedNodes.has(modelNodeId);
      const hasSpatialHierarchy = model.ifcDataStore?.spatialHierarchy?.project !== undefined;

      nodes.push({
        id: modelNodeId,
        expressIds: [],
        globalIds: [],
        modelIds: [modelId],
        modelId,
        name: model.name,
        type: 'model-header',
        depth: 0,
        hasChildren: hasSpatialHierarchy,
        isExpanded: isModelExpanded,
        isVisible: model.visible,
        elementCount: effectiveEntityCount(model.ifcDataStore, overlayViewFor(overlay, modelId)),
      });

      // If expanded, show Project -> Site -> Building (stop at building, no storeys)
      if (isModelExpanded && model.ifcDataStore?.spatialHierarchy?.project) {
        const descendantSpaceCache = new Map<number, Set<number>>();
        const view = overlayViewFor(overlay, modelId);
        buildSpatialNodes(
          effectiveSpatialProject(model.ifcDataStore, view) ?? model.ifcDataStore.spatialHierarchy.project,
          modelId,
          models,
          model.ifcDataStore,
          1,
          modelNodeId,
          true,  // stopAtBuilding = true
          model.idOffset ?? 0,
          expandedNodes,
          nodes,
          descendantSpaceCache,
          sortMode,
          makeShapeTest(model.ifcDataStore, view, modelId, models, geometricIds, geometryReadyModelIds?.has(modelId)),
          storeyDisplayElevationFor(modelId, model.ifcDataStore, model, georefMutations),
          view,
        );
      }
    }
  } else if (models.size === 1) {
    // Single model: show full spatial hierarchy (including storeys)
    const [modelId, model] = Array.from(models.entries())[0];
    if (model.ifcDataStore?.spatialHierarchy?.project) {
      const descendantSpaceCache = new Map<number, Set<number>>();
      const view = overlayViewFor(overlay, modelId);
      buildSpatialNodes(
        effectiveSpatialProject(model.ifcDataStore, view) ?? model.ifcDataStore.spatialHierarchy.project,
        modelId,
        models,
        model.ifcDataStore,
        0,
        'root',
        false,  // stopAtBuilding = false (show full hierarchy)
        model.idOffset ?? 0,
        expandedNodes,
        nodes,
        descendantSpaceCache,
        sortMode,
        makeShapeTest(model.ifcDataStore, view, modelId, models, geometricIds, geometryReadyModelIds?.has(modelId)),
        storeyDisplayElevationFor(modelId, model.ifcDataStore, model, georefMutations),
        view,
      );
    }
  } else if (ifcDataStore?.spatialHierarchy?.project) {
    // Legacy single-model mode (no offset)
    const descendantSpaceCache = new Map<number, Set<number>>();
    const view = overlayViewFor(overlay, 'legacy');
    buildSpatialNodes(
      effectiveSpatialProject(ifcDataStore, view) ?? ifcDataStore.spatialHierarchy.project,
      'legacy',
      models,
      ifcDataStore,
      0,
      'root',
      false,
      0,
      expandedNodes,
      nodes,
      descendantSpaceCache,
      sortMode,
      makeShapeTest(ifcDataStore, view, 'legacy', models, geometricIds, geometryReadyModelIds?.has('legacy')),
      storeyDisplayElevationFor('legacy', ifcDataStore, undefined, georefMutations),
      view,
    );
  }

  return nodes;
}
