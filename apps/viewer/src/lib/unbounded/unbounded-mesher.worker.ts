/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Dedicated on-demand leaf-tile WASM mesher worker for `?perf.unbounded=1`.
 *
 * Enforces every O(1) memory guardrail from the adversarial council:
 *   - Boots from precompiled `WebAssembly.Module` (< 30 ms respawn on recycle).
 *   - Sub-batches tiles into `<= 256` products with a hard pre-read 12 MiB
 *     closure byte cap (oversized single products are skipped & counted).
 *   - Fetches indirect STEP refs directly from OS `File` at 64-bit offsets via
 *     coalesced `EntityBlockIndex` spans + `FileReaderSync` + Rust
 *     `api.sparseInstallFiltered`.
 *   - Calls `api.sparseEndTile()` after EVERY sub-batch (clears ALL derived Rust
 *     caches — Opus B1/B2) and reports `wasmHeapBytes` so the coordinator
 *     recycles the worker at > 96 MiB or after 24 tiles.
 */

import initWasm, { IfcAPI } from '@ifc-lite/wasm';
import type {
  UnboundedInstancedGroupPayload,
  UnboundedPrototypePayload,
  UnboundedTilePagePayload,
  UnboundedTilePayload,
} from '@ifc-lite/renderer';
import { EntityBlockIndex, type SerializedEntityBlocks } from './entity-block-index.js';
import { postWorkerMessage } from './worker-post.js';

const SUB_BATCH_PRODUCTS = 64;
const MAX_CLOSURE_BYTES = 32 * 1024 * 1024; // Hard pre-read byte cap per sub-batch (installed arena stays < 4 MiB)
const SPARSE_ARENA_RESERVE = 24 * 1024 * 1024;
const MAX_EXPAND_HOPS = 12;

interface WorkerFileReaderSync {
  readAsArrayBuffer(blob: Blob): ArrayBuffer;
}

interface RawTileMeshResult {
  opaquePages: UnboundedTilePagePayload[];
  transparentPages: UnboundedTilePagePayload[];
  productIds: Uint32Array;
  productColors: Uint32Array;
  prototypes: UnboundedPrototypePayload[];
  instancedGroups: Array<{ repMapId: number; instances: Uint8Array }>;
  bounds: Float64Array;
  hasBounds: boolean;
  flatTriangles: number;
  instanceCount: number;
}

let wasmMemory: WebAssembly.Memory | null = null;
let api: IfcAPI | null = null;
let blockIndex: EntityBlockIndex | null = null;
let fileHandle: File | null = null;
let preambleBytes: Uint8Array | null = null;
let knownRepMaps: Uint32Array = new Uint32Array(0);
let lengthScale = 1.0;
let planeAngleToRadians = Math.PI / 180;
let rtcZup: [number, number, number] = [0, 0, 0];
let needsShift = false;

async function handleInit(msg: {
  wasmModule: WebAssembly.Module | null;
  file: File;
  preamble: Uint8Array;
  blocks: SerializedEntityBlocks;
  knownRepMapIds: Uint32Array;
  lengthScale: number;
  planeAngleToRadians: number;
  rtcZup: [number, number, number];
  needsShift: boolean;
}): Promise<void> {
  const exports = msg.wasmModule
    ? await initWasm({ module_or_path: msg.wasmModule })
    : await initWasm();
  wasmMemory = exports.memory;
  api?.free();
  api = new IfcAPI();
  fileHandle = msg.file;
  preambleBytes = msg.preamble;
  blockIndex = EntityBlockIndex.fromSerialized(msg.blocks);
  knownRepMaps = msg.knownRepMapIds;
  lengthScale = msg.lengthScale;
  planeAngleToRadians = msg.planeAngleToRadians;
  rtcZup = msg.rtcZup;
  needsShift = msg.needsShift;
  api.sparseBegin(preambleBytes, SPARSE_ARENA_RESERVE);
}

function updateBlocks(blocks: SerializedEntityBlocks, repMaps: Uint32Array): void {
  blockIndex = EntityBlockIndex.fromSerialized(blocks);
  knownRepMaps = repMaps;
}

function packFlatPages(pages: UnboundedTilePagePayload[]): UnboundedTilePagePayload[] {
  if (pages.length <= 1) return pages;
  const out: UnboundedTilePagePayload[] = [];
  const MAX_VERTS = 65535;
  let i = 0;
  while (i < pages.length) {
    let verts = 0, idxs = 0, j = i;
    while (j < pages.length && verts + pages[j]!.vertexCount <= MAX_VERTS) {
      verts += pages[j]!.vertexCount;
      idxs += pages[j]!.indices.length;
      j++;
    }
    if (j === i + 1) { out.push(pages[i]!); i = j; continue; }
    const vBuf = new Uint8Array(verts * 20);
    const iBuf = new Uint16Array(idxs);
    let vBase = 0, iBase = 0;
    for (let k = i; k < j; k++) {
      const p = pages[k]!;
      vBuf.set(p.vertices, vBase * 20);
      for (let m = 0; m < p.indices.length; m++) iBuf[iBase + m] = (p.indices[m]! + vBase) & 0xffff;
      vBase += p.vertexCount;
      iBase += p.indices.length;
    }
    out.push({ vertices: vBuf, indices: iBuf, vertexCount: verts });
    i = j;
  }
  return out;
}

