/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Dedicated streaming STEP scanner worker for `?perf.unbounded=1`.
 *
 * Reads the local `File` directly in bounded 4 MiB windows via `FileReaderSync`
 * (never copying the 100 GB file into RAM or OPFS), runs the stateful Rust/WASM
 * `UnboundedStreamScanner` carrying complete STEP lexical state across chunks,
 * assigns products to bounded spatial leaf tiles (<= 1,024 products per tile),
 * computes 64 MiB stripe fingerprints for warm reopen, and streams compact
 * batches to the coordinator/OPFS worker under strict credit backpressure.
 */

import initWasm, { UnboundedStreamScanner } from '@ifc-lite/wasm';
import { EntityBlockIndex } from './entity-block-index.js';
import { detectUnitsFromHeadTail } from './step-record-decode.js';
import type { UnboundedTileMeta } from './tile-codec.js';
import { postWorkerMessage } from './worker-post.js';

const READ_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MiB bounded read window
const SCOUT_HEAD_BYTES = 16 * 1024 * 1024;
const SCOUT_TAIL_BYTES = 4 * 1024 * 1024;
const STRIPE_HASH_BYTES = 64 * 1024 * 1024;
const MAX_ACTIVE_CELLS = 40_000;
const MAX_SCOUT_FIRST_PAINT_PRODUCTS = 1024;
const TWO32 = 4294967296;

interface WorkerFileReaderSync {
  readAsArrayBuffer(blob: Blob): ArrayBuffer;
}

interface RawScanChunkOut {
  entityCount: number;
  oversizedIdCount: number;
  blockMinIds: Uint32Array;
  blockMaxIds: Uint32Array;
  blockStartLo: Uint32Array;
  blockStartHi: Uint32Array;
  blockLens: Uint32Array;
  guidHashLo: Uint32Array;
  guidHashHi: Uint32Array;
  guidIds: Uint32Array;
  propKeys: Uint32Array;
  propVals: Uint32Array;
  typeKeys: Uint32Array;
  typeVals: Uint32Array;
  voidKeys: Uint32Array;
  voidVals: Uint32Array;
  styleKeys: Uint32Array;
  styleVals: Uint32Array;
  matKeys: Uint32Array;
  matVals: Uint32Array;
  repMapIds: Uint32Array;
  projectIds: Uint32Array;
  unitAssignIds: Uint32Array;
  prodIds: Uint32Array;
  prodRgba8: Uint32Array;
  prodWorldXyz: Float32Array;
  prodUnresolvedParent: Uint32Array;
  prodRepMapIds: Uint32Array;
  prodStartLo: Uint32Array;
  prodStartHi: Uint32Array;
  prodLens: Uint32Array;
}

let wasmReady = false;
let creditWaiter: (() => void) | null = null;
let creditsAvailable = 0;
let cancelled = false;

async function ensureWasm(wasmModule: WebAssembly.Module | null): Promise<void> {
  if (wasmReady) return;
  if (wasmModule) await initWasm({ module_or_path: wasmModule });
  else await initWasm();
  wasmReady = true;
}

function readFileSliceSync(reader: WorkerFileReaderSync | null, file: File, start: number, end: number): Promise<Uint8Array> | Uint8Array {
  const slice = file.slice(start, end);
  if (reader) return new Uint8Array(reader.readAsArrayBuffer(slice));
  return slice.arrayBuffer().then((b) => new Uint8Array(b));
}

function fastHexHashSample(bytes: Uint8Array): string {
  let h = 0xcbf29ce484222325n;
  const prime = 0x00000100000001b3n;
  const mask = 0xffffffffffffffffn;
  const step = Math.max(1, Math.floor(bytes.length / 2048));
  for (let i = 0; i < bytes.length; i += step) {
    h ^= BigInt(bytes[i]!);
    h = (h * prime) & mask;
  }
  return h.toString(16).padStart(16, '0');
}

