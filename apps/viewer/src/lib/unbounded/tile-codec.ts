/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compact binary codecs for OPFS-persisted tile metadata (`tiles_meta.bin`)
 * and cached GPU-ready leaf tiles (`tiles_cache_{0..2}.bin`) for `< 1.0 s`
 * warm reopen under unbounded streaming.
 */

/** Structural page payload matching `@ifc-lite/renderer` `ExternalTileLayer`. */
export interface UnboundedTilePagePayload {
  vertexCount: number;
  vertices: Uint8Array;
  indices: Uint16Array;
}

export interface UnboundedPrototypePayload {
  repMapId: number;
  hashLo: number;
  hashHi: number;
  vertices: Uint8Array;
  indices: Uint32Array;
  localBounds: Float32Array;
}

export interface UnboundedInstancedGroupPayload {
  repMapId: number;
  protoKey: number;
  hashLo?: number;
  hashHi?: number;
  instances: Uint8Array;
}

export interface UnboundedTilePayload {
  tileId: number;
  originYup: readonly [number, number, number];
  boundsMin: readonly [number, number, number];
  boundsMax: readonly [number, number, number];
  opaquePages: UnboundedTilePagePayload[];
  transparentPages: UnboundedTilePagePayload[];
  productIds: Uint32Array;
  productColors: Uint32Array;
  prototypes: UnboundedPrototypePayload[];
  instancedGroups: UnboundedInstancedGroupPayload[];
  flatTriangles: number;
  instanceCount: number;
  /** Parts drawn without the openings of their wholes, because cutting them takes too long (#14136). */
  uncutProductIds?: Uint32Array;
}

export interface UnboundedTileMeta {
  tileId: number;
  min: [number, number, number];
  max: [number, number, number];
  productCount: number;
  rgba8: number;
  /** First sampled product expressId in this tile (for deterministic focus/pick tests). */
  sampleProductId: number;
  /** When true (overflow sibling tile in an already-boxed voxel), skip coarse HLOD proxy emission while keeping true spatial bounds for SSE demand scoring. */
  suppressHlod?: boolean;
}

const TILE_META_STRIDE_V1 = 40; // 10 * 4 bytes
const TILE_META_STRIDE = 44; // 11 * 4 bytes (adds u32 flags)
const TILE_META_MAGIC_V1 = 0x544D5431; // 'TMT1'
const TILE_META_MAGIC = 0x544D5432; // 'TMT2'
const TILE_META_FLAG_SUPPRESS_HLOD = 1;
const TILE_BLOB_MAGIC_V1 = 0x55544C31; // 'UTL1'
const TILE_BLOB_MAGIC = 0x55544C32; // 'UTL2' (carries optional 64-bit prototype hash per instance group)

export function serializeTilesMeta(tiles: readonly UnboundedTileMeta[]): ArrayBuffer {
  const buf = new ArrayBuffer(8 + tiles.length * TILE_META_STRIDE);
  const u32 = new Uint32Array(buf);
  const f32 = new Float32Array(buf);
  u32[0] = TILE_META_MAGIC;
  u32[1] = tiles.length;
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i]!;
    const base = 2 + i * 11;
    u32[base] = t.tileId >>> 0;
    f32[base + 1] = t.min[0]; f32[base + 2] = t.min[1]; f32[base + 3] = t.min[2];
    f32[base + 4] = t.max[0]; f32[base + 5] = t.max[1]; f32[base + 6] = t.max[2];
    u32[base + 7] = t.productCount >>> 0;
    u32[base + 8] = t.rgba8 >>> 0;
    u32[base + 9] = t.sampleProductId >>> 0;
    u32[base + 10] = t.suppressHlod ? TILE_META_FLAG_SUPPRESS_HLOD : 0;
  }
  return buf;
}