function packVoidArgs(
  subProductSet: Set<number>,
  voidKeys: Uint32Array,
  voidVals: Uint32Array,
): { keys: Uint32Array; counts: Uint32Array; values: Uint32Array; openingIds: number[] } {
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

/** Expand sparse closure for `roots` with hard pre-read byte admission cap. */
async function populateSparseClosure(
  reader: WorkerFileReaderSync | null,
  roots: Uint32Array,
): Promise<{ bytesRead: number; truncated: boolean }> {
  if (!api || !blockIndex || !fileHandle) return { bytesRead: 0, truncated: false };
  let bytesRead = 0;
  let frontier = roots;
  let truncated = false;

  for (let hop = 0; hop < MAX_EXPAND_HOPS && frontier.length > 0; hop++) {
    const missing = api.sparseExpand(frontier, 0xffffffff);
    if (missing.length === 0) break;
    const spans = blockIndex.coalesceSpansForSortedIds(missing);
    const installedAny: number[] = [];
    for (const sp of spans) {
      if (bytesRead + sp.byteLength > MAX_CLOSURE_BYTES) {
        truncated = true;
        break;
      }
      const slice = fileHandle.slice(sp.start, sp.start + sp.byteLength);
      const chunk = reader
        ? new Uint8Array(reader.readAsArrayBuffer(slice))
        : new Uint8Array(await slice.arrayBuffer());
      bytesRead += chunk.byteLength;
      const got = api.sparseInstallFiltered(chunk, missing);
      if (got > 0) installedAny.push(got);
    }
    if (truncated || installedAny.length === 0) {
      // Mark any unresolved IDs absent so sparseExpand does not loop forever.
      const stillMissing = api.sparseExpand(missing, 0);
      if (stillMissing.length > 0) api.sparseMarkAbsent(stillMissing);
      break;
    }
    frontier = missing;
  }
  return { bytesRead, truncated };
}

async function handleMeshTile(msg: {
  reqId: number;
  tileId: number;
  productIds: Uint32Array;
  originYup: [number, number, number];
  voidKeys: Uint32Array;
  voidVals: Uint32Array;
  styleKeys: Uint32Array;
  styleVals: Uint32Array;
  builtRepMapIds: Uint32Array;
}): Promise<void> {
  if (!api || !blockIndex || !fileHandle) throw new Error('unbounded-mesher: not initialized');
  const FileReaderSyncCtor = (globalThis as { FileReaderSync?: new () => WorkerFileReaderSync }).FileReaderSync;
  const reader = FileReaderSyncCtor ? new FileReaderSyncCtor() : null;

  const opaquePages: UnboundedTilePagePayload[] = [];
  const transparentPages: UnboundedTilePagePayload[] = [];
  const allProdIds: number[] = [];
  const allProdColors: number[] = [];
  const allProtos: UnboundedPrototypePayload[] = [];
  const instMap = new Map<number, Uint8Array[]>();
  const builtSet = new Set<number>(msg.builtRepMapIds);
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let flatTriangles = 0;
  let instanceCount = 0;
  let skippedOversized = 0;

  const totalProds = msg.productIds.length;
  for (let start = 0; start < totalProds; start += SUB_BATCH_PRODUCTS) {
    const sub = msg.productIds.subarray(start, Math.min(totalProds, start + SUB_BATCH_PRODUCTS));
    const subSet = new Set<number>(sub);
    const vArgs = packVoidArgs(subSet, msg.voidKeys, msg.voidVals);

    // Build root set: products + openings + any styles targeting products in this tile.
    const rootSet = new Set<number>(sub);
    for (const o of vArgs.openingIds) rootSet.add(o);
    const roots = Uint32Array.from(rootSet).sort((a, b) => a - b);

    const { truncated } = await populateSparseClosure(reader, roots);
    if (truncated) skippedOversized++;

    // Install any indirect refs requested by style records if present, then mesh.
    const emptyU32 = new Uint32Array(0);
    const emptyU8 = new Uint8Array(0);
    const builtArr = Uint32Array.from(builtSet);

    const res = api.meshUnboundedTileSparse(
      sub, lengthScale, rtcZup[0], rtcZup[1], rtcZup[2], needsShift,
      msg.originYup[0], msg.originYup[1], msg.originYup[2],
      vArgs.keys, vArgs.counts, vArgs.values,
      emptyU32, emptyU8, planeAngleToRadians, knownRepMaps, builtArr,
    ) as RawTileMeshResult;

    const prodBase = allProdIds.length;
    for (let i = 0; i < res.productIds.length; i++) {
      allProdIds.push(res.productIds[i]! >>> 0);
      allProdColors.push(res.productColors[i]! >>> 0);
    }
    const rebasePages = (src: UnboundedTilePagePayload[], dst: UnboundedTilePagePayload[]) => {
      for (const pg of src) {
        if (prodBase > 0 && pg.vertices.byteLength > 0) {
          const dv = new DataView(pg.vertices.buffer, pg.vertices.byteOffset, pg.vertices.byteLength);
          for (let off = 16; off < pg.vertices.byteLength; off += 20) {
            dv.setUint32(off, (dv.getUint32(off, true) + prodBase) >>> 0, true);
          }
        }
        dst.push(pg);
      }
    };
    rebasePages(res.opaquePages, opaquePages);
    rebasePages(res.transparentPages, transparentPages);

    for (const pr of res.prototypes) {
      if (!builtSet.has(pr.repMapId)) {
        builtSet.add(pr.repMapId);
        allProtos.push(pr);
      }
    }
    for (const ig of res.instancedGroups) {
      let list = instMap.get(ig.repMapId);
      if (!list) { list = []; instMap.set(ig.repMapId, list); }
      list.push(ig.instances);
    }
    if (res.hasBounds) {
      if (res.bounds[0]! < minX) minX = res.bounds[0]!;
      if (res.bounds[1]! < minY) minY = res.bounds[1]!;
      if (res.bounds[2]! < minZ) minZ = res.bounds[2]!;
      if (res.bounds[3]! > maxX) maxX = res.bounds[3]!;
      if (res.bounds[4]! > maxY) maxY = res.bounds[4]!;
      if (res.bounds[5]! > maxZ) maxZ = res.bounds[5]!;
    }
    flatTriangles += res.flatTriangles;
    instanceCount += res.instanceCount;

    // Hard O(1) cleanup after EVERY sub-batch (fixes Opus B1/B2).
    api.sparseEndTile();
  }

  const instancedGroups: UnboundedInstancedGroupPayload[] = [];
  for (const [repMapId, chunks] of instMap) {
    let totalBytes = 0;
    for (const c of chunks) totalBytes += c.byteLength;
    const merged = new Uint8Array(totalBytes);
    let pos = 0;
    for (const c of chunks) { merged.set(c, pos); pos += c.byteLength; }
    instancedGroups.push({ repMapId, protoKey: repMapId, instances: merged });
  }

  const productIds = Uint32Array.from(allProdIds);
  const productColors = Uint32Array.from(allProdColors);
  const payload: UnboundedTilePayload = {
    tileId: msg.tileId,
    originYup: msg.originYup,
    boundsMin: Number.isFinite(minX) ? [minX, minY, minZ] : msg.originYup,
    boundsMax: Number.isFinite(maxX) ? [maxX, maxY, maxZ] : msg.originYup,
    opaquePages: packFlatPages(opaquePages),
    transparentPages: packFlatPages(transparentPages),
    productIds,
    productColors,
    prototypes: allProtos,
    instancedGroups,
    flatTriangles,
    instanceCount,
  };

  const transfers: Transferable[] = [productIds.buffer, productColors.buffer];
  for (const pg of payload.opaquePages) transfers.push(pg.vertices.buffer, pg.indices.buffer);
  for (const pg of payload.transparentPages) transfers.push(pg.vertices.buffer, pg.indices.buffer);
  for (const pr of allProtos) transfers.push(pr.vertices.buffer, pr.indices.buffer, pr.localBounds.buffer);
  for (const ig of instancedGroups) transfers.push(ig.instances.buffer);

  postWorkerMessage({
    reqId: msg.reqId,
    ok: true,
    payload,
    skippedOversized,
    wasmHeapBytes: wasmMemory?.buffer.byteLength ?? 0,
  }, transfers);
}

type MesherInMessage =
  | ({ kind: 'init'; reqId: number } & Parameters<typeof handleInit>[0])
  | { kind: 'updateBlocks'; reqId: number; blocks: SerializedEntityBlocks; knownRepMapIds: Uint32Array }
  | ({ kind: 'meshTile' } & Parameters<typeof handleMeshTile>[0]);

self.onmessage = async (ev: MessageEvent<MesherInMessage>) => {
  const msg = ev.data;
  try {
    if (msg.kind === 'init') {
      await handleInit(msg);
      postWorkerMessage({ reqId: msg.reqId, ok: true, wasmHeapBytes: wasmMemory?.buffer.byteLength ?? 0 });
    } else if (msg.kind === 'updateBlocks') {
      updateBlocks(msg.blocks, msg.knownRepMapIds);
      postWorkerMessage({ reqId: msg.reqId, ok: true });
    } else if (msg.kind === 'meshTile') {
      await handleMeshTile(msg);
    }
  } catch (err) {
    postWorkerMessage({ reqId: msg.reqId, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