function extractPreambleBytes(headBytes: Uint8Array): Uint8Array {
  // Capture STEP HEADER up through `DATA;\n` so SparseSource always has a valid STEP header.
  const limit = Math.min(headBytes.length, 64 * 1024);
  const text = new TextDecoder('latin1').decode(headBytes.subarray(0, limit));
  const m = /DATA\s*;\s*\r?\n?/i.exec(text);
  if (!m) return new TextEncoder().encode('ISO-10303-21;\nHEADER;\nFILE_SCHEMA((\'IFC4\'));\nENDSEC;\nDATA;\n');
  return headBytes.subarray(0, m.index + m[0].length).slice();
}

async function handleScout(file: File, wasmModule: WebAssembly.Module | null): Promise<void> {
  await ensureWasm(wasmModule);
  const FileReaderSyncCtor = (globalThis as { FileReaderSync?: new () => WorkerFileReaderSync }).FileReaderSync;
  const reader = FileReaderSyncCtor ? new FileReaderSyncCtor() : null;
  const headEnd = Math.min(file.size, SCOUT_HEAD_BYTES);
  const headBytes = await readFileSliceSync(reader, file, 0, headEnd);
  const tailStart = Math.max(headEnd, file.size - SCOUT_TAIL_BYTES);
  const tailBytes = tailStart < file.size ? await readFileSliceSync(reader, file, tailStart, file.size) : new Uint8Array(0);

  const units = detectUnitsFromHeadTail(headBytes, tailBytes);
  const preamble = extractPreambleBytes(headBytes);

  // Quick scan of Window 0 to pick RTC origin, first-paint products, blocks, styles, voids, and repMaps.
  const scanner = new UnboundedStreamScanner(false);
  const blocks = new EntityBlockIndex(256);
  const allHeadProductIds: number[] = [];
  const repMapIds = new Set<number>();
  const voidKeys: number[] = [], voidVals: number[] = [];
  const styleKeys: number[] = [], styleVals: number[] = [];
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let rtcSumX = 0, rtcSumY = 0, rtcSumZ = 0, rtcCount = 0;

  try {
    for (let off = 0; off < headBytes.length; off += READ_CHUNK_BYTES) {
      const slice = headBytes.subarray(off, Math.min(headBytes.length, off + READ_CHUNK_BYTES));
      const out = scanner.pushChunk(slice, off >>> 0, Math.floor(off / TWO32) >>> 0) as RawScanChunkOut;
      blocks.appendBatch(out.blockMinIds, out.blockMaxIds, out.blockStartLo, out.blockStartHi, out.blockLens);
      for (let i = 0; i < out.repMapIds.length; i++) repMapIds.add(out.repMapIds[i]!);
      for (let i = 0; i < out.voidKeys.length; i++) { voidKeys.push(out.voidKeys[i]!); voidVals.push(out.voidVals[i]!); }
      for (let i = 0; i < out.styleKeys.length; i++) { styleKeys.push(out.styleKeys[i]!); styleVals.push(out.styleVals[i]!); }
      for (let i = 0; i < out.prodIds.length; i++) {
        allHeadProductIds.push(out.prodIds[i]!);
        const px = out.prodWorldXyz[i * 3]! * units.lengthScale;
        const py = out.prodWorldXyz[i * 3 + 1]! * units.lengthScale;
        const pz = out.prodWorldXyz[i * 3 + 2]! * units.lengthScale;
        if (Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz)) {
          if (rtcCount < 256) { rtcSumX += px; rtcSumY += py; rtcSumZ += pz; rtcCount++; }
          const yx = px, yy = pz, yz = -py;
          if (yx < minX) minX = yx; if (yy < minY) minY = yy; if (yz < minZ) minZ = yz;
          if (yx > maxX) maxX = yx; if (yy > maxY) maxY = yy; if (yz > maxZ) maxZ = yz;
        }
      }
    }
    const tailOut = scanner.finish() as RawScanChunkOut;
    blocks.appendBatch(tailOut.blockMinIds, tailOut.blockMaxIds, tailOut.blockStartLo, tailOut.blockStartHi, tailOut.blockLens);
  } finally {
    scanner.free();
  }

  const rtcZup: [number, number, number] = rtcCount > 0 ? [rtcSumX / rtcCount, rtcSumY / rtcCount, rtcSumZ / rtcCount] : [0, 0, 0];
  const needsShift = Math.hypot(rtcZup[0], rtcZup[1], rtcZup[2]) > 10_000;
  const effRtc: [number, number, number] = needsShift ? rtcZup : [0, 0, 0];
  const serializedBlocks = blocks.finalize();
  const firstProductIds: number[] = [];
  const stride = Math.max(1, Math.floor(allHeadProductIds.length / MAX_SCOUT_FIRST_PAINT_PRODUCTS));
  for (let i = 0; i < allHeadProductIds.length && firstProductIds.length < MAX_SCOUT_FIRST_PAINT_PRODUCTS; i += stride) {
    firstProductIds.push(allHeadProductIds[i]!);
  }
  const prodArr = Uint32Array.from(firstProductIds);
  const repArr = Uint32Array.from(repMapIds);
  const vkArr = Uint32Array.from(voidKeys), vvArr = Uint32Array.from(voidVals);
  const skArr = Uint32Array.from(styleKeys), svArr = Uint32Array.from(styleVals);

  postWorkerMessage({
    kind: 'scoutDone',
    schema: units.schema,
    lengthScale: units.lengthScale,
    planeAngleToRadians: units.planeAngleToRadians,
    rtcZup: effRtc,
    needsShift,
    preamble,
    blocks: serializedBlocks,
    firstProductIds: prodArr,
    repMapIds: repArr,
    voidKeys: vkArr,
    voidVals: vvArr,
    styleKeys: skArr,
    styleVals: svArr,
    window0BoundsMin: Number.isFinite(minX) ? [minX - effRtc[0], minY - effRtc[2], minZ + effRtc[1]] : [-50, -50, -50],
    window0BoundsMax: Number.isFinite(maxX) ? [maxX - effRtc[0], maxY - effRtc[2], maxZ + effRtc[1]] : [50, 50, 50],
  }, [
    preamble.buffer, prodArr.buffer, repArr.buffer, vkArr.buffer, vvArr.buffer, skArr.buffer, svArr.buffer,
    serializedBlocks.minIds.buffer, serializedBlocks.maxIds.buffer, serializedBlocks.startLo.buffer,
    serializedBlocks.startHi.buffer, serializedBlocks.byteLens.buffer, serializedBlocks.prefixMaxIds.buffer,
  ]);
}

