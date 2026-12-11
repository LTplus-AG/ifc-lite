/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure geometry page-packing, void-table packing, style-map building, and
 * instanced-group merging helpers for unbounded tile meshing.
 */

import type {
  UnboundedInstancedGroupPayload,
  UnboundedTilePagePayload,
} from '@ifc-lite/renderer/unbounded';

const FLAT_VERTEX_BYTES = 20;
const FLAT_PROD_SLOT_OFFSET = 16;
const MAX_U16_VERTS = 65535;

function isPackablePage(p: UnboundedTilePagePayload): boolean {
  return Number.isInteger(p.vertexCount)
    && p.vertexCount >= 0
    && p.vertexCount <= MAX_U16_VERTS
    && p.vertices.byteLength === p.vertexCount * FLAT_VERTEX_BYTES;
}

/** Coalesce sub-batch flat pages into <= 65,535-vertex u16-indexed GPU pages. */
export function packFlatPages(pages: UnboundedTilePagePayload[]): UnboundedTilePagePayload[] {
  if (pages.length <= 1) return pages;
  const out: UnboundedTilePagePayload[] = [];
  let i = 0;
  while (i < pages.length) {
    if (!isPackablePage(pages[i]!)) {
      out.push(pages[i]!);
      i++;
      continue;
    }
    let verts = 0, idxs = 0, j = i;
    while (
      j < pages.length
      && isPackablePage(pages[j]!)
      && verts + pages[j]!.vertexCount <= MAX_U16_VERTS
    ) {
      verts += pages[j]!.vertexCount;
      idxs += pages[j]!.indices.length;
      j++;
    }
    if (j === i + 1) {
      out.push(pages[i]!);
      i = j;
      continue;
    }
    const vBuf = new Uint8Array(verts * FLAT_VERTEX_BYTES);
    const iBuf = new Uint16Array(idxs);
    let vBase = 0, iBase = 0;
    for (let k = i; k < j; k++) {
      const p = pages[k]!;
      vBuf.set(p.vertices, vBase * FLAT_VERTEX_BYTES);
      for (let m = 0; m < p.indices.length; m++) {
        iBuf[iBase + m] = (p.indices[m]! + vBase) & 0xffff;
      }
      vBase += p.vertexCount;
      iBase += p.indices.length;
    }
    out.push({ vertices: vBuf, indices: iBuf, vertexCount: verts });
    i = j;
  }
  return out;
}

/** Rebase each vertex's `localProductIdx` field (offset 16 of 20 B stride) when merging sub-batches. */
export function appendRebasedPages(
  src: readonly UnboundedTilePagePayload[],
  prodBase: number,
  dst: UnboundedTilePagePayload[],
): void {
  if (!Number.isInteger(prodBase) || prodBase < 0 || prodBase > 0xffffffff) {
    throw new RangeError(`appendRebasedPages: prodBase must be a uint32, got ${prodBase}`);
  }
  for (const pg of src) {
    if (prodBase > 0 && pg.vertices.byteLength > 0) {
      const dv = new DataView(pg.vertices.buffer, pg.vertices.byteOffset, pg.vertices.byteLength);
      for (let off = FLAT_PROD_SLOT_OFFSET; off + 4 <= pg.vertices.byteLength; off += FLAT_VERTEX_BYTES) {
        dv.setUint32(off, (dv.getUint32(off, true) + prodBase) >>> 0, true);
      }
    }
    dst.push(pg);
  }
}

/** Filter and pack host->openings CSR arrays for one sub-batch of product IDs. */
export function packVoidArgs(
  subProductSet: ReadonlySet<number>,
  voidKeys: Uint32Array,
  voidVals: Uint32Array,
): { keys: Uint32Array; counts: Uint32Array; values: Uint32Array; openingIds: number[] } {
  if (voidKeys.length !== voidVals.length) {
    throw new RangeError(
      `packVoidArgs: voidKeys (${voidKeys.length}) and voidVals (${voidVals.length}) length mismatch`,
    );
  }
  const byHost = new Map<number, number[]>();
  const openingIds: number[] = [];
  for (let i = 0; i < voidKeys.length; i++) {
    const h = voidKeys[i]! >>> 0;
    if (!subProductSet.has(h)) continue;
    const o = voidVals[i]! >>> 0;
    let list = byHost.get(h);
    if (!list) { list = []; byHost.set(h, list); }
    list.push(o);
    openingIds.push(o);
  }
  const keys = new Uint32Array(byHost.size);
  const counts = new Uint32Array(byHost.size);
  const vals: number[] = [];
  let idx = 0;
  for (const [h, list] of byHost) {
    keys[idx] = h;
    counts[idx] = list.length;
    for (const o of list) vals.push(o);
    idx++;
  }
  return { keys, counts, values: Uint32Array.from(vals), openingIds };
}

/** Build an in-memory geometry-item -> styled-item map for scout Window-0 styling. */
export function buildLocalStyleMap(keys: Uint32Array, vals: Uint32Array): Map<number, number[]> | null {
  if (keys.length !== vals.length) {
    throw new RangeError(
      `buildLocalStyleMap: keys (${keys.length}) and vals (${vals.length}) length mismatch`,
    );
  }
  if (keys.length === 0) return null;
  const map = new Map<number, number[]>();
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]! >>> 0;
    const v = vals[i]! >>> 0;
    let list = map.get(k);
    if (!list) { list = []; map.set(k, list); }
    list.push(v);
  }
  return map;
}

export function protoHashKey(lo: number, hi: number): string {
  return `${lo >>> 0}:${hi >>> 0}`;
}

export interface InstancedBucket {
  repMapId: number;
  hashLo: number;
  hashHi: number;
  chunks: Uint8Array[];
}

/** Concatenate per-sub-batch instanced buffers grouped by `(repMapId, hashLo, hashHi)`. */
export function mergeInstancedBuckets(
  buckets: Iterable<InstancedBucket>,
): UnboundedInstancedGroupPayload[] {
  const out: UnboundedInstancedGroupPayload[] = [];
  for (const bucket of buckets) {
    let totalBytes = 0;
    for (const c of bucket.chunks) totalBytes += c.byteLength;
    if (totalBytes === 0) continue;
    const merged = new Uint8Array(totalBytes);
    let pos = 0;
    for (const c of bucket.chunks) {
      merged.set(c, pos);
      pos += c.byteLength;
    }
    out.push({
      repMapId: bucket.repMapId,
      protoKey: bucket.repMapId,
      hashLo: bucket.hashLo,
      hashHi: bucket.hashHi,
      instances: merged,
    });
  }
  return out;
}
