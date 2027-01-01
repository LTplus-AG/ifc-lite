/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight (< 1 MiB) spatial hierarchy builder, binary OPFS codec
 * (`spatial_tree.bin`), and `@ifc-lite/data` `SpatialHierarchy` facade for
 * unbounded streaming IFC models (`IfcProject -> Site -> Building -> Storey`).
 *
 * Stores container nodes, aggregate edges, storey elevations, and per-storey
 * contained element counts without materializing 1.5B element ID arrays in RAM.
 */

import {
  findStoreyByElevation,
  IfcTypeEnum,
  IfcTypeEnumToString,
  spatialLookups,
  type SpatialHierarchy,
  type SpatialNode,
} from '@ifc-lite/data';

export const SPATIAL_PROJECT = 1;
export const SPATIAL_SITE = 2;
export const SPATIAL_BUILDING = 3;
export const SPATIAL_STOREY = 4;
export const SPATIAL_FACILITY = 5;
export const SPATIAL_FACILITY_PART = 6;

const MAX_SPATIAL_NODES = 16_384;
const MAX_SPATIAL_NAME_BYTES = 512 * 1024;
const MAX_AGGREGATE_EDGES = 65_536;
const MAX_STOREY_COUNT_ENTRIES = 65_536;
const SPATIAL_TREE_MAGIC = 0x53505432; // 'SPT2'
const SPATIAL_TREE_FLAG_TRUNCATED = 1;

export interface UnboundedSpatialNodeRecord {
  expressId: number;
  kind: number;
  elevation: number; // In file length units, also in spatial_tree.bin. NaN when absent.
  name: string;
  parentId: number; // 0 when root
  containedCount: number;
}

export interface UnboundedSpatialTreeData {
  nodes: UnboundedSpatialNodeRecord[];
  truncated?: boolean;
}

export function spatialMetadata(project: SpatialNode | null | undefined): Map<number, { name: string; type: string }> {
  const metadata = new Map<number, { name: string; type: string }>();
  const stack = project ? [project] : [];
  while (stack.length > 0) {
    const node = stack.pop()!;
    metadata.set(node.expressId >>> 0, { name: node.name, type: IfcTypeEnumToString(node.type) });
    for (const child of node.children) stack.push(child);
  }
  return metadata;
}

export interface UnboundedSpatialHierarchyFacade extends SpatialHierarchy {
  /** Per-storey (or spatial container) element counts without materializing element arrays. */
  containedCounts: Map<number, number>;
  /** True when the spatial tree hit a node/edge/storey cap during streaming scan. */
  truncated?: boolean;
}

/** Express ids of the file's projects, in the tree's order (by id, not by place in the file). */
export function projectIdsOf({ nodes }: UnboundedSpatialTreeData): number[] {
  return nodes.filter((node) => node.kind === SPATIAL_PROJECT).map((node) => node.expressId);
}

const KIND_TO_IFC_TYPE: Record<number, IfcTypeEnum> = {
  [SPATIAL_PROJECT]: IfcTypeEnum.IfcProject,
  [SPATIAL_SITE]: IfcTypeEnum.IfcSite,
  [SPATIAL_BUILDING]: IfcTypeEnum.IfcBuilding,
  [SPATIAL_STOREY]: IfcTypeEnum.IfcBuildingStorey,
  [SPATIAL_FACILITY]: IfcTypeEnum.IfcFacility,
  [SPATIAL_FACILITY_PART]: IfcTypeEnum.IfcFacilityPart,
};

const KIND_DEFAULT_NAME: Record<number, string> = {
  [SPATIAL_PROJECT]: 'Project',
  [SPATIAL_SITE]: 'Site',
  [SPATIAL_BUILDING]: 'Building',
  [SPATIAL_STOREY]: 'Storey',
  [SPATIAL_FACILITY]: 'Facility',
  [SPATIAL_FACILITY_PART]: 'Facility Part',
};

export class UnboundedSpatialTreeBuilder {
  private readonly nodesById = new Map<number, UnboundedSpatialNodeRecord>();
  private readonly rawEdges: Array<[number, number]> = [];
  private readonly containedCounts = new Map<number, number>();
  private nameBytes = 0;
  private truncated = false;

  get isTruncated(): boolean { return this.truncated; }

  addNodes(
    ids: Uint32Array,
    kinds: Uint8Array,
    elevations: Float64Array,
    names: readonly string[],
  ): void {
    const n = Math.min(ids.length, kinds.length, elevations.length, names.length);
    for (let i = 0; i < n; i++) {
      const expressId = ids[i]! >>> 0;
      const kind = kinds[i]!;
      if (expressId === 0 || !(kind in KIND_TO_IFC_TYPE) || this.nodesById.has(expressId)) continue;
      if (this.nodesById.size >= MAX_SPATIAL_NODES) {
        this.truncated = true;
        break;
      }
      let name = names[i] ?? '';
      const utf8Len = name.length * 3; // conservative upper bound in O(1)
      if (this.nameBytes + utf8Len > MAX_SPATIAL_NAME_BYTES) {
        name = '';
      } else {
        this.nameBytes += utf8Len;
      }
      this.nodesById.set(expressId, {
        expressId,
        kind,
        elevation: elevations[i]!,
        name,
        parentId: 0,
        containedCount: 0,
      });
    }
  }

