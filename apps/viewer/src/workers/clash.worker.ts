/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Dedicated Web Worker for 1 GB+ clash detection.
 *
 * Uses pure Transferable ArrayBuffers (zero SharedArrayBuffer requirement so
 * Chromium & Firefox work identically whether crossOriginIsolated is true or
 * false), supports compiled WebAssembly.Module sharing via `initSync` with
 * automatic async `init()` fallback, reports exact WASM linear memory bytes
 * after every chunk, and returns chunk geometry ArrayBuffers for main-thread
 * ping-pong reuse.
 */

import init, * as IfcWasm from '@ifc-lite/wasm';
import { findDuplicateCandidatesF64 } from '../lib/clash/clash-dup-sweep';

interface ClashChunkWorkerLike {
  registerPrototypes(positions: Float32Array, indices: Uint32Array, ranges: Uint32Array): void;
  broadInit(aabbsF64: Float64Array, packed: Uint32Array, margin: number): void;
  broadNextPage(pageLimit: number): Uint32Array;
  runChunk(
    flatPositions: Float32Array, flatIndices: Uint32Array, packed: Uint32Array,
    instMat3: Float32Array, instOrigins: Float64Array, tolerance: number, clearance: number,
  ): Uint32Array;
  takeChunkFloats(): Float64Array;
  free(): void;
}

interface ClashWasmExports {
  initSync: (opts: { module: WebAssembly.Module }) => { memory: WebAssembly.Memory };
  ClashChunkWorker?: new (maxBvhBytes: number) => ClashChunkWorkerLike;
}

export type ClashWorkerRequest =
  | { type: 'init'; id: number; wasmModule?: WebAssembly.Module; maxBvhBytes: number; skipWasm?: boolean }
  | { type: 'registerPrototypes'; id: number; positions: Float32Array; posRanges: Uint32Array; indices: Uint32Array; idxRanges: Uint32Array }
  | { type: 'broadSetCatalog'; id: number; aabbsF64: Float64Array; objectIds?: Uint32Array }
  | { type: 'broadClearCatalog'; id: number }
  | { type: 'broadInit'; id: number; aabbsF64?: Float64Array; objectIds?: Uint32Array; groupA: Uint32Array; groupB?: Uint32Array; margin: number; maxPairs: number }
  | { type: 'broadNextPage'; id: number; pageLimit: number }
  | { type: 'broadDispose'; id: number }
  | {
      type: 'dupSweep'; id: number;
      aabbsF64: Float64Array; objectIds?: Uint32Array;
      positionTolerance: number; exactTolerance: number;
      legacyIou: boolean; iouThreshold: number; exactThreshold: number;
    }
  | {
      type: 'runChunk'; id: number; maxBvhBytes: number;
      flatPositions: Float32Array<ArrayBuffer>; flatPosRanges: Uint32Array<ArrayBuffer>;
      flatIndices: Uint32Array<ArrayBuffer>; flatIdxRanges: Uint32Array<ArrayBuffer>;
      instProtoIds: Uint32Array<ArrayBuffer>; instMat3: Float32Array<ArrayBuffer>; instOrigins: Float64Array<ArrayBuffer>;
      elemSlots: Uint32Array<ArrayBuffer>; pairA: Uint32Array<ArrayBuffer>; pairB: Uint32Array<ArrayBuffer>; origPairIdx: Uint32Array<ArrayBuffer>;
      isSelfRule: boolean; mode: number; tolerance: number; clearance: number; reportTouch: boolean;
    };

export type ClashWorkerResponse =
  | { type: 'ready'; id: number; wasmMemoryBytes: number }
  | { type: 'ack'; id: number; wasmMemoryBytes: number }
  | { type: 'broadPage'; id: number; pairs: Uint32Array; startOrdinal: number; accepted: number; dropped: number; done: boolean; wasmMemoryBytes: number }
  | { type: 'dupResult'; id: number; packed: Uint32Array; wasmMemoryBytes: number }
  | {
      type: 'chunkResult'; id: number;
      meta: Uint32Array; floats: Float64Array;
      recycledPos?: ArrayBuffer; recycledIdx?: ArrayBuffer;
      wasmMemoryBytes: number;
    }
  | { type: 'error'; id: number; message: string; initFailed?: boolean };

