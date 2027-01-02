/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * SpatialHierarchy worker-transport serialization.
 *
 * SpatialHierarchy is a tree of plain objects + Maps + closures. We
 * serialize the tree + maps (no closures), then rebuild closures on the
 * receiving thread with the same algorithms desktop snapshot hydration uses.
 */

import {
  IfcTypeEnum,
  findStoreyByElevation,
  spatialLookups,
  spatialRoots,
  type SpatialHierarchy,
  type SpatialNode,
} from '@ifc-lite/data';
import { defineOnFirstRead, packIdPairs, unpackIdPairsOnce, type PackedIdPairs } from './packed-id-pairs.js';

interface SerializedSpatialNode {
  expressId: number;
  type: number;
  name: string;
  longName?: string;
  elevation?: number;
  children: SerializedSpatialNode[];
  elements: number[];
}

interface FlatSpatialNode {
  expressId: number;
  type: number;
  name: string;
  longName?: string;
  elevation?: number;
  parentIndex: number;
  elements: number[];
}

export interface SpatialHierarchyColumns {
  /** Legacy nested tree shape; `spatialHierarchyToColumns` emits flat `nodes` so deep trees survive structuredClone / postMessage. */
  project?: SerializedSpatialNode;
  /** Flat pre-order node table (the first project at index 0, each node linking to `parentIndex`; -1 starts a project). */
  nodes?: FlatSpatialNode[];
  byStorey: Array<[number, number[]]>;
  byBuilding: Array<[number, number[]]>;
  bySite: Array<[number, number[]]>;
  bySpace: Array<[number, number[]]>;
  storeyElevations: Array<[number, number]>;
  storeyHeights: Array<[number, number]>;
  elementToStorey: Array<[number, number]>;
  elementToContainer?: Array<[number, number]>;
  /** Stand in for `elementToStorey` / `elementToContainer`, which are then empty / absent. */
  packedElementToStorey?: PackedIdPairs;
  packedElementToContainer?: PackedIdPairs;
  ambiguousStorey?: number[]; // #4311
  reachableSpatialNodes?: number[]; // #4314
}

function flattenSpatialNodes(roots: readonly SpatialNode[]): FlatSpatialNode[] {
  const out: FlatSpatialNode[] = [];
  const stack: Array<{ node: SpatialNode; parentIndex: number }> = roots.map((node) => ({ node, parentIndex: -1 })).reverse();
  while (stack.length > 0) {
    const { node, parentIndex } = stack.pop()!;
    const index = out.length;
    out.push({
      expressId: node.expressId,
      type: node.type,
      name: node.name,
      longName: node.longName,
      elevation: node.elevation,
      parentIndex,
      elements: [...node.elements],
    });
    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push({ node: node.children[i], parentIndex: index });
    }
  }
  return out;
}

function unflattenSpatialNodes(flat: readonly FlatSpatialNode[]): SpatialNode[] {
  const roots: SpatialNode[] = [];
  const rebuilt = new Array<SpatialNode>(flat.length);
  for (let i = 0; i < flat.length; i++) {
    const entry = flat[i];
    const node: SpatialNode = {
      expressId: entry.expressId,
      type: entry.type as IfcTypeEnum,
      name: entry.name,
      longName: entry.longName,
      elevation: entry.elevation,
      children: [],
      elements: [...entry.elements],
    };
    rebuilt[i] = node;
    if (entry.parentIndex >= 0 && entry.parentIndex < i) {
      rebuilt[entry.parentIndex].children.push(node);
    } else if (i === 0 || entry.parentIndex < 0) {
      roots.push(node);
    }
  }
  return roots;
}

function deserializeSpatialNode(root: SerializedSpatialNode): SpatialNode {
  const copy = (node: SerializedSpatialNode): SpatialNode => ({
    expressId: node.expressId,
    type: node.type as IfcTypeEnum,
    name: node.name,
    longName: node.longName,
    elevation: node.elevation,
    children: [],
    elements: [...node.elements],
  });
  const outRoot = copy(root);
  const stack: Array<{ src: SerializedSpatialNode; dst: SpatialNode }> = [{ src: root, dst: outRoot }];
  while (stack.length > 0) {
    const { src, dst } = stack.pop()!;
    for (let i = 0; i < src.children.length; i++) {
      const child = src.children[i];
      const childDst = copy(child);
      dst.children.push(childDst);
      if (child.children.length > 0) stack.push({ src: child, dst: childDst });
    }
  }
  return outRoot;
}

/**
 * Convert a `SpatialHierarchy` (tree + lookup Maps + closures) into a cloneable payload.
 *
 * `packPairs` sends the two per-element maps as fresh typed columns, for a
 * receiver built with this package.
 */