  addAggregateEdges(parents: Uint32Array, children: Uint32Array): void {
    const n = Math.min(parents.length, children.length);
    for (let i = 0; i < n; i++) {
      const p = parents[i]! >>> 0;
      const c = children[i]! >>> 0;
      if (p > 0 && c > 0 && p !== c) {
        if (this.rawEdges.length >= MAX_AGGREGATE_EDGES) { this.truncated = true; break; }
        this.rawEdges.push([p, c]);
      }
    }
  }

  addStoreyCounts(storeyIds: Uint32Array, counts: Uint32Array): void {
    const n = Math.min(storeyIds.length, counts.length);
    for (let i = 0; i < n; i++) {
      const sid = storeyIds[i]! >>> 0;
      const cnt = counts[i]! >>> 0;
      if (sid > 0 && cnt > 0) {
        if (!this.containedCounts.has(sid) && this.containedCounts.size >= MAX_STOREY_COUNT_ENTRIES) {
          this.truncated = true;
          continue;
        }
        this.containedCounts.set(sid, (this.containedCounts.get(sid) ?? 0) + cnt);
      }
    }
  }

  finalize(): UnboundedSpatialTreeData {
    // Attach parent links only between known spatial nodes, breaking any cycles cleanly.
    for (const [parentId, childId] of this.rawEdges) {
      const child = this.nodesById.get(childId);
      if (!child || child.parentId !== 0 || !this.nodesById.has(parentId)) continue;
      // Walk ancestors of parentId to root; reject edge if cycle found or hop limit leaves acyclicity unverified.
      let cur = parentId;
      let cycle = false;
      for (let hops = 0; hops < 64 && cur !== 0; hops++) {
        if (cur === childId) { cycle = true; break; }
        cur = this.nodesById.get(cur)?.parentId ?? 0;
      }
      if (!cycle && cur === 0) child.parentId = parentId;
    }
    const nodes: UnboundedSpatialNodeRecord[] = [];
    for (const rec of this.nodesById.values()) {
      nodes.push({
        ...rec,
        containedCount: this.containedCounts.get(rec.expressId) ?? 0,
      });
    }
    nodes.sort((a, b) => (a.kind - b.kind) || (a.expressId - b.expressId));
    return this.truncated ? { nodes, truncated: true } : { nodes };
  }
}

export function serializeSpatialTree(data: UnboundedSpatialTreeData): ArrayBuffer {
  const enc = new TextEncoder();
  const encodedNames = data.nodes.map((n) => enc.encode(n.name));
  let totalBytes = 12; // magic + count + flags
  for (let i = 0; i < data.nodes.length; i++) {
    totalBytes += 28 + encodedNames[i]!.byteLength; // id(4)+parent(4)+kind(4)+count(4)+elev(8)+nameLen(4)
  }
  const buf = new ArrayBuffer(totalBytes);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  dv.setUint32(0, SPATIAL_TREE_MAGIC, true);
  dv.setUint32(4, data.nodes.length >>> 0, true);
  dv.setUint32(8, data.truncated ? SPATIAL_TREE_FLAG_TRUNCATED : 0, true);
  let off = 12;
  for (let i = 0; i < data.nodes.length; i++) {
    const rec = data.nodes[i]!;
    const nameBytes = encodedNames[i]!;
    dv.setUint32(off, rec.expressId >>> 0, true); off += 4;
    dv.setUint32(off, rec.parentId >>> 0, true); off += 4;
    dv.setUint32(off, rec.kind >>> 0, true); off += 4;
    dv.setUint32(off, rec.containedCount >>> 0, true); off += 4;
    dv.setFloat64(off, rec.elevation, true); off += 8;
    dv.setUint32(off, nameBytes.byteLength >>> 0, true); off += 4;
    u8.set(nameBytes, off); off += nameBytes.byteLength;
  }
  return buf;
}