const wasmExports = IfcWasm as ClashWasmExports;
const EMPTY_F64 = new Float64Array(0);
const EMPTY_BROAD_PACKED = new Uint32Array(5);
let wasmMemory: WebAssembly.Memory | null = null;
let chunkWorker: ClashChunkWorkerLike | null = null;
let cachedBroadAabbs: Float64Array | null = null;
let cachedBroadObjectIds: Uint32Array | undefined;

function currentWasmBytes(): number {
  return wasmMemory ? wasmMemory.buffer.byteLength : 0;
}

const workerScope = globalThis as {
  window?: unknown;
  postMessage?: (msg: ClashWorkerResponse, transfer?: Transferable[]) => void;
  onmessage?: ((ev: MessageEvent<ClashWorkerRequest>) => void) | null;
};

function send(msg: ClashWorkerResponse, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) workerScope.postMessage?.(msg, transfer);
  else workerScope.postMessage?.(msg);
}

if (typeof workerScope.window === 'undefined' && typeof workerScope.postMessage === 'function') {
  workerScope.onmessage = async (event: MessageEvent<ClashWorkerRequest>) => {
    const req = event.data;
    if (!req) return;
    try {
      if (req.type === 'init') {
        if (req.skipWasm) {
          send({ type: 'ready', id: req.id, wasmMemoryBytes: currentWasmBytes() });
          return;
        }
        const out = req.wasmModule ? wasmExports.initSync({ module: req.wasmModule }) : await init();
        wasmMemory = out.memory;
        const WorkerCtor = wasmExports.ClashChunkWorker;
        if (!WorkerCtor) throw new Error('WASM build does not export ClashChunkWorker');
        chunkWorker?.free();
        chunkWorker = new WorkerCtor(req.maxBvhBytes);
        send({ type: 'ready', id: req.id, wasmMemoryBytes: currentWasmBytes() });
        return;
      }

      if (req.type === 'dupSweep') {
        const packed = findDuplicateCandidatesF64(
          req.aabbsF64, req.objectIds,
          req.positionTolerance, req.exactTolerance,
          req.legacyIou, req.iouThreshold, req.exactThreshold,
        );
        send({ type: 'dupResult', id: req.id, packed, wasmMemoryBytes: currentWasmBytes() }, [packed.buffer]);
        return;
      }

      if (!chunkWorker) throw new Error('Clash worker not initialized');

      if (req.type === 'registerPrototypes') {
        const count = req.posRanges.length >>> 1;
        const ranges = new Uint32Array(1 + req.posRanges.length + req.idxRanges.length);
        ranges[0] = count;
        ranges.set(req.posRanges, 1);
        ranges.set(req.idxRanges, 1 + req.posRanges.length);
        chunkWorker.registerPrototypes(req.positions, req.indices, ranges);
        send({ type: 'ack', id: req.id, wasmMemoryBytes: currentWasmBytes() });
        return;
      }

      if (req.type === 'broadSetCatalog') {
        cachedBroadAabbs = req.aabbsF64;
        cachedBroadObjectIds = req.objectIds;
        send({ type: 'ack', id: req.id, wasmMemoryBytes: currentWasmBytes() });
        return;
      }

      if (req.type === 'broadClearCatalog') {
        cachedBroadAabbs = null;
        cachedBroadObjectIds = undefined;
        send({ type: 'ack', id: req.id, wasmMemoryBytes: currentWasmBytes() });
        return;
      }

      if (req.type === 'broadInit') {
        const aabbs = req.aabbsF64 ?? cachedBroadAabbs;
        if (!aabbs) throw new Error('Broad-phase catalog bounds not loaded');
        const objIds = req.objectIds ?? cachedBroadObjectIds;
        const objLen = objIds ? objIds.length : 0;
        const aLen = req.groupA.length;
        const bLen = req.groupB ? req.groupB.length : 0;
        const packed = new Uint32Array(5 + objLen + aLen + bLen);
        packed[0] = objLen; packed[1] = aLen; packed[2] = bLen;
        packed[3] = req.groupB ? 1 : 0; packed[4] = req.maxPairs >>> 0;
        let off = 5;
        if (objIds) { packed.set(objIds, off); off += objLen; }
        packed.set(req.groupA, off); off += aLen;
        if (req.groupB) packed.set(req.groupB, off);
        chunkWorker.broadInit(aabbs, packed, req.margin);
        send({ type: 'ack', id: req.id, wasmMemoryBytes: currentWasmBytes() });
        return;
      }

      if (req.type === 'broadNextPage') {
        const packed = chunkWorker.broadNextPage(req.pageLimit);
        const startOrdinal = packed[0] ?? 0;
        const accepted = packed[1] ?? 0;
        const dropped = packed[2] ?? 0;
        const done = (packed[3] ?? 1) !== 0;
        const pairs = packed.slice(4);
        send(
          { type: 'broadPage', id: req.id, pairs, startOrdinal, accepted, dropped, done, wasmMemoryBytes: currentWasmBytes() },
          [pairs.buffer],
        );
        return;
      }

      if (req.type === 'broadDispose') {
        chunkWorker.broadInit(EMPTY_F64, EMPTY_BROAD_PACKED, 0);
        send({ type: 'ack', id: req.id, wasmMemoryBytes: currentWasmBytes() });
        return;
      }

      if (req.type === 'runChunk') {
        const pairN = req.pairA.length;
        const flags = (req.isSelfRule ? 1 : 0) | (req.mode === 1 ? 2 : 0) | (req.reportTouch ? 4 : 0);
        const packed = new Uint32Array(
          6 + req.flatPosRanges.length + req.flatIdxRanges.length + req.instProtoIds.length + req.elemSlots.length + pairN * 3,
        );
        packed[0] = req.flatPosRanges.length;
        packed[1] = req.flatIdxRanges.length;
        packed[2] = req.instProtoIds.length;
        packed[3] = req.elemSlots.length;
        packed[4] = pairN;
        packed[5] = flags;
        let off = 6;
        packed.set(req.flatPosRanges, off); off += req.flatPosRanges.length;
        packed.set(req.flatIdxRanges, off); off += req.flatIdxRanges.length;
        packed.set(req.instProtoIds, off); off += req.instProtoIds.length;
        packed.set(req.elemSlots, off); off += req.elemSlots.length;
        packed.set(req.pairA, off); off += pairN;
        packed.set(req.pairB, off); off += pairN;
        packed.set(req.origPairIdx, off);

        const meta = chunkWorker.runChunk(
          req.flatPositions, req.flatIndices, packed,
          req.instMat3, req.instOrigins, req.tolerance, req.clearance,
        );
        const floats = chunkWorker.takeChunkFloats();
        const transfer: Transferable[] = [meta.buffer, floats.buffer];
        const recycledPos = req.flatPositions.buffer.byteLength > 0 ? req.flatPositions.buffer : undefined;
        const recycledIdx = req.flatIndices.buffer.byteLength > 0 ? req.flatIndices.buffer : undefined;
        if (recycledPos) transfer.push(recycledPos);
        if (recycledIdx && recycledIdx !== recycledPos) transfer.push(recycledIdx);
        send(
          { type: 'chunkResult', id: req.id, meta, floats, recycledPos, recycledIdx, wasmMemoryBytes: currentWasmBytes() },
          transfer,
        );
      }
    } catch (err) {
      send({
        type: 'error', id: req.id,
        message: err instanceof Error ? err.message : String(err),
        initFailed: req.type === 'init',
      });
    }
  };
}
