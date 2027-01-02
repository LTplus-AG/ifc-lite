/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Hierarchy Builder for IFCX
 * Builds spatial hierarchy from composed nodes
 */

import type { ComposedNode } from './types.js';
import { ATTR, SPATIAL_TYPES } from './types.js';
import { nodeName } from './names.js';
import { collectIncomingEdgeNames, collectSiblingEdgeNames } from './traversal.js';
import { localZ } from './placement.js';
import { ifcClassCode, typeDefinitions } from './definitions.js';
import { IfcTypeEnum, IfcTypeEnumFromString, findStoreyByElevation, isSpaceLikeSpatialType } from '@ifc-lite/data';
import type { SpatialHierarchy, SpatialNode } from '@ifc-lite/data';

/**
 * Build spatial hierarchy from composed IFCX nodes.
 *
 * IFCX hierarchy comes from children relationships:
 * - Project -> Site -> Building -> Storey -> Elements
 *
 * We identify spatial structure elements by their bsi::ifc::class codes.
 */
export function buildHierarchy(
  composed: Map<string, ComposedNode>,
  pathToId: Map<string, number>,
  types: ReadonlyMap<string, string> = typeDefinitions(composed),
): SpatialHierarchy {
  // Find project root
  const projectNode = findProjectRoot(composed);
  if (!projectNode) {
    return createEmptyHierarchy();
  }

  // Build spatial tree
  const incomingEdgeNames = collectIncomingEdgeNames(composed);
  const siblingEdgeNames = collectSiblingEdgeNames(composed);
  // A type sits in no spatial container, even when the file lists its node under one.
  const projectSpatial = buildSpatialNode(projectNode, pathToId, incomingEdgeNames, siblingEdgeNames, types);

  // A boundary element can belong to many rooms. Each ancestor keeps its
  // first encounter order without scanning its growing list for every ID.
  const storeys = new Map<number, Set<number>>();
  const buildings = new Map<number, Set<number>>();
  const sites = new Map<number, Set<number>>();
  const bySpace = new Map<number, number[]>();
  const storeyElevations = new Map<number, number>();
  const storeyHeights = new Map<number, number>();
  const elementToStorey = new Map<number, number>();

  populateMaps(projectSpatial, storeys, buildings, sites, bySpace, storeyElevations, elementToStorey);

  // Note: storeyHeights remains empty - uses on-demand property extraction

  const byStorey = elementLists(storeys);
  return {
    project: projectSpatial,
    byStorey,
    byBuilding: elementLists(buildings),
    bySite: elementLists(sites),
    bySpace,
    storeyElevations,
    storeyHeights,
    elementToStorey,
    // Helper methods
    getStoreyElements(storeyId: number): number[] {
      return byStorey.get(storeyId) || [];
    },
    getStoreyByElevation(z: number): number | null {
      // Canonical resolver (#1841). This used to always snap to the nearest
      // storey while the STEP parser path returned null beyond 1m, so an IFCX
      // model answered differently from the same building loaded as IFC4.
      return findStoreyByElevation(storeyElevations, z);
    },
    getContainingSpace(elementId: number): number | null {
      // Check if element is directly in a space
      for (const [spaceId, elements] of bySpace) {
        if (elements.includes(elementId)) {
          return spaceId;
        }
      }
      return null;
    },
    getPath(elementId: number): SpatialNode[] {
      const stack = [{ node: projectSpatial, childIndex: 0 }];
      while (stack.length > 0) {
        const top = stack[stack.length - 1];
        if (top.childIndex === 0 && (top.node.expressId === elementId || top.node.elements.includes(elementId))) {
          return stack.map((entry) => entry.node);
        }
        if (top.childIndex < top.node.children.length) {
          stack.push({ node: top.node.children[top.childIndex++], childIndex: 0 });
        } else {
          stack.pop();
        }
      }
      return [];
    },
  };
}

/**
 * Find the IfcProject node in composed nodes.
 */
function findProjectRoot(composed: Map<string, ComposedNode>): ComposedNode | null {
  for (const node of composed.values()) {
    if (ifcClassCode(node) === 'IfcProject') {
      return node;
    }
  }
  return null;
}

