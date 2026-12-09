/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compact binary codecs for OPFS-persisted tile metadata (`tiles_meta.bin`)
 * and cached GPU-ready leaf tiles (`tiles_cache_{0..2}.bin`) for `< 1.0 s`
 * warm reopen under `?perf.unbounded=1`.
 */

import type {
  UnboundedInstancedGroupPayload,
  UnboundedPrototypePayload,
  UnboundedTilePagePayload,
  UnboundedTilePayload,
} from '@ifc-lite/renderer';

export interface UnboundedTileMeta {
  tileId: number;
  min: [number, number, number];
  max: [number, number, number];
  productCount: number;
  rgba8: number;
  /** First sampled product expressId in this tile (for deterministic focus/pick tests). */
  sampleProductId: number;
}

const TILE_META_STRIDE = 40; // 4u + 6f + ... = 10 * 4 bytes
const TILE_BLOB_MAGIC = 0x55544C31; // 'UTL1'

export function serializeTilesMeta(tiles: readonly UnboundedTileMeta[]): ArrayBuffer {
  const buf = new ArrayBuffer(8 + tiles.length * TILE_META_STRIDE);
  const u32 = new Uint32Array(buf);
  const f32 = new Float32Array(buf);
  u32[0] = 0x544D5431; // 'TMT1'
  u32[1] = tiles.length;
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i]!;
    const base = 2 + i * 10;
    u32[base] = t.tileId >>> 0;
    f32[base + 1] = t.min[0]; f32[base + 2] = t.min[1]; f32[base + 3] = t.min[2];
    f32[base + 4] = t.max[0]; f32[base + 5] = t.max[1]; f32[base + 6] = t.max[2];
    u32[base + 7] = t.productCount >>> 0;
    u32[base + 8] = t.rgba8 >>> 0;
    u32[base + 9] = t.sampleProductId >>> 0;
  }
  return buf;
}

export function deserializeTilesMeta(buf: ArrayBuffer): UnboundedTileMeta[] {
  if (buf.byteLength < 8) return [];
  const u32 = new Uint32Array(buf);
  const f32 = new Float32Array(buf);
  if (u32[0] !== 0x544D5431) return [];
  const n = u32[1]!;
  if (buf.byteLength < 8 + n * TILE_META_STRIDE) return [];
  const out: UnboundedTileMeta[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const base = 2 + i * 10;
    out[i] = {
      tileId: u32[base]! >>> 0,
      min: [f32[base + 1]!, f32[base + 2]!, f32[base + 3]!],
      max: [f32[base + 4]!, f32[base + 5]!, f32[base + 6]!],
      productCount: u32[base + 7]! >>> 0,
      rgba8: u32[base + 8]! >>> 0,
      sampleProductId: u32[base + 9]! >>> 0,
    };
  }
  return out;
}

function align4(n: number): number { return (n + 3) & ~3; }

