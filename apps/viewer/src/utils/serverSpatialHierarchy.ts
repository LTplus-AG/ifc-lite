/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Spatial hierarchy construction for the server data model conversion path.
 * Extracted from serverDataModel.ts to keep that module under its size budget.
 *
 * Builds the recursive SpatialNode tree and the SpatialHierarchy lookup maps
 * (by-storey/building/site/space, elevations, heights) from the server's
 * flat spatial-node list.
 */

import type { DataModel } from '@ifc-lite/server-client';
import {
  findStoreyByElevation,
  spatialLookups,
  spatialRoots,
  IfcTypeEnum,
  IfcTypeEnumFromString,
  isBuildingLikeSpatialType,
  isSpaceLikeSpatialType,
  isStoreyLikeSpatialType,
  type SpatialHierarchy,
  type SpatialNode,
} from '@ifc-lite/data';
import { hierarchyStoreyHeights } from './localParsingUtils';

/** Server spatial node shape (mirrors SpatialNode from @ifc-lite/server-client) */
interface ServerSpatialNode {
  entity_id: number;
  parent_id: number;
  level: number;
  path: string;
  type_name: string;
  name?: string;
  elevation?: number;
  children_ids: number[];
  element_ids: number[];
}

/** Maximum recursion depth for spatial tree building */
const MAX_SPATIAL_TREE_DEPTH = 100;

/**
 * Build recursive SpatialNode tree from server data
 *
 * @param nodeId - Entity ID of the spatial node to build
 * @param nodesMap - Map of all spatial nodes by entity ID
 * @param depth - Current recursion depth (default 0)
 * @param visited - Set of visited node IDs for cycle detection
 */
function buildSpatialNodeTree(
  nodeId: number,
  nodesMap: Map<number, ServerSpatialNode>,
  depth: number = 0,
  visited: Set<number> = new Set()
): SpatialNode {
  // Guard against excessive depth
  if (depth > MAX_SPATIAL_TREE_DEPTH) {
    throw new Error(`Spatial tree max depth (${MAX_SPATIAL_TREE_DEPTH}) exceeded at node ${nodeId}`);
  }

  // Guard against cycles
  if (visited.has(nodeId)) {
    throw new Error(`Cycle detected in spatial tree at node ${nodeId}`);
  }

  const node = nodesMap.get(nodeId);
  if (!node) {
    throw new Error(`Spatial node ${nodeId} not found`);
  }

  // Add current node to visited set
  visited.add(nodeId);

  const typeEnum = IfcTypeEnumFromString(node.type_name);

  const result: SpatialNode = {
    expressId: node.entity_id,
    type: typeEnum,
    name: node.name || node.type_name,
    elevation: node.elevation,
    children: node.children_ids.map((childId: number) =>
      buildSpatialNodeTree(childId, nodesMap, depth + 1, visited)
    ),
    elements: node.element_ids,
  };

  // Remove from visited after processing (allows node in different branches)
  visited.delete(nodeId);

  return result;
}

/**
 * Build spatial hierarchy from server data model
 */
