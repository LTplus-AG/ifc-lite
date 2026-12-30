/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Zero-copy metadata helpers for the OPFS snapshot codec:
 * - Sorted-CSR `RelationshipEdges` (binary search over typed arrays, lazy Map getters)
 * - Lazy `EntityIndex.byType` Map proxy (defers grouping millions of ids until needed)
 */

import {
  binarySearchU32,
  relationshipGraphFromEdges,
  StringTable,
  type Edge,
  type RelationshipEdges,
  type RelationshipGraph,
  type RelationshipType,
} from '@ifc-lite/data';
import { PayloadPacker, validPayloadRef, type PayloadRef } from './opfs-format.js';

export interface SerializedCsrDirection {
  nodeIds: PayloadRef;
  nodeOffsets: PayloadRef;
  nodeCounts: PayloadRef;
  edgeTargets: PayloadRef;
  edgeTypes: PayloadRef;
  edgeRelIds: PayloadRef;
  shadowedEdgeIndex?: PayloadRef;
  shadowedGroupOffsets?: PayloadRef;
  shadowedRelIds?: PayloadRef;
}

/** Pack one direction of a `RelationshipGraph` as sorted parallel typed arrays for O(log N) lookup. */
export function packCsrDirection(packer: PayloadPacker, edges: RelationshipEdges): SerializedCsrDirection {
  const n = edges.offsets.size;
  const pairs: Array<[number, number, number]> = new Array(n);
  let idx = 0;
  for (const [id, offset] of edges.offsets) {
    pairs[idx++] = [id, offset, edges.counts.get(id) ?? 0];
  }
  pairs.sort((a, b) => a[0] - b[0]);
  const nodeIds = new Uint32Array(n);
  const nodeOffsets = new Uint32Array(n);
  const nodeCounts = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    nodeIds[i] = pairs[i][0];
    nodeOffsets[i] = pairs[i][1];
    nodeCounts[i] = pairs[i][2];
  }
  const res: SerializedCsrDirection = {
    nodeIds: packer.place(nodeIds),
    nodeOffsets: packer.place(nodeOffsets),
    nodeCounts: packer.place(nodeCounts),
    edgeTargets: packer.place(edges.edgeTargets),
    edgeTypes: packer.place(edges.edgeTypes),
    edgeRelIds: packer.place(edges.edgeRelIds),
  };
  if (edges.shadowedEdgeIndex && edges.shadowedGroupOffsets && edges.shadowedRelIds && edges.shadowedEdgeIndex.length > 0) {
    res.shadowedEdgeIndex = packer.place(edges.shadowedEdgeIndex);
    res.shadowedGroupOffsets = packer.place(edges.shadowedGroupOffsets);
    res.shadowedRelIds = packer.place(edges.shadowedRelIds);
  }
  return res;
}

