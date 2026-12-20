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
  type SpatialHierarchy,
  type SpatialNode,
} from '@ifc-lite/data';

interface SerializedSpatialNode {
  expressId: number;
  type: number;
  name: string;
  longName?: string;
  elevation?: number;
  children: SerializedSpatialNode[];
  elements: number[];
}

export interface SpatialHierarchyColumns {
  project: SerializedSpatialNode;
  byStorey: Array<[number, number[]]>;
  byBuilding: Array<[number, number[]]>;
  bySite: Array<[number, number[]]>;
  bySpace: Array<[number, number[]]>;
  storeyElevations: Array<[number, number]>;
  storeyHeights: Array<[number, number]>;
  elementToStorey: Array<[number, number]>;
  elementToContainer?: Array<[number, number]>;
  ambiguousStorey?: number[]; // #4311
  reachableSpatialNodes?: number[]; // #4314
}

function serializeSpatialNode(node: SpatialNode): SerializedSpatialNode {
  return {
    expressId: node.expressId,
    type: node.type,
    name: node.name,
    longName: node.longName,
    elevation: node.elevation,
    children: node.children.map(serializeSpatialNode),
    elements: [...node.elements],
  };
}

function deserializeSpatialNode(node: SerializedSpatialNode): SpatialNode {
  return {
    expressId: node.expressId,
    type: node.type as IfcTypeEnum,
    name: node.name,
    longName: node.longName,
    elevation: node.elevation,
    children: node.children.map(deserializeSpatialNode),
    elements: [...node.elements],
  };
}

/**
 * Convert a `SpatialHierarchy` (tree + lookup Maps + closures) into a cloneable payload.
 */
export function spatialHierarchyToColumns(hierarchy: SpatialHierarchy): SpatialHierarchyColumns {
  return {
    project: serializeSpatialNode(hierarchy.project),
    byStorey: [...hierarchy.byStorey.entries()].map(([id, els]) => [id, [...els]]),
    byBuilding: [...hierarchy.byBuilding.entries()].map(([id, els]) => [id, [...els]]),
    bySite: [...hierarchy.bySite.entries()].map(([id, els]) => [id, [...els]]),
    bySpace: [...hierarchy.bySpace.entries()].map(([id, els]) => [id, [...els]]),
    storeyElevations: [...hierarchy.storeyElevations.entries()],
    storeyHeights: [...hierarchy.storeyHeights.entries()],
    elementToStorey: [...hierarchy.elementToStorey.entries()],
    elementToContainer: hierarchy.elementToContainer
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
  const project = deserializeSpatialNode(columns.project);
  const byStorey = new Map<number, number[]>(columns.byStorey.map(([id, els]) => [id, [...els]]));
  const byBuilding = new Map<number, number[]>(columns.byBuilding.map(([id, els]) => [id, [...els]]));
  const bySite = new Map<number, number[]>(columns.bySite.map(([id, els]) => [id, [...els]]));
  const bySpace = new Map<number, number[]>(columns.bySpace.map(([id, els]) => [id, [...els]]));
  const storeyElevations = new Map<number, number>(columns.storeyElevations);
  const storeyHeights = new Map<number, number>(columns.storeyHeights);
  const elementToStorey = new Map<number, number>(columns.elementToStorey);
  const elementToContainer = columns.elementToContainer
    ? new Map<number, number>(columns.elementToContainer)
    : undefined;
  const ambiguousStorey = columns.ambiguousStorey ? new Set<number>(columns.ambiguousStorey) : undefined; // #4311
  const reachableSpatialNodes = columns.reachableSpatialNodes ? new Set<number>(columns.reachableSpatialNodes) : undefined; // #4314

  return {
    project,
    byStorey,
    byBuilding,
    bySite,
    bySpace,
    storeyElevations,
    storeyHeights,
    elementToStorey,
    elementToContainer,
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
    ...spatialLookups(project, bySpace, elementToContainer),
  };
}