export function buildSpatialHierarchy(
  dataModel: DataModel,
  entityToPsets: Map<number, Array<{ pset_name: string; properties: Array<{ property_name: string; property_value: string | number | boolean | null }> }>>
): SpatialHierarchy {
  const byStorey = new Map<number, number[]>();
  const byBuilding = new Map<number, number[]>();
  const bySite = new Map<number, number[]>();
  const bySpace = new Map<number, number[]>();
  const storeyElevations = new Map<number, number>();
  const storeyHeights = new Map<number, number>();

  const nodesMap = new Map<number, ServerSpatialNode>(
    dataModel.spatialHierarchy.nodes.map((n: ServerSpatialNode) => [n.entity_id, n])
  );

  // Build lookup maps from spatial hierarchy data
  for (const node of dataModel.spatialHierarchy.nodes) {
    const typeEnum = IfcTypeEnumFromString(node.type_name);
    if (isStoreyLikeSpatialType(typeEnum)) {
      byStorey.set(node.entity_id, node.element_ids);
      if (node.elevation !== undefined) {
        storeyElevations.set(node.entity_id, node.elevation);
      }
    } else if (isBuildingLikeSpatialType(typeEnum)) {
      byBuilding.set(node.entity_id, node.element_ids);
    } else if (typeEnum === IfcTypeEnum.IfcSite) {
      bySite.set(node.entity_id, node.element_ids);
    } else if (isSpaceLikeSpatialType(typeEnum)) {
      bySpace.set(node.entity_id, node.element_ids);
    }
  }

  // TODO(remove-by: servers older than `-datamodel-v15` are out of use, maintainers):
  // a server older than that payload leaves spaces out of its
  // element_to_storey table. Restore the parser path's contract here: an
  // IfcSpace / IfcSpatialZone below a storey, directly or through other spaces,
  // resolves to that storey (#14643).
  const elementToStorey = new Map<number, number>(dataModel.spatialHierarchy.element_to_storey);
  for (const node of dataModel.spatialHierarchy.nodes) {
    if (elementToStorey.has(node.entity_id)) continue;
    let ancestor: ServerSpatialNode | undefined = node;
    const climbed = new Set<number>();
    while (ancestor && !climbed.has(ancestor.entity_id) && isSpaceLikeSpatialType(IfcTypeEnumFromString(ancestor.type_name))) {
      climbed.add(ancestor.entity_id);
      ancestor = nodesMap.get(ancestor.parent_id);
    }
    if (climbed.size > 0 && ancestor && isStoreyLikeSpatialType(IfcTypeEnumFromString(ancestor.type_name))) {
      elementToStorey.set(node.entity_id, ancestor.entity_id);
    }
  }

  // Extract storey heights from property sets
  for (const storeyId of byStorey.keys()) {
    const psets = entityToPsets.get(storeyId);
    if (!psets) continue;
    for (const pset of psets) {
      for (const prop of pset.properties) {
        const propName = prop.property_name.toLowerCase();
        if (propName === 'grossheight' || propName === 'netheight' || propName === 'height') {
          const val = typeof prop.property_value === 'number' ? prop.property_value : parseFloat(String(prop.property_value));
          if (!isNaN(val) && val > 0) {
            storeyHeights.set(storeyId, val);
            break;
          }
        }
      }
      if (storeyHeights.has(storeyId)) break;
    }
  }

  // Build the tree of every project: the first one is named, a later one is another IfcProject node (#16085).
  const firstId = dataModel.spatialHierarchy.project_id;
  const project = buildSpatialNodeTree(firstId, nodesMap);
  const laterProjects = dataModel.spatialHierarchy.nodes
    .filter((node: ServerSpatialNode) => node.entity_id !== firstId && IfcTypeEnumFromString(node.type_name) === IfcTypeEnum.IfcProject)
    .map((node: ServerSpatialNode) => node.entity_id)
    .sort((a: number, b: number) => a - b) // the wire does not keep the order of the file
    .map((id: number) => buildSpatialNodeTree(id, nodesMap));
  const roots = { project, ...(laterProjects.length > 0 ? { laterProjects } : {}) };

  const elementToContainer = new Map<number, number>(dataModel.spatialHierarchy.element_to_space);
  for (const node of nodesMap.values()) {
    for (const id of node.element_ids) elementToContainer.set(id, node.entity_id);
  }

  const hierarchy: SpatialHierarchy = {
    ...roots,
    byStorey,
    byBuilding,
    bySite,
    bySpace,
    storeyElevations,
    storeyHeights,
    elementToStorey,
    getStoreyElements: (storeyId: number) => byStorey.get(storeyId) || [],
    // Canonical resolver shared with the parser path (#1841). This used to
    // always snap to the nearest storey while the parser returned null beyond
    // 1m, so the same Z resolved to a different storey depending on whether the
    // model came from the server or from wasm.
    getStoreyByElevation: (z: number) => findStoreyByElevation(storeyElevations, z),
    elementToContainer,
    ...spatialLookups(spatialRoots(roots), bySpace, elementToContainer),
  };
  // Fallback: calculate heights from elevation differences
  if (storeyHeights.size === 0 && storeyElevations.size > 1) {
    for (const [storeyId, height] of hierarchyStoreyHeights(hierarchy)) storeyHeights.set(storeyId, height);
    console.log(`[serverDataModel] Calculated ${storeyHeights.size} storey heights from elevation differences`);
  }
  return hierarchy;
}