export function spatialHierarchyToColumns(hierarchy: SpatialHierarchy, packPairs = false): SpatialHierarchyColumns {
  const packedElementToStorey = packPairs ? packIdPairs(hierarchy.elementToStorey) : undefined;
  const packedElementToContainer = packPairs && hierarchy.elementToContainer
    ? packIdPairs(hierarchy.elementToContainer)
    : undefined;
  return {
    nodes: flattenSpatialNodes(spatialRoots(hierarchy)),
    byStorey: [...hierarchy.byStorey.entries()].map(([id, els]) => [id, [...els]]),
    byBuilding: [...hierarchy.byBuilding.entries()].map(([id, els]) => [id, [...els]]),
    bySite: [...hierarchy.bySite.entries()].map(([id, els]) => [id, [...els]]),
    bySpace: [...hierarchy.bySpace.entries()].map(([id, els]) => [id, [...els]]),
    storeyElevations: [...hierarchy.storeyElevations.entries()],
    storeyHeights: [...hierarchy.storeyHeights.entries()],
    elementToStorey: packedElementToStorey ? [] : [...hierarchy.elementToStorey.entries()],
    ...(packedElementToStorey ? { packedElementToStorey } : {}),
    ...(packedElementToContainer ? { packedElementToContainer } : {}),
    elementToContainer: hierarchy.elementToContainer && !packedElementToContainer
      ? [...hierarchy.elementToContainer.entries()]
      : undefined,
    ambiguousStorey: hierarchy.ambiguousStorey ? [...hierarchy.ambiguousStorey] : undefined, // #4311
    reachableSpatialNodes: hierarchy.reachableSpatialNodes ? [...hierarchy.reachableSpatialNodes] : undefined, // #4314
  };
}

/**
 * Rebuild a `SpatialHierarchy` with live `Map`s and canonical lookup closures from serialized columns.
 */
export function spatialHierarchyFromColumns(columns: SpatialHierarchyColumns): SpatialHierarchy {
  const roots = columns.nodes && columns.nodes.length > 0
    ? unflattenSpatialNodes(columns.nodes)
    : [deserializeSpatialNode(columns.project!)];
  const [project, ...laterProjects] = roots;
  const byStorey = new Map<number, number[]>(columns.byStorey.map(([id, els]) => [id, [...els]]));
  const byBuilding = new Map<number, number[]>(columns.byBuilding.map(([id, els]) => [id, [...els]]));
  const bySite = new Map<number, number[]>(columns.bySite.map(([id, els]) => [id, [...els]]));
  const bySpace = new Map<number, number[]>(columns.bySpace.map(([id, els]) => [id, [...els]]));
  const storeyElevations = new Map<number, number>(columns.storeyElevations);
  const storeyHeights = new Map<number, number>(columns.storeyHeights);
  const elementToStorey = new Map<number, number>(columns.elementToStorey);
  // No closure below may name `columns` or a packed field: the hierarchy keeps them, and the columns with them.
  const packedStorey = columns.packedElementToStorey && unpackIdPairsOnce(columns.packedElementToStorey);
  const packedContainer = columns.packedElementToContainer && unpackIdPairsOnce(columns.packedElementToContainer);
  const container = columns.elementToContainer
    ? new Map<number, number>(columns.elementToContainer)
    : undefined;
  const ambiguousStorey = columns.ambiguousStorey ? new Set<number>(columns.ambiguousStorey) : undefined; // #4311
  const reachableSpatialNodes = columns.reachableSpatialNodes ? new Set<number>(columns.reachableSpatialNodes) : undefined; // #4314

  const hierarchy: SpatialHierarchy = {
    project,
    ...(laterProjects.length > 0 ? { laterProjects } : {}),
    byStorey,
    byBuilding,
    bySite,
    bySpace,
    storeyElevations,
    storeyHeights,
    elementToStorey,
    elementToContainer: container,
    ambiguousStorey, // #4311
    reachableSpatialNodes, // #4314

    getStoreyElements(storeyId: number): number[] {
      return byStorey.get(storeyId) ?? [];
    },
    getStoreyByElevation(z: number): number | null {
      // Canonical resolver (#1841). Rehydrating a store over the worker
      // transport used to drop the 1m tolerance that `SpatialHierarchyBuilder`
      // applies, so the SAME parse answered differently either side of the
      // worker boundary.
      return findStoreyByElevation(storeyElevations, z);
    },
    ...spatialLookups(roots, bySpace, packedContainer
      ? { get: (elementId) => packedContainer().get(elementId) }
      : container),
  };
  if (packedStorey) defineOnFirstRead(hierarchy, 'elementToStorey', packedStorey);
  if (packedContainer) defineOnFirstRead(hierarchy, 'elementToContainer', packedContainer);
  return hierarchy;
}
