/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Zero-copy `EntityIndex` codec for `meta.bin`: packs sorted `CompactEntityIndex`
 * columns alongside a pre-grouped `byType` CSR so `byType.get('IFCSITE')` slices
 * only that one type in O(1) without ever grouping millions of entities.
 */

import { CompactEntityIndex, type IfcDataStore } from '@ifc-lite/parser';
import { PayloadPacker, validPayloadRef, type PayloadRef } from './opfs-format.js';

export interface SerializedEntityIndex {
  ids: PayloadRef;
  byteOffsets: PayloadRef;
  byteLengths: PayloadRef;
  typeIndices: PayloadRef;
  byTypeOffsets: PayloadRef;
  byTypeIds: PayloadRef;
  typeNames: string[];
  lineNumbers?: PayloadRef;
}

function packByTypeCsr(
  ids: Uint32Array,
  typeIndices: Uint16Array,
  typeNames: string[],
  packer: PayloadPacker,
  byteOffsets?: Uint32Array,
): { offsets: PayloadRef; ids: PayloadRef } {
  const numTypes = typeNames.length;
  const counts = new Uint32Array(numTypes);
  for (let i = 0; i < typeIndices.length; i++) counts[typeIndices[i]]++;
  const offsets = new Uint32Array(numTypes + 1);
  for (let t = 0; t < numTypes; t++) offsets[t + 1] = offsets[t] + counts[t];
  const grouped = new Uint32Array(ids.length);
  const cursor = new Uint32Array(offsets.subarray(0, numTypes));
  let rowOrder: Uint32Array | undefined;
  if (byteOffsets && byteOffsets.length === ids.length) {
    for (let i = 1; i < byteOffsets.length; i++) {
      if (byteOffsets[i] < byteOffsets[i - 1]) {
        rowOrder = Uint32Array.from({ length: ids.length }, (_, idx) => idx);
        rowOrder.sort((a, b) => byteOffsets[a] - byteOffsets[b] || a - b);
        break;
      }
    }
  }
  for (let step = 0; step < ids.length; step++) {
    const i = rowOrder ? rowOrder[step] : step;
    const t = typeIndices[i];
    grouped[cursor[t]++] = ids[i];
  }
  return { offsets: packer.place(offsets), ids: packer.place(grouped) };
}

export function packEntityIndex(
  packer: PayloadPacker,
  entityIndex: IfcDataStore['entityIndex'],
): SerializedEntityIndex | undefined {
  // @raw-entity-enumeration-ok OPFS cache snapshot serializes the parsed source index before any live mutation view
  const byId = entityIndex?.byId;
  if (!byId || byId.size === 0) return undefined;
  if (byId instanceof CompactEntityIndex) {
    const cols = byId.getColumns();
    if (!(cols.typeIndices instanceof Uint16Array)) {
      throw new Error('OPFS cache cannot encode entity index with more than 65535 unique IFC type names');
    }
    let typeNames = cols.typeStrings, typeIndices = cols.typeIndices;
    if (cols.typeStrings.some((t) => t !== t.toUpperCase())) {
      const dedup: string[] = [], map = new Map<string, number>(), remap = new Uint16Array(cols.typeStrings.length);
      for (let i = 0; i < cols.typeStrings.length; i++) {
        const upper = cols.typeStrings[i].toUpperCase();
        let idx = map.get(upper);
        if (idx === undefined) { idx = dedup.length; dedup.push(upper); map.set(upper, idx); }
        remap[i] = idx;
      }
      typeNames = dedup;
      typeIndices = new Uint16Array(cols.typeIndices.length);
      for (let i = 0; i < cols.typeIndices.length; i++) typeIndices[i] = remap[cols.typeIndices[i]];
    }
    const byType = packByTypeCsr(cols.expressIds, typeIndices, typeNames, packer, cols.byteOffsets);
    return {
      ids: packer.place(cols.expressIds),
      byteOffsets: packer.place(cols.byteOffsets),
      byteLengths: packer.place(cols.byteLengths),
      typeIndices: packer.place(typeIndices),
      byTypeOffsets: byType.offsets,
      byTypeIds: byType.ids,
      typeNames,
    };
  }
  const n = byId.size;
  const rows: Array<{ id: number; byteOffset: number; byteLength: number; type: string; lineNumber: number }> = [];
  let hasLineNumbers = false;
  for (const [id, ref] of byId.entries()) {
    if (ref.lineNumber !== 0) hasLineNumbers = true;
    rows.push({ id, byteOffset: ref.byteOffset, byteLength: ref.byteLength, type: ref.type.toUpperCase(), lineNumber: ref.lineNumber });
  }
  rows.sort((a, b) => a.id - b.id);
  const ids = new Uint32Array(n);
  const byteOffsets = new Uint32Array(n);
  const byteLengths = new Uint32Array(n);
  const typeIndices = new Uint16Array(n);
  const lineNumbers = hasLineNumbers ? new Uint32Array(n) : null;
  const typeNames: string[] = [];
  const typeMap = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const r = rows[i];
    ids[i] = r.id;
    byteOffsets[i] = r.byteOffset;
    byteLengths[i] = r.byteLength;
    if (lineNumbers) lineNumbers[i] = r.lineNumber;
    let ti = typeMap.get(r.type);
    if (ti === undefined) {
      ti = typeNames.length;
      if (ti > 0xffff) throw new Error('OPFS cache cannot encode entity index with more than 65535 unique IFC type names');
      typeNames.push(r.type);
      typeMap.set(r.type, ti);
    }
    typeIndices[i] = ti;
  }
  const byType = packByTypeCsr(ids, typeIndices, typeNames, packer, byteOffsets);
  return {
    ids: packer.place(ids),
    byteOffsets: packer.place(byteOffsets),
    byteLengths: packer.place(byteLengths),
    typeIndices: packer.place(typeIndices),
    byTypeOffsets: byType.offsets,
    byTypeIds: byType.ids,
    typeNames,
    ...(lineNumbers ? { lineNumbers: packer.place(lineNumbers) } : {}),
  };
}

