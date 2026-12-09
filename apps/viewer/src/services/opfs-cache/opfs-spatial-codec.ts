/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compact binary serialization for `SpatialHierarchy` in OPFS `meta.bin`.
 * Preserves the exact spatial tree, storey elevations, storey heights,
 * element-to-storey/container lookup maps, ambiguity sets, and reachability
 * sets so re-open restores the hierarchy in ~1-2 ms with zero source re-scan.
 */

import {
  findStoreyByElevation,
  spatialLookups,
  type IfcTypeEnum,
  type SpatialHierarchy,
  type SpatialNode,
} from '@ifc-lite/data';
import { PayloadPacker, validPayloadRef, type PayloadRef } from './opfs-format.js';

export interface SerializedSpatialNode {
  expressId: number;
  type: IfcTypeEnum;
  name: string;
  longName?: string;
  elevation?: number;
  elStart: number;
  elCount: number;
  children: SerializedSpatialNode[];
}

export interface SerializedIdListMap {
  keys: number[];
  starts: number[];
  counts: number[];
  values: PayloadRef;
}

export interface SerializedSpatialHierarchy {
  project: SerializedSpatialNode;
  nodeElements: PayloadRef;
  byStorey: SerializedIdListMap;
  byBuilding: SerializedIdListMap;
  bySite: SerializedIdListMap;
  bySpace: SerializedIdListMap;
  storeyElevations: Array<[number, number]>;
  storeyHeights: Array<[number, number]>;
  elementToStoreyKeys: PayloadRef;
  elementToStoreyVals: PayloadRef;
  elementToContainerKeys?: PayloadRef;
  elementToContainerVals?: PayloadRef;
  ambiguousStorey?: PayloadRef;
  reachableSpatialNodes?: PayloadRef;
}

function packIdListMap(packer: PayloadPacker, map: Map<number, number[]>): SerializedIdListMap {
  const keys: number[] = [];
  const starts: number[] = [];
  const counts: number[] = [];
  let total = 0;
  for (const list of map.values()) total += list.length;
  const flat = new Uint32Array(total);
  let pos = 0;
  for (const [k, list] of map) {
    keys.push(k);
    starts.push(pos);
    counts.push(list.length);
    for (let i = 0; i < list.length; i++) flat[pos++] = list[i];
  }
  return { keys, starts, counts, values: packer.place(flat) };
}

function unpackIdListMap(
  buffer: ArrayBuffer,
  payloadStart: number,
  payloadBytes: number,
  meta: SerializedIdListMap,
): Map<number, number[]> | null {
  if (!meta || !Array.isArray(meta.keys) || !Array.isArray(meta.starts) || !Array.isArray(meta.counts)) return null;
  if (meta.keys.length !== meta.starts.length || meta.keys.length !== meta.counts.length) return null;
  if (!validPayloadRef(meta.values, payloadBytes, 4)) return null;
  const flat = new Uint32Array(buffer, payloadStart + meta.values[0], meta.values[1] / 4);
  const map = new Map<number, number[]>();
  for (let i = 0; i < meta.keys.length; i++) {
    const start = meta.starts[i];
    const count = meta.counts[i];
    if (start < 0 || count < 0 || start + count > flat.length) return null;
    map.set(meta.keys[i], Array.from(flat.subarray(start, start + count)));
  }
  return map;
}

function packIntMap(packer: PayloadPacker, map: Map<number, number>): [PayloadRef, PayloadRef] {
  const keys = new Uint32Array(map.size);
  const vals = new Uint32Array(map.size);
  let i = 0;
  for (const [k, v] of map) { keys[i] = k; vals[i] = v; i++; }
  return [packer.place(keys), packer.place(vals)];
}

function unpackIntMap(
  buffer: ArrayBuffer,
  payloadStart: number,
  payloadBytes: number,
  kRef: PayloadRef,
  vRef: PayloadRef,
): Map<number, number> | null {
  if (!validPayloadRef(kRef, payloadBytes, 4) || !validPayloadRef(vRef, payloadBytes, 4) || kRef[1] !== vRef[1]) return null;
  const keys = new Uint32Array(buffer, payloadStart + kRef[0], kRef[1] / 4);
  const vals = new Uint32Array(buffer, payloadStart + vRef[0], vRef[1] / 4);
  const map = new Map<number, number>();
  for (let i = 0; i < keys.length; i++) map.set(keys[i], vals[i]);
  return map;
}