export function deserializeTilesMeta(buf: ArrayBuffer): UnboundedTileMeta[] | null {
  if (buf.byteLength < 8) return null;
  const u32 = new Uint32Array(buf, 0, 2);
  const magic = u32[0];
  if (magic !== TILE_META_MAGIC && magic !== TILE_META_MAGIC_V1) return null;
  const hasFlags = magic === TILE_META_MAGIC;
  const stride = hasFlags ? TILE_META_STRIDE : TILE_META_STRIDE_V1;
  const words = hasFlags ? 11 : 10;
  const n = u32[1]!;
  if (8 + n * stride > buf.byteLength) return null;
  const bodyU32 = new Uint32Array(buf, 0, 2 + n * words);
  const bodyF32 = new Float32Array(buf, 0, 2 + n * words);
  const out: UnboundedTileMeta[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const base = 2 + i * words;
    let suppressHlod = false;
    if (hasFlags) {
      const flags = bodyU32[base + 10]! >>> 0;
      if ((flags & ~TILE_META_FLAG_SUPPRESS_HLOD) !== 0) return null;
      suppressHlod = (flags & TILE_META_FLAG_SUPPRESS_HLOD) !== 0;
    }
    const meta: UnboundedTileMeta = {
      tileId: bodyU32[base]! >>> 0,
      min: [bodyF32[base + 1]!, bodyF32[base + 2]!, bodyF32[base + 3]!],
      max: [bodyF32[base + 4]!, bodyF32[base + 5]!, bodyF32[base + 6]!],
      productCount: bodyU32[base + 7]! >>> 0,
      rgba8: bodyU32[base + 8]! >>> 0,
      sampleProductId: bodyU32[base + 9]! >>> 0,
    };
    if (suppressHlod) meta.suppressHlod = true;
    out[i] = meta;
  }
  return out;
}

function align4(n: number): number { return (n + 3) & ~3; }

export function encodeTilePayload(p: UnboundedTilePayload): ArrayBuffer {
  if (p.productIds.length !== p.productColors.length) {
    throw new RangeError(
      `encodeTilePayload: productIds (${p.productIds.length}) and productColors (${p.productColors.length}) length mismatch`,
    );
  }
  const prodN = p.productIds.length;
  let bytes = 4 + 4 + 9 * 8 + 7 * 4; // magic, tileId, origin+bounds (9 f64), counts/stats (7 u32)
  bytes += prodN * 8;
  const countPages = (pages: UnboundedTilePagePayload[]) => {
    for (const pg of pages) bytes += 12 + align4(pg.vertices.byteLength) + align4(pg.indices.byteLength);
  };
  countPages(p.opaquePages);
  countPages(p.transparentPages);
  for (const pr of p.prototypes) bytes += 44 + align4(pr.vertices.byteLength) + pr.indices.byteLength;
  for (const ig of p.instancedGroups) bytes += 24 + align4(ig.instances.byteLength);
  const uncut = p.uncutProductIds;
  if (uncut?.length) bytes += 4 + uncut.byteLength;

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
  wU32(prodN); wU32(p.prototypes.length); wU32(p.instancedGroups.length);
  wU32(p.flatTriangles); wU32(p.instanceCount);

  wBytes(new Uint8Array(p.productIds.buffer, p.productIds.byteOffset, prodN * 4));
  wBytes(new Uint8Array(p.productColors.buffer, p.productColors.byteOffset, prodN * 4));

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
    if ((ig.hashLo === undefined) !== (ig.hashHi === undefined)) {
      throw new RangeError('encodeTilePayload: instancedGroup must provide both hashLo and hashHi, or neither');
    }
    const hasHash = ig.hashLo !== undefined && ig.hashHi !== undefined;
    wU32(ig.repMapId); wU32(ig.protoKey); wU32(hasHash ? 1 : 0);
    wU32(hasHash ? ig.hashLo! : 0); wU32(hasHash ? ig.hashHi! : 0);
    wU32(ig.instances.byteLength);
    wBytes(ig.instances);
  }
  // Optional and last: a tile without uncut parts has the same bytes as before.
  if (uncut?.length) {
    wU32(uncut.length);
    for (const id of uncut) wU32(id);
  }
  return buf;
}

