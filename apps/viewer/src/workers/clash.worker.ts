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

interface ClashBroadPageLike {
  takePairs(): Uint32Array;
  readonly startOrdinal: number;
  readonly accepted: number;
  readonly dropped: number;
  readonly done: boolean;
  free(): void;
}

interface ClashBroadCursorLike {
  isDone(): boolean;
  nextPage(pageLimit: number): ClashBroadPageLike;
  free(): void;
}

interface ClashChunkResultLike {
  takeOrigPairIdx(): Uint32Array;
  takeStatus(): Uint8Array;
  takeDistance(): Float64Array;
  takeDistanceKind(): Uint8Array;
  takeDepthFloor(): Float64Array;
  takePoints(): Float64Array;
  takeBounds(): Float64Array;
  readonly candidatesExamined: number;
  readonly invalidElements: number;
  free(): void;
}

interface ClashChunkWorkerLike {
  setMaxBvhBytes(maxBvhBytes: number): void;
  registerPrototypes(
    positions: Float32Array,
    posRanges: Uint32Array,
    indices: Uint32Array,
    idxRanges: Uint32Array,
  ): void;
  runChunk(
    flatPositions: Float32Array,
    flatPosRanges: Uint32Array,
    flatIndices: Float32Array,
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
  ): ClashChunkResultLike;
  free(): void;
}

interface ClashWasmExports {
  initSync: (opts: { module: WebAssembly.Module }) => { memory: WebAssembly.Memory };
  ClashBroadCursor?: new (
    aabbsF64: Float64Array,
    objectIds: Uint32Array | undefined,
    groupA: Uint32Array,
    groupB: Uint32Array | undefined,
    margin: number,
    maxPairs: number,
  ) => ClashBroadCursorLike;
  ClashChunkWorker?: new (maxBvhBytes: number) => ClashChunkWorkerLike;
  findDuplicatesSweep?: (
    aabbsF64: Float64Array,
    objectIds: Uint32Array | undefined,
    positionTolerance: number,
    exactTolerance: number,
    legacyIou: boolean,
    iouThreshold: number,
    exactThreshold: number,
  ) => Uint32Array;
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
      type: 'broadInit';
      id: number;
      aabbsF64: Float64Array;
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
      origPairIdx: Uint32Array;
      status: Uint8Array;
      distance: Float64Array;
      distanceKind: Uint8Array;
      depthFloor: Float64Array;
      points: Float64Array;
      bounds: Float64Array;
      candidatesExamined: number;
      invalidElements: number;
      wasmMemoryBytes: number;
    }
  | { type: 'dupResult'; id: number; packed: Uint32Array; wasmMemoryBytes: number }
  | { type: 'error'; id: number; message: string; initFailed?: boolean };

const wasmExports = IfcWasm as ClashWasmExports;
let wasmMemory: WebAssembly.Memory | null = null;
let chunkWorker: ClashChunkWorkerLike | null = null;
let broadCursor: ClashBroadCursorLike | null = null;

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

      if (req.type === 'registerPrototypes') {
        if (!chunkWorker) throw new Error('Clash worker not initialized');
        chunkWorker.registerPrototypes(req.positions, req.posRanges, req.indices, req.idxRanges);
        send({ type: 'ack', id: req.id, wasmMemoryBytes: currentWasmBytes() });
        return;
      }

      if (req.type === 'broadInit') {
        const CursorCtor = wasmExports.ClashBroadCursor;
        if (!CursorCtor) throw new Error('WASM build does not export ClashBroadCursor');
        broadCursor?.free();
        broadCursor = new CursorCtor(
          req.aabbsF64,
          req.objectIds,
          req.groupA,
          req.groupB,
          req.margin,
          req.maxPairs,
        );
        send({ type: 'ack', id: req.id, wasmMemoryBytes: currentWasmBytes() });
        return;
      }

      if (req.type === 'broadNextPage') {
        if (!broadCursor) throw new Error('Broad cursor not initialized');
        const page = broadCursor.nextPage(req.pageLimit);
        let pairs: Uint32Array;
        let startOrdinal: number;
        let accepted: number;
        let dropped: number;
        let done: boolean;
        try {
          pairs = page.takePairs();
          startOrdinal = page.startOrdinal;
          accepted = page.accepted;
          dropped = page.dropped;
          done = page.done;
        } finally {
          page.free();
        }
        if (done) {
          broadCursor.free();
          broadCursor = null;
        }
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
        broadCursor?.free();
        broadCursor = null;
        send({ type: 'ack', id: req.id, wasmMemoryBytes: currentWasmBytes() });
        return;
      }

      if (req.type === 'runChunk') {
        if (!chunkWorker) throw new Error('Clash worker not initialized');
        chunkWorker.setMaxBvhBytes(req.maxBvhBytes);
        const res = chunkWorker.runChunk(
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
        let origPairIdx: Uint32Array;
        let status: Uint8Array;
        let distance: Float64Array;
        let distanceKind: Uint8Array;
        let depthFloor: Float64Array;
        let points: Float64Array;
        let bounds: Float64Array;
        let candidatesExamined: number;
        let invalidElements: number;
        try {
          origPairIdx = res.takeOrigPairIdx();
          status = res.takeStatus();
          distance = res.takeDistance();
          distanceKind = res.takeDistanceKind();
          depthFloor = res.takeDepthFloor();
          points = res.takePoints();
          bounds = res.takeBounds();
          candidatesExamined = res.candidatesExamined;
          invalidElements = res.invalidElements;
        } finally {
          res.free();
        }
        send(
          {
            type: 'chunkResult',
            id: req.id,
            origPairIdx,
            status,
            distance,
            distanceKind,
            depthFloor,
            points,
            bounds,
            candidatesExamined,
            invalidElements,
            wasmMemoryBytes: currentWasmBytes(),
          },
          [
            origPairIdx.buffer,
            status.buffer,
            distance.buffer,
            distanceKind.buffer,
            depthFloor.buffer,
            points.buffer,
            bounds.buffer,
          ],
        );
        return;
      }

      if (req.type === 'dupSweep') {
        const sweepFn = wasmExports.findDuplicatesSweep;
        if (!sweepFn) throw new Error('WASM build does not export findDuplicatesSweep');
        const packed = sweepFn(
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