/** Reconstruct one zero-copy `RelationshipEdges` backed by binary search (lazy `.offsets`/`.counts` Maps). */
export function unpackCsrDirection(
  buffer: ArrayBuffer,
  payloadStart: number,
  payloadBytes: number,
  meta: SerializedCsrDirection,
): RelationshipEdges | null {
  if (
    !validPayloadRef(meta.nodeIds, payloadBytes, 4)
    || !validPayloadRef(meta.nodeOffsets, payloadBytes, 4)
    || !validPayloadRef(meta.nodeCounts, payloadBytes, 4)
    || !validPayloadRef(meta.edgeTargets, payloadBytes, 4)
    || !validPayloadRef(meta.edgeTypes, payloadBytes, 2)
    || !validPayloadRef(meta.edgeRelIds, payloadBytes, 4)
  ) return null;
  const u32 = (r: PayloadRef) => new Uint32Array(buffer, payloadStart + r[0], r[1] / 4);
  const u16 = (r: PayloadRef) => new Uint16Array(buffer, payloadStart + r[0], r[1] / 2);
  const nodeIds = u32(meta.nodeIds);
  const nodeOffsets = u32(meta.nodeOffsets);
  const nodeCounts = u32(meta.nodeCounts);
  const edgeTargets = u32(meta.edgeTargets);
  const edgeTypes = u16(meta.edgeTypes);
  const edgeRelIds = u32(meta.edgeRelIds);
  if (nodeIds.length !== nodeOffsets.length || nodeIds.length !== nodeCounts.length) return null;
  if (edgeTargets.length !== edgeTypes.length || edgeTargets.length !== edgeRelIds.length) return null;

  let shadowedEdgeIndex: Uint32Array | undefined;
  let shadowedGroupOffsets: Uint32Array | undefined;
  let shadowedRelIds: Uint32Array | undefined;
  if (meta.shadowedEdgeIndex || meta.shadowedGroupOffsets || meta.shadowedRelIds) {
    if (
      !validPayloadRef(meta.shadowedEdgeIndex, payloadBytes, 4)
      || !validPayloadRef(meta.shadowedGroupOffsets, payloadBytes, 4)
      || !validPayloadRef(meta.shadowedRelIds, payloadBytes, 4)
    ) return null;
    shadowedEdgeIndex = u32(meta.shadowedEdgeIndex);
    shadowedGroupOffsets = u32(meta.shadowedGroupOffsets);
    shadowedRelIds = u32(meta.shadowedRelIds);
  }

  let offsetsMap: Map<number, number> | null = null;
  let countsMap: Map<number, number> | null = null;
  const ensureMaps = () => {
    if (offsetsMap && countsMap) return;
    offsetsMap = new Map<number, number>();
    countsMap = new Map<number, number>();
    for (let i = 0; i < nodeIds.length; i++) {
      offsetsMap.set(nodeIds[i], nodeOffsets[i]);
      countsMap.set(nodeIds[i], nodeCounts[i]);
    }
  };

  const edges: RelationshipEdges = {
    get offsets() { ensureMaps(); return offsetsMap!; },
    get counts() { ensureMaps(); return countsMap!; },
    edgeTargets,
    edgeTypes,
    edgeRelIds,
    getEdges(entityId: number, type?: RelationshipType): Edge[] {
      const idx = binarySearchU32(nodeIds, entityId);
      if (idx === -1) return [];
      const o = nodeOffsets[idx];
      const end = o + nodeCounts[idx];
      const out: Edge[] = [];
      for (let i = o; i < end; i++) {
        if (type === undefined || edgeTypes[i] === type) {
          const edge: Edge = { target: edgeTargets[i], type: edgeTypes[i], relationshipId: edgeRelIds[i] };
          if (shadowedEdgeIndex && shadowedGroupOffsets && shadowedRelIds) {
            const g = binarySearchU32(shadowedEdgeIndex, i);
            if (g !== -1) {
              edge.shadowedRelationshipIds = Array.from(shadowedRelIds.subarray(shadowedGroupOffsets[g], shadowedGroupOffsets[g + 1]));
            }
          }
          out.push(edge);
        }
      }
      return out;
    },
    getTargets(entityId: number, type?: RelationshipType): number[] {
      const idx = binarySearchU32(nodeIds, entityId);
      if (idx === -1) return [];
      const start = nodeOffsets[idx];
      const end = start + nodeCounts[idx];
      const out: number[] = [];
      for (let i = start; i < end; i++) {
        if (type === undefined || edgeTypes[i] === type) out.push(edgeTargets[i]);
      }
      return out;
    },
    hasAnyEdges(entityId: number): boolean {
      return binarySearchU32(nodeIds, entityId) !== -1;
    },
  };
  if (shadowedEdgeIndex) {
    Object.assign(edges, { shadowedEdgeIndex, shadowedGroupOffsets, shadowedRelIds });
  }
  return edges;
}

