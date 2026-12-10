/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Dedicated Web Worker for 1 GB+ clash detection.
 *
 * Uses pure Transferable ArrayBuffers (zero SharedArrayBuffer requirement so
 * Chromium & Firefox work identically whether crossOriginIsolated is true or
 * false). Supports compiled WebAssembly.Module sharing via `initSync` with
 * automatic async `init()` URL fallback, and reports exact WASM linear memory
 * bytes (`InitOutput.memory.buffer.byteLength`) after every chunk so the pool
 * can recycle workers past 128 MiB.
 */

import init, * as IfcWasm from '@ifc-lite/wasm';

interface ClashChunkWorkerLike {
  setMaxBvhBytes(maxBvhBytes: number): void;
  registerPrototypes(
    positions: Float32Array,
    posRanges: Uint32Array,
    indices: Uint32Array,
    idxRanges: Uint32Array,
  ): void;
  broadInit(
    aabbsF64: Float64Array,
    objectIds: Uint32Array | undefined,
    groupA: Uint32Array,
    groupB: Uint32Array | undefined,
    margin: number,
    maxPairs: number,
  ): void;
  broadNextPage(pageLimit: number): Uint32Array;
  broadDispose(): void;
  runChunk(
    flatPositions: Float32Array,
    flatPosRanges: Uint32Array,
    flatIndices: Uint32Array,
    flatIdxRanges: Uint32Array,
    instProtoIds: Uint32Array,
    instMat3: Float32Array,
    instOrigins: Float64Array,
    elemSlots: Uint32Array,
    pairA: Uint32Array,
    pairB: Uint32Array,
    origPairIdx: Uint32Array,
    isSelfRule: boolean,
    mode: number,
    tolerance: number,
    clearance: number,
    reportTouch: boolean,
  ): Uint32Array;
  takeChunkFloats(): Float64Array;
  dupSweep(
    aabbsF64: Float64Array,
    objectIds: Uint32Array | undefined,
    positionTolerance: number,
    exactTolerance: number,
    legacyIou: boolean,
    iouThreshold: number,
    exactThreshold: number,
  ): Uint32Array;
  free(): void;
}

interface ClashWasmExports {
  initSync: (opts: { module: WebAssembly.Module }) => { memory: WebAssembly.Memory };
  ClashChunkWorker?: new (maxBvhBytes: number) => ClashChunkWorkerLike;
}

export type ClashWorkerRequest =
  | { type: 'init'; id: number; wasmModule?: WebAssembly.Module; maxBvhBytes: number }
  | {
      type: 'registerPrototypes';
      id: number;
      positions: Float32Array;
      posRanges: Uint32Array;
      indices: Uint32Array;
      idxRanges: Uint32Array;
    }
  | {
      type: 'broadSetCatalog';
      id: number;
      aabbsF64: Float64Array;
      objectIds?: Uint32Array;
    }
  | { type: 'broadClearCatalog'; id: number }
  | {
      type: 'broadInit';
      id: number;
      aabbsF64?: Float64Array;
      objectIds?: Uint32Array;
      groupA: Uint32Array;
      groupB?: Uint32Array;
      margin: number;
      maxPairs: number;
    }
  | { type: 'broadNextPage'; id: number; pageLimit: number }
  | { type: 'broadDispose'; id: number }
  | {
      type: 'runChunk';
      id: number;
      maxBvhBytes: number;
      flatPositions: Float32Array;
      flatPosRanges: Uint32Array;
      flatIndices: Uint32Array;
      flatIdxRanges: Uint32Array;
      instProtoIds: Uint32Array;
      instMat3: Float32Array;
      instOrigins: Float64Array;
      elemSlots: Uint32Array;
      pairA: Uint32Array;
      pairB: Uint32Array;
      origPairIdx: Uint32Array;
      isSelfRule: boolean;
      mode: number;
      tolerance: number;
      clearance: number;
      reportTouch: boolean;
    }
  | {
      type: 'dupSweep';
      id: number;
      aabbsF64: Float64Array;
      objectIds?: Uint32Array;
      positionTolerance: number;
      exactTolerance: number;
      legacyIou: boolean;
      iouThreshold: number;
      exactThreshold: number;
    };