export function encodeTilePayload(p: UnboundedTilePayload): ArrayBuffer {
  let bytes = 4 + 4 + 9 * 8 + 7 * 4; // magic, tileId, origin+bounds (9 f64), counts/stats (7 u32)
  bytes += p.productIds.byteLength + p.productColors.byteLength;
  const countPages = (pages: UnboundedTilePagePayload[]) => {
    for (const pg of pages) bytes += 12 + align4(pg.vertices.byteLength) + align4(pg.indices.byteLength);
  };
  countPages(p.opaquePages);
  countPages(p.transparentPages);
  for (const pr of p.prototypes) bytes += 44 + align4(pr.vertices.byteLength) + pr.indices.byteLength;
  for (const ig of p.instancedGroups) bytes += 12 + align4(ig.instances.byteLength);

  const buf = new ArrayBuffer(bytes);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  let off = 0;
  const wU32 = (v: number) => { dv.setUint32(off, v >>> 0, true); off += 4; };
  const wF64 = (v: number) => { dv.setFloat64(off, v, true); off += 8; };
  const wBytes = (src: Uint8Array) => { u8.set(src, off); off += align4(src.byteLength); };

  wU32(TILE_BLOB_MAGIC); wU32(p.tileId);
  for (let i = 0; i < 3; i++) wF64(p.originYup[i]!);
  for (let i = 0; i < 3; i++) wF64(p.boundsMin[i]!);
  for (let i = 0; i < 3; i++) wF64(p.boundsMax[i]!);
  wU32(p.opaquePages.length); wU32(p.transparentPages.length);
  wU32(p.productIds.length); wU32(p.prototypes.length); wU32(p.instancedGroups.length);
  wU32(p.flatTriangles); wU32(p.instanceCount);

  wBytes(new Uint8Array(p.productIds.buffer, p.productIds.byteOffset, p.productIds.byteLength));
  wBytes(new Uint8Array(p.productColors.buffer, p.productColors.byteOffset, p.productColors.byteLength));

  const writePages = (pages: UnboundedTilePagePayload[]) => {
    for (const pg of pages) {
      wU32(pg.vertexCount); wU32(pg.vertices.byteLength); wU32(pg.indices.length);
      wBytes(pg.vertices);
      wBytes(new Uint8Array(pg.indices.buffer, pg.indices.byteOffset, pg.indices.byteLength));
    }
  };
  writePages(p.opaquePages);
  writePages(p.transparentPages);

  for (const pr of p.prototypes) {
    wU32(pr.repMapId); wU32(pr.hashLo); wU32(pr.hashHi);
    wU32(pr.vertices.byteLength); wU32(pr.indices.length);
    for (let i = 0; i < 6; i++) { dv.setFloat32(off, pr.localBounds[i] ?? 0, true); off += 4; }
    wBytes(pr.vertices);
    wBytes(new Uint8Array(pr.indices.buffer, pr.indices.byteOffset, pr.indices.byteLength));
  }
  for (const ig of p.instancedGroups) {
    wU32(ig.repMapId); wU32(ig.protoKey); wU32(ig.instances.byteLength);
    wBytes(ig.instances);
  }
  return buf;
}

export function decodeTilePayload(buf: ArrayBuffer): UnboundedTilePayload | null {
  if (buf.byteLength < 108) return null;
  const dv = new DataView(buf);
  let off = 0;
  const rU32 = () => { const v = dv.getUint32(off, true); off += 4; return v; };
  const rF64 = () => { const v = dv.getFloat64(off, true); off += 8; return v; };
  const rBytes = (len: number) => { const s = new Uint8Array(buf, off, len).slice(); off += align4(len); return s; };

  if (rU32() !== TILE_BLOB_MAGIC) return null;
  const tileId = rU32();
  const originYup: [number, number, number] = [rF64(), rF64(), rF64()];
  const boundsMin: [number, number, number] = [rF64(), rF64(), rF64()];
  const boundsMax: [number, number, number] = [rF64(), rF64(), rF64()];
  const opaqueN = rU32(), transN = rU32(), prodN = rU32(), protoN = rU32(), instN = rU32();
  const flatTriangles = rU32(), instanceCount = rU32();

  const productIds = new Uint32Array(rBytes(prodN * 4).buffer);
  const productColors = new Uint32Array(rBytes(prodN * 4).buffer);
  const readPages = (count: number): UnboundedTilePagePayload[] => {
    const out: UnboundedTilePagePayload[] = [];
    for (let i = 0; i < count; i++) {
      const vertexCount = rU32(), vBytes = rU32(), idxLen = rU32();
      const vertices = rBytes(vBytes);
      const indices = new Uint16Array(rBytes(idxLen * 2).buffer);
      out.push({ vertexCount, vertices, indices });
    }
    return out;
  };
  const opaquePages = readPages(opaqueN);
  const transparentPages = readPages(transN);

  const prototypes: UnboundedPrototypePayload[] = [];
  for (let i = 0; i < protoN; i++) {
    const repMapId = rU32(), hashLo = rU32(), hashHi = rU32(), vBytes = rU32(), idxLen = rU32();
    const localBounds = new Float32Array(6);
    for (let k = 0; k < 6; k++) { localBounds[k] = dv.getFloat32(off, true); off += 4; }
    const vertices = rBytes(vBytes);
    const indices = new Uint32Array(rBytes(idxLen * 4).buffer);
    prototypes.push({ repMapId, hashLo, hashHi, vertices, indices, localBounds });
  }
  const instancedGroups: UnboundedInstancedGroupPayload[] = [];
  for (let i = 0; i < instN; i++) {
    const repMapId = rU32(), protoKey = rU32(), iBytes = rU32();
    instancedGroups.push({ repMapId, protoKey, instances: rBytes(iBytes) });
  }
  return {
    tileId, originYup, boundsMin, boundsMax, opaquePages, transparentPages,
    productIds, productColors, prototypes, instancedGroups, flatTriangles, instanceCount,
  };
}