async function waitForCredit(): Promise<void> {
  while (creditsAvailable <= 0 && !cancelled) {
    await new Promise<void>((res) => { creditWaiter = res; });
  }
  if (creditsAvailable > 0) creditsAvailable--;
}

async function handleScanFull(msg: {
  file: File;
  wasmModule: WebAssembly.Module | null;
  lengthScale: number;
  rtcZup: [number, number, number];
  needsShift: boolean;
  initialCredits: number;
}): Promise<void> {
  cancelled = false;
  creditsAvailable = Math.max(1, msg.initialCredits | 0);
  await ensureWasm(msg.wasmModule);
  const FileReaderSyncCtor = (globalThis as { FileReaderSync?: new () => WorkerFileReaderSync }).FileReaderSync;
  const reader = FileReaderSyncCtor ? new FileReaderSyncCtor() : null;
  const { file, lengthScale, rtcZup, needsShift } = msg;
  const effRtcX = needsShift ? rtcZup[0] : 0;
  const effRtcY = needsShift ? rtcZup[1] : 0;
  const effRtcZ = needsShift ? rtcZup[2] : 0;

  const scanner = new UnboundedStreamScanner(false);
  const blocks = new EntityBlockIndex(Math.max(256, Math.ceil(file.size / (256 * 1024))));
  const tiles: UnboundedTileMeta[] = [];
  const activeCellToTile = new Map<string, UnboundedTileMeta>();
  const repMapIds = new Set<number>();
  const stripeHashes: string[] = [];
  let tileCellMetres = file.size > 40e9 ? 128 : (file.size > 16e9 ? 64 : (file.size > 4e9 ? 32 : 16));
  const maxProductsPerTile = file.size > 25e9 ? 2048 : 1024;

  let totalEntities = 0;
  let oversizedIdCount = 0;
  let totalProducts = 0;
  let nextStripeHashAt = 0;
  let gMinX = Infinity, gMinY = Infinity, gMinZ = Infinity, gMaxX = -Infinity, gMaxY = -Infinity, gMaxZ = -Infinity;
  let lastProgressMs = performance.now();

  try {
    for (let off = 0; off < file.size && !cancelled; off += READ_CHUNK_BYTES) {
      await waitForCredit();
      if (cancelled) break;
      const end = Math.min(file.size, off + READ_CHUNK_BYTES);
      const bytes = await readFileSliceSync(reader, file, off, end);
      if (off >= nextStripeHashAt) {
        stripeHashes.push(fastHexHashSample(bytes));
        nextStripeHashAt += STRIPE_HASH_BYTES;
      }

      const out = scanner.pushChunk(bytes, off >>> 0, Math.floor(off / TWO32) >>> 0) as RawScanChunkOut;
      totalEntities += out.entityCount;
      oversizedIdCount += out.oversizedIdCount;
      blocks.appendBatch(out.blockMinIds, out.blockMaxIds, out.blockStartLo, out.blockStartHi, out.blockLens);
      for (let i = 0; i < out.repMapIds.length; i++) repMapIds.add(out.repMapIds[i]!);

      // Assign each geometry product to a bounded spatial leaf tile (<= 1,024 products/tile).
      const prodN = out.prodIds.length;
      const tileKeys = new Uint32Array(prodN);
      const tileProdIds = new Uint32Array(prodN);
      for (let i = 0; i < prodN; i++) {
        const pid = out.prodIds[i]! >>> 0;
        const rgba8 = out.prodRgba8[i]! >>> 0;
        const wx = out.prodWorldXyz[i * 3]! * lengthScale - effRtcX;
        const wy = out.prodWorldXyz[i * 3 + 1]! * lengthScale - effRtcY;
        const wz = out.prodWorldXyz[i * 3 + 2]! * lengthScale - effRtcZ;
        // Convert Z-up -> Y-up
        const yx = Number.isFinite(wx) ? wx : 0;
        const yy = Number.isFinite(wz) ? wz : 0;
        const yz = Number.isFinite(wy) ? -wy : 0;
        const unres = out.prodUnresolvedParent[i]! >>> 0;
        const cellKey = unres !== 0
          ? `u:${unres}`
          : `${Math.floor(yx / tileCellMetres)},${Math.floor(yy / tileCellMetres)},${Math.floor(yz / tileCellMetres)}`;
        const prevTile = activeCellToTile.get(cellKey);
        let tile = prevTile;
        if (!tile || tile.productCount >= maxProductsPerTile) {
          if (activeCellToTile.size >= MAX_ACTIVE_CELLS) {
            activeCellToTile.clear();
            tileCellMetres = Math.min(512, tileCellMetres * 2);
          }
          const isOverflowSibling = prevTile !== undefined;
          tile = {
            tileId: tiles.length + 1,
            // Only the primary tile in a spatial voxel carries an HLOD box so
            // overflow siblings never paint solid cubes over meshed geometry.
            min: isOverflowSibling ? [yx, yy, yz] : [yx - 1.5, yy - 1.5, yz - 1.5],
            max: isOverflowSibling ? [yx, yy, yz] : [yx + 1.5, yy + 1.5, yz + 1.5],
            productCount: 0,
            rgba8,
            sampleProductId: pid,
          };
          tiles.push(tile);
          activeCellToTile.set(cellKey, tile);
        }
        tile.productCount++;
        if (tile.max[0] > tile.min[0]) {
          if (yx - 1.5 < tile.min[0]) tile.min[0] = yx - 1.5;
          if (yy - 1.5 < tile.min[1]) tile.min[1] = yy - 1.5;
          if (yz - 1.5 < tile.min[2]) tile.min[2] = yz - 1.5;
          if (yx + 1.5 > tile.max[0]) tile.max[0] = yx + 1.5;
          if (yy + 1.5 > tile.max[1]) tile.max[1] = yy + 1.5;
          if (yz + 1.5 > tile.max[2]) tile.max[2] = yz + 1.5;
        }
        if (yx - 1.5 < gMinX) gMinX = yx - 1.5; if (yy - 1.5 < gMinY) gMinY = yy - 1.5; if (yz - 1.5 < gMinZ) gMinZ = yz - 1.5;
        if (yx + 1.5 > gMaxX) gMaxX = yx + 1.5; if (yy + 1.5 > gMaxY) gMaxY = yy + 1.5; if (yz + 1.5 > gMaxZ) gMaxZ = yz + 1.5;
        tileKeys[i] = tile.tileId;
        tileProdIds[i] = pid;
      }
      totalProducts += prodN;

      const transfers: Transferable[] = [
        out.guidHashLo.buffer, out.guidHashHi.buffer, out.guidIds.buffer,
        out.propKeys.buffer, out.propVals.buffer, out.typeKeys.buffer, out.typeVals.buffer,
        out.voidKeys.buffer, out.voidVals.buffer, out.styleKeys.buffer, out.styleVals.buffer,
        out.matKeys.buffer, out.matVals.buffer, tileKeys.buffer, tileProdIds.buffer,
      ];
      postWorkerMessage({
        kind: 'scanBatch',
        bytesScanned: end,
        totalEntities,
        totalProducts,
        tileCount: tiles.length,
        guidHashLo: out.guidHashLo, guidHashHi: out.guidHashHi, guidIds: out.guidIds,
        propKeys: out.propKeys, propVals: out.propVals,
        typeKeys: out.typeKeys, typeVals: out.typeVals,
        voidKeys: out.voidKeys, voidVals: out.voidVals,
        styleKeys: out.styleKeys, styleVals: out.styleVals,
        matKeys: out.matKeys, matVals: out.matVals,
        tileKeys, tileProductIds: tileProdIds,
      }, transfers);

      const now = performance.now();
      if (now - lastProgressMs >= 500) {
        lastProgressMs = now;
        self.postMessage({ kind: 'scanProgress', bytesScanned: end, fileSize: file.size, totalEntities, totalProducts, tileCount: tiles.length });
      }
    }

    if (!cancelled) {
      const tailOut = scanner.finish() as RawScanChunkOut;
      blocks.appendBatch(tailOut.blockMinIds, tailOut.blockMaxIds, tailOut.blockStartLo, tailOut.blockStartHi, tailOut.blockLens);
      const serializedBlocks = blocks.finalize();
      const repArr = Uint32Array.from(repMapIds);
      postWorkerMessage({
        kind: 'scanComplete',
        totalEntities,
        oversizedIdCount,
        totalProducts,
        stripeHashes,
        knownRepMapIds: repArr,
        blocks: serializedBlocks,
        tiles,
        boundsMinYup: Number.isFinite(gMinX) ? [gMinX, gMinY, gMinZ] : [-50, -50, -50],
        boundsMaxYup: Number.isFinite(gMaxX) ? [gMaxX, gMaxY, gMaxZ] : [50, 50, 50],
      }, [
        repArr.buffer,
        serializedBlocks.minIds.buffer, serializedBlocks.maxIds.buffer, serializedBlocks.startLo.buffer,
        serializedBlocks.startHi.buffer, serializedBlocks.byteLens.buffer, serializedBlocks.prefixMaxIds.buffer,
      ]);
    }
  } finally {
    scanner.free();
  }
}

type ScannerInMessage =
  | { kind: 'credit'; count?: number }
  | { kind: 'cancel' }
  | { kind: 'scout'; file: File; wasmModule?: WebAssembly.Module | null }
  | ({ kind: 'scanFull' } & Parameters<typeof handleScanFull>[0]);

self.onmessage = async (ev: MessageEvent<ScannerInMessage>) => {
  const msg = ev.data;
  try {
    if (msg.kind === 'credit') {
      creditsAvailable += msg.count ?? 1;
      if (creditWaiter) { const w = creditWaiter; creditWaiter = null; w(); }
    } else if (msg.kind === 'cancel') {
      cancelled = true;
      if (creditWaiter) { const w = creditWaiter; creditWaiter = null; w(); }
    } else if (msg.kind === 'scout') {
      await handleScout(msg.file, msg.wasmModule ?? null);
    } else if (msg.kind === 'scanFull') {
      await handleScanFull(msg);
    }
  } catch (err) {
    postWorkerMessage({ kind: 'error', error: err instanceof Error ? err.message : String(err) });
  }
};