export function decodeTilePayload(buf: ArrayBuffer): UnboundedTilePayload | null {
  const total = buf.byteLength;
  if (total < 108) return null;
  const dv = new DataView(buf);
  let off = 0;
  const has = (n: number) => n >= 0 && off + n <= total;
  const rU32 = (): number | null => { if (!has(4)) return null; const v = dv.getUint32(off, true); off += 4; return v; };
  const rF64 = (): number => { const v = dv.getFloat64(off, true); off += 8; return v; };
  const rBytes = (len: number): Uint8Array | null => {
    const aligned = align4(len);
    if (!Number.isFinite(len) || len < 0 || aligned < len || !has(aligned)) return null;
    const s = new Uint8Array(buf, off, len).slice();
    off += aligned;
    return s;
  };

  const magic = rU32();
  if (magic !== TILE_BLOB_MAGIC && magic !== TILE_BLOB_MAGIC_V1) return null;
  const hasGroupHashes = magic === TILE_BLOB_MAGIC;
  const tileId = rU32();
  if (tileId === null) return null;
  const originYup: [number, number, number] = [rF64(), rF64(), rF64()];
  const boundsMin: [number, number, number] = [rF64(), rF64(), rF64()];
  const boundsMax: [number, number, number] = [rF64(), rF64(), rF64()];
  const opaqueN = rU32(), transN = rU32(), prodN = rU32(), protoN = rU32(), instN = rU32();
  const flatTriangles = rU32(), instanceCount = rU32();
  if (opaqueN === null || transN === null || prodN === null || protoN === null || instN === null || flatTriangles === null || instanceCount === null) {
    return null;
  }

  const prodIdBytes = rBytes(prodN * 4);
  const prodColBytes = rBytes(prodN * 4);
  if (!prodIdBytes || !prodColBytes) return null;
  const productIds = new Uint32Array(prodIdBytes.buffer);
  const productColors = new Uint32Array(prodColBytes.buffer);

  const readPages = (count: number): UnboundedTilePagePayload[] | null => {
    if (count * 12 > total - off) return null;
    const out: UnboundedTilePagePayload[] = [];
    for (let i = 0; i < count; i++) {
      const vertexCount = rU32(), vBytes = rU32(), idxLen = rU32();
      if (vertexCount === null || vBytes === null || idxLen === null) return null;
      const vertices = rBytes(vBytes);
      const idxBytes = rBytes(idxLen * 2);
      if (!vertices || !idxBytes) return null;
      out.push({ vertexCount, vertices, indices: new Uint16Array(idxBytes.buffer) });
    }
    return out;
  };
  const opaquePages = readPages(opaqueN);
  const transparentPages = readPages(transN);
  if (!opaquePages || !transparentPages) return null;

  if (protoN * 44 > total - off) return null;
  const prototypes: UnboundedPrototypePayload[] = [];
  for (let i = 0; i < protoN; i++) {
    const repMapId = rU32(), hashLo = rU32(), hashHi = rU32(), vBytes = rU32(), idxLen = rU32();
    if (repMapId === null || hashLo === null || hashHi === null || vBytes === null || idxLen === null || !has(24)) return null;
    const localBounds = new Float32Array(6);
    for (let k = 0; k < 6; k++) { localBounds[k] = dv.getFloat32(off, true); off += 4; }
    const vertices = rBytes(vBytes);
    const idxBytes = rBytes(idxLen * 4);
    if (!vertices || !idxBytes) return null;
    prototypes.push({ repMapId, hashLo, hashHi, vertices, indices: new Uint32Array(idxBytes.buffer), localBounds });
  }
  const instHeaderBytes = hasGroupHashes ? 24 : 12;
  if (instN * instHeaderBytes > total - off) return null;
  const instancedGroups: UnboundedInstancedGroupPayload[] = [];
  for (let i = 0; i < instN; i++) {
    const repMapId = rU32(), protoKey = rU32();
    let hashLo: number | undefined, hashHi: number | undefined;
    if (hasGroupHashes) {
      const hasHash = rU32(), lo = rU32(), hi = rU32();
      if (hasHash === null || lo === null || hi === null) return null;
      if (hasHash !== 0 && hasHash !== 1) return null;
      if (hasHash === 1) { hashLo = lo; hashHi = hi; }
    }
    const iBytes = rU32();
    if (repMapId === null || protoKey === null || iBytes === null) return null;
    const instances = rBytes(iBytes);
    if (!instances) return null;
    instancedGroups.push(
      hashLo !== undefined && hashHi !== undefined
        ? { repMapId, protoKey, hashLo, hashHi, instances }
        : { repMapId, protoKey, instances },
    );
  }
  let uncutProductIds: Uint32Array | undefined;
  if (off < total) {
    const count = rU32();
    const bytes = count === null ? null : rBytes(count * 4);
    if (!bytes) return null;
    uncutProductIds = new Uint32Array(bytes.buffer);
  }
  return {
    tileId, originYup, boundsMin, boundsMax, opaquePages, transparentPages,
    productIds, productColors, prototypes, instancedGroups, flatTriangles, instanceCount,
    ...(uncutProductIds && { uncutProductIds }),
  };
}