export interface SerializedByIdIndex {
  ids: PayloadRef; byteOffsets: PayloadRef; byteLengths: PayloadRef; typeIndices: PayloadRef; typeNames: string[]; lineNumbers?: PayloadRef;
}

export function packByIdIndex(packer: PayloadPacker, byId: IfcDataStore['deferredEntityIndex']): SerializedByIdIndex | undefined {
  if (!byId) return undefined;
  if (byId.size === 0) {
    const empty = packer.place(new Uint32Array(0));
    return { ids: empty, byteOffsets: empty, byteLengths: empty, typeIndices: empty, typeNames: [] };
  }
  const packed = packEntityIndex(packer, { byId, byType: new Map() });
  if (!packed) return undefined;
  const { ids, byteOffsets, byteLengths, typeIndices, typeNames, lineNumbers } = packed;
  return lineNumbers ? { ids, byteOffsets, byteLengths, typeIndices, typeNames, lineNumbers } : { ids, byteOffsets, byteLengths, typeIndices, typeNames };
}

export function unpackByIdIndex(buffer: ArrayBuffer, payloadStart: number, payloadBytes: number, ei: SerializedByIdIndex): IfcDataStore['deferredEntityIndex'] | null {
  if (!validPayloadRef(ei.ids, payloadBytes, 4) || !validPayloadRef(ei.byteOffsets, payloadBytes, 4)
    || !validPayloadRef(ei.byteLengths, payloadBytes, 4) || !validPayloadRef(ei.typeIndices, payloadBytes, 2)
    || ei.ids[1] !== ei.byteOffsets[1] || ei.ids[1] !== ei.byteLengths[1]
    || (ei.ids[1] / 4) !== (ei.typeIndices[1] / 2) || !Array.isArray(ei.typeNames)
    || (ei.lineNumbers && (!validPayloadRef(ei.lineNumbers, payloadBytes, 4) || ei.lineNumbers[1] !== ei.ids[1]))) return null;
  const u32 = (r: PayloadRef) => new Uint32Array(buffer, payloadStart + r[0], r[1] / 4);
  const u16 = (r: PayloadRef) => new Uint16Array(buffer, payloadStart + r[0], r[1] / 2);
  const ids = u32(ei.ids), off = u32(ei.byteOffsets), len = u32(ei.byteLengths), ti = u16(ei.typeIndices);
  if (ei.lineNumbers) {
    const ln = u32(ei.lineNumbers);
    const map = new Map<number, { expressId: number; type: string; byteOffset: number; byteLength: number; lineNumber: number }>();
    for (let i = 0; i < ids.length; i++) {
      const type = ei.typeNames[ti[i]];
      if (type === undefined) return null;
      map.set(ids[i], { expressId: ids[i], type, byteOffset: off[i], byteLength: len[i], lineNumber: ln[i] });
    }
    return map;
  }
  return new CompactEntityIndex(ids, off, len, ti, ei.typeNames);
}

