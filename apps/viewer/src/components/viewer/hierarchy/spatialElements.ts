/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  isSpaceLikeSpatialType,
  isSpatialStructureType,
  isStoreyLikeSpatialType,
  type SpatialNode,
} from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { effectiveSpatialMembers } from '@/lib/effective-spatial-members';
import { entityOwnership } from '@/utils/entity-ownership';
import type { NodeType } from './types';

function collectDescendantSpaceElements(
  spatialNode: SpatialNode,
  dataStore: IfcDataStore,
  cache: Map<number, Set<number>>,
  view?: MutablePropertyView | null,
): Set<number> {
  const cached = cache.get(spatialNode.expressId);
  if (cached) return cached;

  const elementIds = new Set<number>();
  for (const child of spatialNode.children ?? []) {
    if (isSpaceLikeSpatialType(child.type)) {
      for (const elementId of effectiveSpatialMembers(dataStore, view, child.expressId)) {
        elementIds.add(elementId);
      }
    }
    for (const elementId of collectDescendantSpaceElements(child, dataStore, cache, view)) {
      elementIds.add(elementId);
    }
  }
  cache.set(spatialNode.expressId, elementIds);
  return elementIds;
}

/** Index a spatial hierarchy once for unified-storey lookups. */
export function indexSpatialNodes(root: SpatialNode): Map<number, SpatialNode> {
  const nodes = new Map<number, SpatialNode>();
  const pending = [root];
  while (pending.length > 0) {
    const node = pending.pop()!;
    nodes.set(node.expressId, node);
    // One push per child: a spread puts every child on the stack as an
    // argument and overflows it on a node with ~120k+ children.
    for (const child of node.children ?? []) pending.push(child);
  }
  return nodes;
}

/** Direct rows for a spatial node whose child containers get rows of their own. */
export function getSpatialNodeElements(
  spatialNode: SpatialNode,
  dataStore: IfcDataStore,
  nodeType: NodeType,
  descendantSpaceCache: Map<number, Set<number>>,
  view?: MutablePropertyView | null,
): number[] {
  const elements = directSpatialElements(spatialNode, dataStore, nodeType, descendantSpaceCache, view);
  if (!elements.length || !spatialNode.children?.length) return elements;
  // A contained room retyped to a product already has a row of its own (#14441).
  const containers = new Set(spatialNode.children.map((child) => child.expressId));
  return elements.filter((id) => !containers.has(id));
}

/**
 * What a spatial node holds directly, excluding contents rolled up under spaces.
 * The shared storey list of several models shows only these, with no rows for
 * child containers, so a contained room retyped to a product stays in here.
 */
export function directSpatialElements(
  spatialNode: SpatialNode,
  dataStore: IfcDataStore,
  nodeType: NodeType,
  descendantSpaceCache: Map<number, Set<number>>,
  view?: MutablePropertyView | null,
): number[] {
  if (isSpaceLikeSpatialType(spatialNode.type)) {
    return effectiveSpatialMembers(dataStore, view, spatialNode.expressId);
  }
  if (!isStoreyLikeSpatialType(spatialNode.type)) {
    if (!isSpatialStructureType(spatialNode.type)) return [];
    const members = view?.hasPendingChanges()
      ? effectiveSpatialMembers(dataStore, view, spatialNode.expressId)
      : spatialNode.elements || [];
    return members.filter(entityOwnership(dataStore, view));
  }
  if (nodeType !== 'IfcBuildingStorey') return [];

  const storeyElements = effectiveSpatialMembers(dataStore, view, spatialNode.expressId);
  const descendantSpaceElements = collectDescendantSpaceElements(
    spatialNode,
    dataStore,
    descendantSpaceCache,
    view,
  );
  return storeyElements.filter((elementId) => !descendantSpaceElements.has(elementId));
}