export function unpackSortedRelationshipGraph(
  buffer: ArrayBuffer,
  payloadStart: number,
  payloadBytes: number,
  forwardMeta: SerializedCsrDirection,
  inverseMeta: SerializedCsrDirection,
): RelationshipGraph | null {
  const forward = unpackCsrDirection(buffer, payloadStart, payloadBytes, forwardMeta);
  const inverse = unpackCsrDirection(buffer, payloadStart, payloadBytes, inverseMeta);
  if (!forward || !inverse) return null;
  return relationshipGraphFromEdges(forward, inverse);
}

// Each snapshot string stores literal text, including a leading U+FEFF.
const utf8Decoder = new TextDecoder('utf-8', { ignoreBOM: true });

function decodeUtf8Fast(data: Uint8Array, start: number, end: number): string {
  const len = end - start;
  if (len <= 0) return '';
  let out = '';
  for (let i = start; i < end; i++) {
    const b = data[i];
    if (b >= 128) return utf8Decoder.decode(data.subarray(start, end));
    out += String.fromCharCode(b);
  }
  return out;
}

/**
 * Lazy UTF-8 `StringTable` subclass with a pure-ASCII fast path (avoids per-call
 * `TextDecoder` FFI overhead while keeping 0 bytes in `packages/data` / parser worker).
 */
class LazyUtf8StringTable extends StringTable {
  private readonly cache: (string | undefined)[];
  private readonly rawOffsets: Uint32Array;
  private readonly rawData: Uint8Array;
  private readonly extra: string[] = [];
  private reverseIndex: Map<string, number> | undefined;
  private indexedCount = 0;

  constructor(offsets: Uint32Array, data: Uint8Array) {
    super();
    const count = Math.max(0, offsets.length - 1);
    this.cache = new Array<string | undefined>(count);
    if (count > 0) this.cache[0] = '';
    this.rawOffsets = offsets;
    this.rawData = data;
  }

  override get count(): number {
    return this.cache.length + this.extra.length;
  }

  override get(idx: number): string {
    if (idx < 0) return '';
    if (idx < this.cache.length) {
      let val = this.cache[idx];
      if (val === undefined) {
        val = decodeUtf8Fast(this.rawData, this.rawOffsets[idx], this.rawOffsets[idx + 1]);
        this.cache[idx] = val;
      }
      return val;
    }
    const extraIdx = idx - this.cache.length;
    return extraIdx < this.extra.length ? this.extra[extraIdx] : '';
  }

  // Stop at the first match so a common name near the start does not force
  // decoding the rest of the snapshot. Each subsequent search resumes here.
  private ensureReverseThrough(value: string): Map<string, number> {
    this.reverseIndex ??= new Map<string, number>();
    const map = this.reverseIndex;
    if (this.indexedCount === this.cache.length || map.has(value)) return map;
    while (this.indexedCount < this.cache.length) {
      const i = this.indexedCount;
      const s = this.get(i);
      if (!map.has(s)) map.set(s, i);
      this.indexedCount++;
      if (s === value) break;
    }
    return map;
  }

  override intern(value: string | null | undefined): number {
    if (value === null || value === undefined) return this.NULL_INDEX;
    const rev = this.ensureReverseThrough(value);
    const existing = rev.get(value);
    if (existing !== undefined) return existing;
    // A miss exhausts the snapshot. Appended entries go straight into the index.
    const idx = this.cache.length + this.extra.length;
    this.extra.push(value);
    rev.set(value, idx);
    return idx;
  }

  override has(value: string): boolean {
    return this.ensureReverseThrough(value).has(value);
  }

  override indexOf(value: string): number {
    return this.ensureReverseThrough(value).get(value) ?? -1;
  }

  override getAll(): string[] {
    const out = new Array<string>(this.count);
    for (let i = 0; i < this.cache.length; i++) out[i] = this.get(i);
    for (let i = 0; i < this.extra.length; i++) out[this.cache.length + i] = this.extra[i];
    return out;
  }
}

export function createLazyUtf8StringTable(offsets: Uint32Array, data: Uint8Array): StringTable {
  return new LazyUtf8StringTable(offsets, data);
}