/** Pack a complete `SpatialHierarchy` into aligned payloads + JSON skeleton. */
export function packSpatialHierarchy(packer: PayloadPacker, sh: SpatialHierarchy): SerializedSpatialHierarchy {
  const allElements: number[] = [];
  const encodeNode = (node: SpatialNode): SerializedSpatialNode => {
    const elStart = allElements.length;
    for (let i = 0; i < node.elements.length; i++) allElements.push(node.elements[i]);
    return {
      expressId: node.expressId,
      type: node.type,
      name: node.name,
      ...(node.longName !== undefined ? { longName: node.longName } : {}),
      ...(node.elevation !== undefined ? { elevation: node.elevation } : {}),
      elStart,
      elCount: node.elements.length,
      children: node.children.map(encodeNode),
    };
  };
  const project = encodeNode(sh.project);
  const nodeElements = packer.place(Uint32Array.from(allElements));
  const [elementToStoreyKeys, elementToStoreyVals] = packIntMap(packer, sh.elementToStorey);
  const containerPair = sh.elementToContainer ? packIntMap(packer, sh.elementToContainer) : null;
  return {
    project,
    nodeElements,
    byStorey: packIdListMap(packer, sh.byStorey),
    byBuilding: packIdListMap(packer, sh.byBuilding),
    bySite: packIdListMap(packer, sh.bySite),
    bySpace: packIdListMap(packer, sh.bySpace),
    storeyElevations: Array.from(sh.storeyElevations.entries()),
    storeyHeights: Array.from(sh.storeyHeights.entries()),
    elementToStoreyKeys,
    elementToStoreyVals,
    ...(containerPair ? { elementToContainerKeys: containerPair[0], elementToContainerVals: containerPair[1] } : {}),
    ...(sh.ambiguousStorey && sh.ambiguousStorey.size > 0 ? { ambiguousStorey: packer.place(Uint32Array.from(sh.ambiguousStorey)) } : {}),
    ...(sh.reachableSpatialNodes && sh.reachableSpatialNodes.size > 0 ? { reachableSpatialNodes: packer.place(Uint32Array.from(sh.reachableSpatialNodes)) } : {}),
  };
}

/** Reconstruct a live `SpatialHierarchy` from aligned payloads without source scanning. */
export function unpackSpatialHierarchy(
  buffer: ArrayBuffer,
  payloadStart: number,
  payloadBytes: number,
  meta: SerializedSpatialHierarchy,
): SpatialHierarchy | null {
  if (!validPayloadRef(meta.nodeElements, payloadBytes, 4)) return null;
  const flatEls = new Uint32Array(buffer, payloadStart + meta.nodeElements[0], meta.nodeElements[1] / 4);
  let bad = false;
  const decodeNode = (n: SerializedSpatialNode): SpatialNode => {
    if (n.elStart < 0 || n.elCount < 0 || n.elStart + n.elCount > flatEls.length) {
      bad = true;
      return { expressId: 0, type: 0 as IfcTypeEnum, name: '', children: [], elements: [] };
    }
    return {
      expressId: n.expressId,
      type: n.type,
      name: n.name,
      ...(n.longName !== undefined ? { longName: n.longName } : {}),
      ...(n.elevation !== undefined ? { elevation: n.elevation } : {}),
      elements: Array.from(flatEls.subarray(n.elStart, n.elStart + n.elCount)),
      children: n.children.map(decodeNode),
    };
  };
  const project = decodeNode(meta.project);
  if (bad) return null;
  const byStorey = unpackIdListMap(buffer, payloadStart, payloadBytes, meta.byStorey);
  const byBuilding = unpackIdListMap(buffer, payloadStart, payloadBytes, meta.byBuilding);
  const bySite = unpackIdListMap(buffer, payloadStart, payloadBytes, meta.bySite);
  const bySpace = unpackIdListMap(buffer, payloadStart, payloadBytes, meta.bySpace);
  const elementToStorey = unpackIntMap(buffer, payloadStart, payloadBytes, meta.elementToStoreyKeys, meta.elementToStoreyVals);
  if (!byStorey || !byBuilding || !bySite || !bySpace || !elementToStorey) return null;
  const elementToContainer = meta.elementToContainerKeys && meta.elementToContainerVals
    ? unpackIntMap(buffer, payloadStart, payloadBytes, meta.elementToContainerKeys, meta.elementToContainerVals)
    : undefined;
  if (elementToContainer === null) return null;
  const storeyElevations = new Map<number, number>(meta.storeyElevations);
  const storeyHeights = new Map<number, number>(meta.storeyHeights);
  let ambiguousStorey: Set<number> | undefined;
  if (meta.ambiguousStorey) {
    if (!validPayloadRef(meta.ambiguousStorey, payloadBytes, 4)) return null;
    ambiguousStorey = new Set(new Uint32Array(buffer, payloadStart + meta.ambiguousStorey[0], meta.ambiguousStorey[1] / 4));
  }
  let reachableSpatialNodes: Set<number> | undefined;
  if (meta.reachableSpatialNodes) {
    if (!validPayloadRef(meta.reachableSpatialNodes, payloadBytes, 4)) return null;
    reachableSpatialNodes = new Set(new Uint32Array(buffer, payloadStart + meta.reachableSpatialNodes[0], meta.reachableSpatialNodes[1] / 4));
  }
  return {
    project,
    byStorey,
    byBuilding,
    bySite,
    bySpace,
    storeyElevations,
    storeyHeights,
    elementToStorey,
    ...(elementToContainer ? { elementToContainer } : {}),
    ...(ambiguousStorey ? { ambiguousStorey } : {}),
    ...(reachableSpatialNodes ? { reachableSpatialNodes } : {}),
    getStoreyElements: (storeyId) => byStorey.get(storeyId) ?? [],
    getStoreyByElevation: (z) => findStoreyByElevation(storeyElevations, z),
    ...spatialLookups(project, bySpace, elementToContainer),
  };
}