export type ClashWorkerResponse =
  | { type: 'ready'; id: number; wasmMemoryBytes: number }
  | { type: 'ack'; id: number; wasmMemoryBytes: number }
  | {
      type: 'broadPage';
      id: number;
      pairs: Uint32Array;
      startOrdinal: number;
      accepted: number;
      dropped: number;
      done: boolean;
      wasmMemoryBytes: number;
    }
  | {
      type: 'chunkResult';
      id: number;
      /** Packed `[candidatesExamined, invalidElements, count, origIdx0, statusAndKind0, ...]`. */
      meta: Uint32Array;
      /** Packed `count * 11` floats `[dist, depthFloor, px, py, pz, minx..maxz]`. */
      floats: Float64Array;
      wasmMemoryBytes: number;
    }
  | { type: 'dupResult'; id: number; packed: Uint32Array; wasmMemoryBytes: number }
  | { type: 'error'; id: number; message: string; initFailed?: boolean };

const wasmExports = IfcWasm as ClashWasmExports;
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
  if (transfer && transfer.length > 0) {
    workerScope.postMessage?.(msg, transfer);
  } else {
    workerScope.postMessage?.(msg);
  }
}

if (typeof workerScope.window === 'undefined' && typeof workerScope.postMessage === 'function') {
  workerScope.onmessage = async (event: MessageEvent<ClashWorkerRequest>) => {
    const req = event.data;
    if (!req) return;
    try {
      if (req.type === 'init') {
        if (req.wasmModule) {
          const out = wasmExports.initSync({ module: req.wasmModule });
          wasmMemory = out.memory;
        } else {
          const out = await init();
          wasmMemory = out.memory;
        }
        const WorkerCtor = wasmExports.ClashChunkWorker;
        if (!WorkerCtor) {
          throw new Error('WASM build does not export ClashChunkWorker');
        }
        chunkWorker?.free();
        chunkWorker = new WorkerCtor(req.maxBvhBytes);
        send({ type: 'ready', id: req.id, wasmMemoryBytes: currentWasmBytes() });
        return;
      }

      if (!chunkWorker) throw new Error('Clash worker not initialized');

      if (req.type === 'registerPrototypes') {
        chunkWorker.registerPrototypes(req.positions, req.posRanges, req.indices, req.idxRanges);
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
        chunkWorker.broadInit(
          aabbs,
          req.objectIds ?? cachedBroadObjectIds,
          req.groupA,
          req.groupB,
          req.margin,
          req.maxPairs,
        );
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
          {
            type: 'broadPage',
            id: req.id,
            pairs,
            startOrdinal,
            accepted,
            dropped,
            done,
            wasmMemoryBytes: currentWasmBytes(),
          },
          [pairs.buffer],
        );
        return;
      }

      if (req.type === 'broadDispose') {
        chunkWorker.broadDispose();
        send({ type: 'ack', id: req.id, wasmMemoryBytes: currentWasmBytes() });
        return;
      }

      if (req.type === 'runChunk') {
        chunkWorker.setMaxBvhBytes(req.maxBvhBytes);
        const meta = chunkWorker.runChunk(
          req.flatPositions,
          req.flatPosRanges,
          req.flatIndices,
          req.flatIdxRanges,
          req.instProtoIds,
          req.instMat3,
          req.instOrigins,
          req.elemSlots,
          req.pairA,
          req.pairB,
          req.origPairIdx,
          req.isSelfRule,
          req.mode,
          req.tolerance,
          req.clearance,
          req.reportTouch,
        );
        const floats = chunkWorker.takeChunkFloats();
        send(
          {
            type: 'chunkResult',
            id: req.id,
            meta,
            floats,
            wasmMemoryBytes: currentWasmBytes(),
          },
          [meta.buffer, floats.buffer],
        );
        return;
      }

      if (req.type === 'dupSweep') {
        const packed = chunkWorker.dupSweep(
          req.aabbsF64,
          req.objectIds,
          req.positionTolerance,
          req.exactTolerance,
          req.legacyIou,
          req.iouThreshold,
          req.exactThreshold,
        );
        send(
          { type: 'dupResult', id: req.id, packed, wasmMemoryBytes: currentWasmBytes() },
          [packed.buffer],
        );
      }
    } catch (err) {
      send({
        type: 'error',
        id: req.id,
        message: err instanceof Error ? err.message : String(err),
        initFailed: req.type === 'init',
      });
    }
  };
}