function createSpatialNode(
  node: ComposedNode,
  pathToId: Map<string, number>,
  incomingEdgeNames: ReadonlyMap<string, string[]>,
  siblingEdgeNames: ReadonlyMap<string, ReadonlySet<string>>,
): { node: ComposedNode; spatialNode: SpatialNode; nodeClass: string | undefined } {
  const nodeClass = ifcClassCode(node);
  const expressId = pathToId.get(node.path) ?? 0;
  const typeEnum = IfcTypeEnumFromString(nodeClass ?? '');

  // No source attribute means the spatial node genuinely has no Name —
  // stay '' rather than fabricating one from a slice of the internal IFCX
  // path (a plausible-looking short name no source data backs, which also
  // pre-empts treeDataBuilder.ts's own "Name absent" fallback to the type,
  // e.g. "IfcBuildingStorey", since that only fires on a falsy name).
  const name = nodeName(node, incomingEdgeNames.get(node.path) ?? [], siblingEdgeNames.get(node.path)) ?? '';
  // Keep LongName as a distinct descriptor (Name "01" / LongName "Main
  // Residence") so the hierarchy panel can show both (issue #1634); drop it when
  // it just duplicates the primary label.
  const rawLongName = node.attributes.get('bsi::ifc::prop::LongName');
  const longName =
    typeof rawLongName === 'string' && rawLongName.trim() && rawLongName.trim() !== name
      ? rawLongName.trim()
      : undefined;

  const spatialNode: SpatialNode = {
    expressId,
    type: typeEnum,
    name,
    longName,
    children: [],
    elements: [],
  };

  // Extract elevation for storeys
  if (nodeClass === 'IfcBuildingStorey') {
    const elevation = node.attributes.get('bsi::ifc::prop::Elevation');
    // Elevation is optional; without it the Z of the storey's own placement stands in, as the STEP builder's
    // `extractPlacementElevation` does, so the storey orders and levels the same whether the file says an
    // Elevation or not, and the same as the STEP export of the same model.
    spatialNode.elevation = typeof elevation === 'number' && Number.isFinite(elevation) ? elevation : localZ(node);
  }

  return { node, spatialNode, nodeClass };
}

/**
 * Collect spatial children listed directly under an IfcBuildingStorey so indirect
 * paths (e.g. storeyA -> zone -> room) never steal a room that has a direct storey parent.
 */
function findDirectStoreySpatialChildren(
  rootNode: ComposedNode,
  types: ReadonlyMap<string, string>,
): Set<string> {
  const direct = new Set<string>();
  const seen = new Set<string>([rootNode.path]);
  const queue: ComposedNode[] = [rootNode];
  for (let head = 0; head < queue.length; head++) {
    const node = queue[head];
    const isStorey = ifcClassCode(node) === 'IfcBuildingStorey';
    for (const child of node.children.values()) {
      if (types.has(child.path)) continue;
      const code = ifcClassCode(child);
      if (!code || !SPATIAL_TYPES.has(code)) continue;
      if (isStorey) direct.add(child.path);
      if (!seen.has(child.path)) {
        seen.add(child.path);
        queue.push(child);
      }
    }
  }
  return direct;
}

/**
 * Build a SpatialNode tree iteratively (BFS) from a root ComposedNode.
 * Each spatial node is claimed at most once (eliminating cycles and exponential DAGs),
 * with direct IfcBuildingStorey containment taking precedence over indirect nesting
 * regardless of sibling insertion order.
 */
function buildSpatialNode(
  rootNode: ComposedNode,
  pathToId: Map<string, number>,
  incomingEdgeNames: ReadonlyMap<string, string[]>,
  siblingEdgeNames: ReadonlyMap<string, ReadonlySet<string>>,
  types: ReadonlyMap<string, string>,
): SpatialNode {
  const directStoreyChildren = findDirectStoreySpatialChildren(rootNode, types);
  const root = createSpatialNode(rootNode, pathToId, incomingEdgeNames, siblingEdgeNames);
  const claimedSpatial = new Set<string>([rootNode.path]);
  const queue = [root];

  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    const elementIds = new Set<number>();
    const visitedElements = new Set<string>();
    const isStorey = current.nodeClass === 'IfcBuildingStorey';

    for (const child of current.node.children.values()) {
      if (types.has(child.path)) continue;
      const childCode = ifcClassCode(child);

      if (childCode && SPATIAL_TYPES.has(childCode)) {
        const childPath = child.path;
        if (claimedSpatial.has(childPath)) continue;
        if (!isStorey && directStoreyChildren.has(childPath)) continue;
        claimedSpatial.add(childPath);
        const childEntry = createSpatialNode(child, pathToId, incomingEdgeNames, siblingEdgeNames);
        current.spatialNode.children.push(childEntry.spatialNode);
        queue.push(childEntry);
      } else if (current.nodeClass === 'IfcSpace' && isSpaceBoundaryRelationshipClass(childCode)) {
        collectSpaceBoundaryElementIds(child, pathToId, elementIds);
      } else {
        collectElementIds(child, pathToId, elementIds, visitedElements, types);
        if (current.nodeClass === 'IfcSpace') collectSpaceBoundaryElementIds(child, pathToId, elementIds);
      }
    }

    current.spatialNode.elements = [...elementIds];
  }

  return root.spatialNode;
}

/**
 * Populate lookup maps by traversing the spatial hierarchy iteratively.
 */