export function deserializeSpatialTree(buf: ArrayBuffer): UnboundedSpatialTreeData | null {
  if (buf.byteLength < 12) return null;
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== SPATIAL_TREE_MAGIC) return null;
  const count = dv.getUint32(4, true);
  const flags = dv.getUint32(8, true);
  if (count > MAX_SPATIAL_NODES || 12 + count * 28 > buf.byteLength) return null;
  const dec = new TextDecoder();
  const nodes: UnboundedSpatialNodeRecord[] = new Array(count);
  let off = 12;
  let totalNameBytes = 0;
  for (let i = 0; i < count; i++) {
    if (off + 28 > buf.byteLength) return null;
    const expressId = dv.getUint32(off, true); off += 4;
    const parentId = dv.getUint32(off, true); off += 4;
    const kind = dv.getUint32(off, true); off += 4;
    const containedCount = dv.getUint32(off, true); off += 4;
    const elevation = dv.getFloat64(off, true); off += 8;
    const nameLen = dv.getUint32(off, true); off += 4;
    if (totalNameBytes + nameLen > MAX_SPATIAL_NAME_BYTES || off + nameLen > buf.byteLength) return null;
    totalNameBytes += nameLen;
    const name = dec.decode(new Uint8Array(buf, off, nameLen));
    off += nameLen;
    nodes[i] = { expressId, parentId, kind, containedCount, elevation, name };
  }
  return (flags & SPATIAL_TREE_FLAG_TRUNCATED) !== 0 ? { nodes, truncated: true } : { nodes };
}

/**
 * Every hierarchy consumer reads storey elevations in metres. This is the only
 * place that applies `lengthScale` (metres per file unit): cold scans and saved
 * trees both arrive here with the file's own values, which are in the unit of the
 * storey's own project (#14634).
 */
export function buildSpatialHierarchyFacade(
  data: UnboundedSpatialTreeData,
  lengthScale: number | ((expressId: number) => number),
  fallbackProjectName = 'Model',
): UnboundedSpatialHierarchyFacade {
  const nodeMap = new Map<number, SpatialNode>();
  const byStorey = new Map<number, number[]>();
  const byBuilding = new Map<number, number[]>();
  const bySite = new Map<number, number[]>();
  const bySpace = new Map<number, number[]>();
  const storeyElevations = new Map<number, number>();
  const storeyHeights = new Map<number, number>();
  const elementToStorey = new Map<number, number>();
  const containedCounts = new Map<number, number>();

  let project: SpatialNode | null = null;
  for (const rec of data.nodes) {
    const type = KIND_TO_IFC_TYPE[rec.kind] ?? IfcTypeEnum.IfcBuildingStorey;
    const elevation = rec.elevation * (typeof lengthScale === 'number' ? lengthScale : lengthScale(rec.expressId));
    const node: SpatialNode = {
      expressId: rec.expressId,
      type,
      name: rec.name || KIND_DEFAULT_NAME[rec.kind] || `Entity #${rec.expressId}`,
      ...(Number.isFinite(elevation) ? { elevation } : {}),
      children: [],
      elements: [],
    };
    nodeMap.set(rec.expressId, node);
    if (rec.containedCount > 0) containedCounts.set(rec.expressId, rec.containedCount);
    if (rec.kind === SPATIAL_PROJECT && !project) project = node;
    else if (rec.kind === SPATIAL_SITE) bySite.set(rec.expressId, []);
    else if (rec.kind === SPATIAL_BUILDING) byBuilding.set(rec.expressId, []);
    else if (rec.kind === SPATIAL_STOREY) {
      byStorey.set(rec.expressId, []);
      if (Number.isFinite(elevation)) storeyElevations.set(rec.expressId, elevation);
    }
  }

  if (!project) {
    project = { expressId: 0, type: IfcTypeEnum.IfcProject, name: fallbackProjectName, children: [], elements: [] };
  }
  const attached = new Set<number>([project.expressId]);
  for (const rec of data.nodes) {
    if (rec.expressId === project.expressId) continue;
    const node = nodeMap.get(rec.expressId);
    if (!node) continue;
    const parent = rec.parentId !== 0 ? nodeMap.get(rec.parentId) : undefined;
    if (parent && parent !== node) {
      parent.children.push(node);
      attached.add(rec.expressId);
    }
  }
  for (const rec of data.nodes) {
    if (!attached.has(rec.expressId)) {
      const node = nodeMap.get(rec.expressId);
      if (node) project.children.push(node);
    }
  }

  // Sort storeys by elevation ascending and compute floor-to-floor heights.
  const sortedStoreys = [...storeyElevations.entries()].sort((a, b) => a[1] - b[1]);
  for (let i = 0; i + 1 < sortedStoreys.length; i++) {
    const delta = sortedStoreys[i + 1]![1] - sortedStoreys[i]![1];
    if (delta > 0) storeyHeights.set(sortedStoreys[i]![0], delta);
  }

  const reachableSpatialNodes = new Set<number>();
  const walk = (n: SpatialNode) => {
    if (reachableSpatialNodes.has(n.expressId)) return;
    reachableSpatialNodes.add(n.expressId);
    for (const c of n.children) walk(c);
  };
  walk(project);

  return {
    project,
    byStorey,
    byBuilding,
    bySite,
    bySpace,
    storeyElevations,
    storeyHeights,
    elementToStorey,
    reachableSpatialNodes,
    containedCounts,
    ...(data.truncated ? { truncated: true } : {}),
    getStoreyElements: (storeyId) => byStorey.get(storeyId) ?? [],
    getStoreyByElevation: (z) => findStoreyByElevation(storeyElevations, z),
    ...spatialLookups(project, bySpace),
  };
}