/** O(1)-per-type `Map<string, number[]>` backed by pre-grouped CSR typed arrays. */
export function createCsrByTypeMap(
  typeNames: string[],
  typeOffsets: Uint32Array,
  typeEntityIds: Uint32Array,
): Map<string, number[]> {
  const nameToRanges = new Map<string, Array<[number, number]>>();
  for (let t = 0; t < typeNames.length; t++) {
    const start = typeOffsets[t], end = typeOffsets[t + 1];
    if (start === end) continue;
    const name = typeNames[t];
    const existing = nameToRanges.get(name);
    if (existing) existing.push([start, end]);
    else nameToRanges.set(name, [[start, end]]);
  }
  const cache = new Map<string, number[]>();
  const getSlice = (key: string): number[] | undefined => {
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const ranges = nameToRanges.get(key);
    if (!ranges) return undefined;
    let total = 0;
    for (const [s, e] of ranges) total += e - s;
    const out = new Array<number>(total);
    let w = 0;
    for (const [s, e] of ranges) {
      for (let i = s; i < e; i++) out[w++] = typeEntityIds[i];
    }
    cache.set(key, out);
    return out;
  };
  let allMaterialized = false;
  const materializeAll = (): Map<string, number[]> => {
    if (allMaterialized) return cache;
    const ordered = new Map<string, number[]>();
    for (const key of nameToRanges.keys()) { const v = getSlice(key); if (v !== undefined) ordered.set(key, v); }
    cache.clear();
    for (const [k, v] of ordered) cache.set(k, v);
    allMaterialized = true;
    return cache;
  };
  return new Proxy(cache, {
    get(_target, prop, receiver) {
      if (prop === 'size') return nameToRanges.size;
      if (prop === 'has') return (k: string) => nameToRanges.has(k);
      if (prop === 'get') return (k: string) => getSlice(k);
      if (prop === 'keys') return () => nameToRanges.keys();
      if (prop === 'set') return (k: string, v: number[]) => { nameToRanges.set(k, []); cache.set(k, v); return receiver; };
      if (prop === 'delete') return (k: string) => { const had = nameToRanges.delete(k); cache.delete(k); return had; };
      if (prop === 'clear') return () => { nameToRanges.clear(); cache.clear(); allMaterialized = false; };
      if (prop === 'forEach') {
        return (cb: (value: number[], key: string, map: Map<string, number[]>) => void, thisArg?: unknown) => {
          materializeAll().forEach((v, k) => cb.call(thisArg, v, k, receiver as Map<string, number[]>));
        };
      }
      const real = materializeAll();
      const val = Reflect.get(real, prop, real);
      return typeof val === 'function' ? (val as (...args: unknown[]) => unknown).bind(real) : val;
    },
  });
}

export function unpackEntityIndex(
  buffer: ArrayBuffer,
  payloadStart: number,
  payloadBytes: number,
  ei: SerializedEntityIndex,
): IfcDataStore['entityIndex'] | null {
  if (
    !validPayloadRef(ei.byTypeOffsets, payloadBytes, 4)
    || !validPayloadRef(ei.byTypeIds, payloadBytes, 4)
    || !validPayloadRef(ei.ids, payloadBytes, 4)
    || ei.ids[1] !== ei.byTypeIds[1]
    || !Array.isArray(ei.typeNames)
    || (ei.byTypeOffsets[1] / 4) !== ei.typeNames.length + 1
  ) return null;
  const byId = unpackByIdIndex(buffer, payloadStart, payloadBytes, ei);
  if (!byId) return null;
  const u32 = (r: PayloadRef) => new Uint32Array(buffer, payloadStart + r[0], r[1] / 4);
  const byTypeOffsets = u32(ei.byTypeOffsets);
  const byTypeIds = u32(ei.byTypeIds);
  if (byTypeOffsets.length === 0 || byTypeOffsets[0] !== 0 || byTypeOffsets[byTypeOffsets.length - 1] !== byTypeIds.length) {
    return null;
  }
  for (let i = 1; i < byTypeOffsets.length; i++) {
    if (byTypeOffsets[i] < byTypeOffsets[i - 1]) return null;
  }
  return { byId, byType: createCsrByTypeMap(ei.typeNames, byTypeOffsets, byTypeIds) };
}