function populateMaps(
  root: SpatialNode,
  byStorey: Map<number, Set<number>>,
  byBuilding: Map<number, Set<number>>,
  bySite: Map<number, Set<number>>,
  bySpace: Map<number, number[]>,
  storeyElevations: Map<number, number>,
  elementToStorey: Map<number, number>
): void {
  const stack: Array<{ node: SpatialNode; storey: number | null; building: number | null; site: number | null }> = [
    { node: root, storey: null, building: null, site: null },
  ];

  while (stack.length > 0) {
    const { node, storey: prevStorey, building: prevBuilding, site: prevSite } = stack.pop()!;
    let currentStorey = prevStorey;
    let currentBuilding = prevBuilding;
    let currentSite = prevSite;

    // Update current context based on node type
    if (node.type === IfcTypeEnum.IfcBuildingStorey) {
      currentStorey = node.expressId;
      if (node.elevation !== undefined) {
        storeyElevations.set(node.expressId, node.elevation);
      }
      byStorey.set(node.expressId, new Set());
      // The storey's spaces are child nodes, not elements it contains, so they would sit on no storey. The STEP
      // builder maps them to it all the same (a selected space must resolve its storey, and a room list
      // reads a room's level through it); IFCX does too.
      for (const child of node.children) {
        if (isSpaceLikeSpatialType(child.type)) elementToStorey.set(child.expressId, node.expressId);
      }
    } else if (node.type === IfcTypeEnum.IfcBuilding) {
      currentBuilding = node.expressId;
      byBuilding.set(node.expressId, new Set());
    } else if (node.type === IfcTypeEnum.IfcSite) {
      currentSite = node.expressId;
      bySite.set(node.expressId, new Set());
    } else if (node.type === IfcTypeEnum.IfcSpace) {
      // buildSpatialNode already deduplicated this room. Keep the lookup
      // independent of the tree's mutable elements array.
      bySpace.set(node.expressId, node.elements.slice());
    }

    // A space nested in another space is on the storey around them both (#14643).
    // A storey that lists it directly wins.
    if (currentStorey !== null && isSpaceLikeSpatialType(node.type) && !elementToStorey.has(node.expressId)) {
      elementToStorey.set(node.expressId, currentStorey);
    }

    const storey = currentStorey === null ? undefined : byStorey.get(currentStorey);
    const building = currentBuilding === null ? undefined : byBuilding.get(currentBuilding);
    const site = currentSite === null ? undefined : bySite.get(currentSite);
    for (const elementId of node.elements) {
      storey?.add(elementId);
      building?.add(elementId);
      site?.add(elementId);
      if (currentStorey !== null) elementToStorey.set(elementId, currentStorey);
    }

    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push({ node: node.children[i], storey: currentStorey, building: currentBuilding, site: currentSite });
    }
  }
}

/**
 * Create an empty hierarchy when no project is found.
 */
function createEmptyHierarchy(): SpatialHierarchy {
  const emptyProject: SpatialNode = {
    expressId: 0,
    type: IfcTypeEnum.IfcProject,
    name: 'Unknown Project',
    children: [],
    elements: [],
  };

  return {
    project: emptyProject,
    byStorey: new Map(),
    byBuilding: new Map(),
    bySite: new Map(),
    bySpace: new Map(),
    storeyElevations: new Map(),
    storeyHeights: new Map(),
    elementToStorey: new Map(),
    getStoreyElements: () => [],
    getStoreyByElevation: () => null,
    getContainingSpace: () => null,
    getPath: () => [],
  };
}

function collectElementIds(
  root: ComposedNode,
  pathToId: Map<string, number>,
  elementIds: Set<number>,
  visited: Set<string>,
  types: ReadonlyMap<string, string>,
): void {
  const stack: ComposedNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (visited.has(node.path) || types.has(node.path)) continue;
    visited.add(node.path);

    const code = ifcClassCode(node);
    if (code) {
      if (SPATIAL_TYPES.has(code) || isSpaceBoundaryRelationshipClass(code)) continue;
      const elementId = pathToId.get(node.path);
      if (elementId !== undefined) {
        elementIds.add(elementId);
      }
    }

    if (node.children.size > 0) {
      const children = [...node.children.values()];
      for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
    }
  }
}

function collectSpaceBoundaryElementIds(
  node: ComposedNode,
  pathToId: Map<string, number>,
  elementIds: Set<number>
): void {
  const boundary = node.attributes.get(ATTR.SPACE_BOUNDARY) as {
    relatedelement?: { ref?: string };
  } | undefined;
  const relatedElementPath = boundary?.relatedelement?.ref;
  if (!relatedElementPath) return;

  const elementId = pathToId.get(relatedElementPath);
  if (elementId !== undefined) {
    elementIds.add(elementId);
  }
}

function isSpaceBoundaryRelationshipClass(typeCode: string | undefined): boolean {
  return typeof typeCode === 'string' && typeCode.startsWith('IfcRelSpaceBoundary');
}

function elementLists(members: Map<number, Set<number>>): Map<number, number[]> {
  const lists = new Map<number, number[]>();
  for (const [id, elements] of members) lists.set(id, [...elements]);
  return lists;
}
