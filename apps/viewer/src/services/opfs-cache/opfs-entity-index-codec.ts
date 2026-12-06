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
}

function packByTypeCsr(
  ids: Uint32Array,
  typeIndices: Uint16Array,
  typeNames: string[],
  packer: PayloadPacker,
): { offsets: PayloadRef; ids: PayloadRef } {
  const numTypes = typeNames.length;
  const counts = new Uint32Array(numTypes);
  for (let i = 0; i < typeIndices.length; i++) counts[typeIndices[i]]++;
  const offsets = new Uint32Array(numTypes + 1);
  for (let t = 0; t < numTypes; t++) offsets[t + 1] = offsets[t] + counts[t];
  const grouped = new Uint32Array(ids.length);
  const cursor = new Uint32Array(offsets.subarray(0, numTypes));
  for (let i = 0; i < ids.length; i++) {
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
    const byType = packByTypeCsr(cols.expressIds, cols.typeIndices, cols.typeStrings, packer);
    return {
      ids: packer.place(cols.expressIds),
      byteOffsets: packer.place(cols.byteOffsets),
      byteLengths: packer.place(cols.byteLengths),
      typeIndices: packer.place(cols.typeIndices),
      byTypeOffsets: byType.offsets,
      byTypeIds: byType.ids,
      typeNames: cols.typeStrings,
    };
  }
  const n = byId.size;
  const rows: Array<{ id: number; byteOffset: number; byteLength: number; type: string }> = [];
  for (const [id, ref] of byId.entries()) {
    rows.push({ id, byteOffset: ref.byteOffset, byteLength: ref.byteLength, type: ref.type.toUpperCase() });
  }
  rows.sort((a, b) => a.id - b.id);
  const ids = new Uint32Array(n);
  const byteOffsets = new Uint32Array(n);
  const byteLengths = new Uint32Array(n);
  const typeIndices = new Uint16Array(n);
  const typeNames: string[] = [];
  const typeMap = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const r = rows[i];
    ids[i] = r.id;
    byteOffsets[i] = r.byteOffset;
    byteLengths[i] = r.byteLength;
    let ti = typeMap.get(r.type);
    if (ti === undefined) { ti = typeNames.length; typeNames.push(r.type); typeMap.set(r.type, ti); }
    typeIndices[i] = ti;
  }
  const byType = packByTypeCsr(ids, typeIndices, typeNames, packer);
  return {
    ids: packer.place(ids),
    byteOffsets: packer.place(byteOffsets),
    byteLengths: packer.place(byteLengths),
    typeIndices: packer.place(typeIndices),
    byTypeOffsets: byType.offsets,
    byTypeIds: byType.ids,
    typeNames,
  };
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
  const materializeAll = (): Map<string, number[]> => {
    for (const key of nameToRanges.keys()) getSlice(key);
    return cache;
  };
  return new Proxy(cache, {
    get(_target, prop) {
      if (prop === 'size') return nameToRanges.size;
      if (prop === 'has') return (k: string) => nameToRanges.has(k);
      if (prop === 'get') return (k: string) => getSlice(k);
      if (prop === 'keys') return () => nameToRanges.keys();
      if (prop === 'set') {
        return (k: string, v: number[]) => {
          nameToRanges.set(k, []);
          cache.set(k, v);
          return cache;
        };
      }
      if (prop === 'delete') {
        return (k: string) => {
          const had = nameToRanges.delete(k);
          cache.delete(k);
          return had;
        };
      }
      if (prop === 'clear') {
        return () => { nameToRanges.clear(); cache.clear(); };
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
    !validPayloadRef(ei.ids, payloadBytes, 4)
    || !validPayloadRef(ei.byteOffsets, payloadBytes, 4)
    || !validPayloadRef(ei.byteLengths, payloadBytes, 4)
    || !validPayloadRef(ei.typeIndices, payloadBytes, 2)
    || !validPayloadRef(ei.byTypeOffsets, payloadBytes, 4)
    || !validPayloadRef(ei.byTypeIds, payloadBytes, 4)
    || ei.ids[1] !== ei.byteOffsets[1]
    || ei.ids[1] !== ei.byteLengths[1]
    || ei.ids[1] !== ei.byTypeIds[1]
    || (ei.ids[1] / 4) !== (ei.typeIndices[1] / 2)
    || !Array.isArray(ei.typeNames)
    || (ei.byTypeOffsets[1] / 4) !== ei.typeNames.length + 1
  ) return null;
  const u32 = (r: PayloadRef) => new Uint32Array(buffer, payloadStart + r[0], r[1] / 4);
  const u16 = (r: PayloadRef) => new Uint16Array(buffer, payloadStart + r[0], r[1] / 2);
  const ids = u32(ei.ids);
  const byId = new CompactEntityIndex(ids, u32(ei.byteOffsets), u32(ei.byteLengths), u16(ei.typeIndices), ei.typeNames);
  return { byId, byType: createCsrByTypeMap(ei.typeNames, u32(ei.byTypeOffsets), u32(ei.byTypeIds)) };
}
