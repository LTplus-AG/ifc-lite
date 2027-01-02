/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { collectTransferableBuffers, postWorkerMessage } from './worker-post.js';
import { publishPrepassFingerprint, runPrepassWithFingerprint } from './prepass-source-fingerprint.js';
import { canReuseWorkerSource, type BytePrepassApi, type SourcePrepassApi, type FinalizeStyleArgs } from './worker-prepass-source.js';
import { checkEmptyGeometryInput } from './empty-geometry-input.js';
import { largeFilePrepassError } from './huge-file-error.js';
import { isWasmRuntimeTrap } from './wasm-runtime-trap.js';
import { isColumnLengthRefusal } from './wasm-column-refusal.js';
import { annotatePrepassComplete } from './omitted-type-records.js'; // F2 #8341
import type { IfcAPIWithPrepassColumns } from './global-instance-plan.js';
import { scanShardWindowedOn, type GeometryWorkerShardRefusedMessage, type ShardScanApi, type ShardScanColumns } from './shard-window-scan.js';
import type { FileShardScanResult } from './shard-file-scan.js'; // out-of-core-only modules load lazily
import type { IfcAPI } from '@ifc-lite/wasm';
import { countCopy, postPrepassEvent, traceGeometryWorkerMessage } from './worker-trace.js';
import type { GeometryWorkerRequest, GeometryWorkerShardResultMessage, GeometryWorkerStylesShardResultMessage } from './geometry-worker-protocol.js';

/** `setSourceBytes` is optional: absent on wasm builds predating the setter. */
type SourceBytesApi = Partial<Pick<IfcAPI, 'setSourceBytes'>>;
// Serial scans and batches already receive private bytes on non-isolated hosts.
function viewSharedBytes(sharedBuffer: ArrayBufferLike): Uint8Array {
  return new Uint8Array(sharedBuffer);
}

/** Fallback path: copy SAB into a fresh ArrayBuffer-backed Uint8Array. */
export function materialiseSharedBytes(sharedBuffer: ArrayBufferLike): Uint8Array {
  const local = new Uint8Array(sharedBuffer.byteLength);
  local.set(countCopy('source.materialise', new Uint8Array(sharedBuffer)));
  return local;
}
/** The pre-pass emits `sparse-facts` only for an out-of-core load; a reused worker is told either way. */
function applyEmitSparseFacts(ifcApi: IfcAPI, on: boolean): void {
  if (typeof ifcApi.setEmitSparseFacts === 'function') ifcApi.setEmitSparseFacts(on);
  else if (on) throw new Error('Out-of-core geometry requires a WASM build with sparse pre-pass support');
}

function postShardResult(shardIndex: number, shard: ShardScanColumns | FileShardScanResult | null): void {
  if (!shard) return postWorkerMessage({ type: 'shard-result', shardIndex, windowRefused: true } satisfies GeometryWorkerShardRefusedMessage);
  const { ids, starts, lengths, classes, handoff, oversizedIdStarts, malformedStarts, typeIndices, typeStrings } = shard;
  const fileFields = 'compressedBlocks' in shard
    ? { compressedBlocks: shard.compressedBlocks, blockSizes: shard.blockSizes, storedMask: shard.storedMask, sha256ChunkHexes: shard.sha256ChunkHexes }
    : {};
  const transfers: Transferable[] = [
    ids.buffer, starts.buffer, lengths.buffer, classes.buffer,
    ...(oversizedIdStarts ? [oversizedIdStarts.buffer] : []),
    ...(malformedStarts ? [malformedStarts.buffer] : []),
    ...(typeIndices ? [typeIndices.buffer] : []),
    ...('compressedBlocks' in shard ? [shard.compressedBlocks.buffer, shard.blockSizes.buffer, shard.storedMask.buffer] : []),
  ];
  postWorkerMessage(
    { type: 'shard-result', shardIndex, ids, starts, lengths, classes, handoff, oversizedIdStarts, malformedStarts, typeIndices, typeStrings, ...fileFields } as GeometryWorkerShardResultMessage,
    transfers,
  );
}

/** One source per worker. Reinstall on API replacement and invalidate on load changes. */
export class WorkerPrepass {
  private warned = false;
  private bytes: Uint8Array | null = null;
  private prepared = false;
  private sessionId?: string;
  private installed = false;

  get applied(): boolean { return this.installed; }

  invalidate(bytes = this.bytes): void {
    this.bytes = bytes;
    this.installed = false;
  }

  start(id?: string): void {
    if (!this.prepared || !canReuseWorkerSource(this.sessionId, id)) this.clear();
    this.prepared = false;
    this.sessionId = id;
  }

  clear(): void {
    this.installed = this.prepared = false;
    this.bytes = null;
    this.sessionId = undefined;
  }

  install(ifcApi: SourceBytesApi, bytes = this.bytes): void {
    this.bytes = bytes;
    if (this.applied || !bytes || typeof ifcApi.setSourceBytes !== 'function') return;
    const span = traceGeometryWorkerMessage.begin('worker.sourceInstall');
    try { ifcApi.setSourceBytes(bytes); } finally { traceGeometryWorkerMessage.end(span); }
    this.installed = true;
  }

  private retry(context: string, err: unknown): void {
    if (isWasmRuntimeTrap(err)) throw err;
    if (this.warned) return;
    this.warned = true;
    console.warn(
      `[Worker] ${context} rejected the SAB view ` +
        `(${err instanceof Error ? err.message : String(err)}); retrying with a ` +
        `materialised copy — each retry allocates a full copy of the file ` +
        `(further occurrences suppressed)`,
    );
  }

  stream(ifcApi: IfcAPI, m: Extract<GeometryWorkerRequest, { type: 'prepass-streaming' | 'prepass-streaming-sharded' }>): void {
    (ifcApi as IfcAPIWithPrepassColumns).setGlobalKeyPlanning?.(m.globalInstancing === true);
    postWorkerMessage({ type: 'prepass-progress', phase: 'parsing' });
    const { sharedBuffer, sourceFingerprint } = m;
    applyEmitSparseFacts(ifcApi, m.emitSparseFacts === true);
    let emitted = false;
    const onEvent = (event: unknown) => {
      emitted = true;
      const result = event as { type?: string; totalJobs?: number };
      if (result.type === 'complete' && result.totalJobs === 0) checkEmptyGeometryInput(viewSharedBytes(sharedBuffer));
      annotatePrepassComplete(ifcApi, event);
      publishPrepassFingerprint(sourceFingerprint, sharedBuffer.byteLength, event);
      postPrepassEvent(event);
    };
    const sharded = m.type === 'prepass-streaming-sharded';
    const run = (copy: boolean) => {
      const bytes = copy ? materialiseSharedBytes(sharedBuffer) : viewSharedBytes(sharedBuffer);
      const args: Parameters<typeof runPrepassWithFingerprint>[1] = [
        bytes, onEvent, m.chunkSize ?? 50_000, m.disabledTypes ?? undefined, m.skipTypeGeometry === true,
      ];
      if (!sharded) return runPrepassWithFingerprint(ifcApi, args, sourceFingerprint);
      const { indexIds, indexStarts, indexLengths, indexClasses } = m;
      // The stitched columns can share memory too. Copy every view on retry.
      return runPrepassWithFingerprint(ifcApi, args, sourceFingerprint, copy
        ? [indexIds.slice(), indexStarts.slice(), indexLengths.slice(), indexClasses.slice()]
        : [indexIds, indexStarts, indexLengths, indexClasses]);
    };
    try {
      run(false);
    } catch (err) {
      if (sharded && isColumnLengthRefusal(err)) throw err;
      // Replaying callbacks after publishing a job would duplicate geometry.
      if (emitted || (!sharded && sharedBuffer instanceof ArrayBuffer) || isWasmRuntimeTrap(err)) {
        throw largeFilePrepassError(err, sharedBuffer.byteLength) ?? err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[Worker] ${sharded ? 'Sharded streaming' : 'Streaming'} prepass with SAB view failed (${msg}), retrying with copy`);
      try {
        run(true);
      } catch (retryErr) {
        throw largeFilePrepassError(retryErr, sharedBuffer.byteLength) ?? retryErr;
      }
    }
  }

  resolve(ifcApi: IfcAPI, m: Extract<GeometryWorkerRequest, { type: 'resolve-styles-shard' }>): void {
    const { sharedBuffer, sliceIndex, spans } = m;
    try {
      const styleApi: BytePrepassApi = ifcApi;
      let res;
      try {
        const sourceApi: SourcePrepassApi = ifcApi;
        res = this.applied && canReuseWorkerSource(this.sessionId, m.sourceSessionId) && sourceApi.resolveStyledItemsShardFromSource
          ? sourceApi.resolveStyledItemsShardFromSource(spans)
          : styleApi.resolveStyledItemsShard(viewSharedBytes(sharedBuffer), spans);
      } catch (err) {
        // SAB-view rejection fallback (see scan-shard above).
        this.retry('resolve-styles-shard', err);
        res = styleApi.resolveStyledItemsShard(materialiseSharedBytes(sharedBuffer), spans);
      }
      postWorkerMessage(
        {
          type: 'styles-shard-result',
          sliceIndex,
          orphanIds: res.orphanIds,
          orphanColors: res.orphanColors,
          geomIds: res.geomIds,
          geomColors: res.geomColors,
          geomFinishes: res.geomFinishes,
        } as GeometryWorkerStylesShardResultMessage,
        [res.orphanIds.buffer, res.orphanColors.buffer, res.geomIds.buffer, res.geomColors.buffer, ...(res.geomFinishes ? [res.geomFinishes.buffer] : [])],
      );
    } catch (err) {
      if (isWasmRuntimeTrap(err)) throw err;
      postWorkerMessage({
        type: 'styles-shard-result',
        sliceIndex,
        orphanIds: new Uint32Array(0),
        orphanColors: new Float32Array(0),
        geomIds: new Uint32Array(0),
        geomColors: new Float32Array(0),
        error: err instanceof Error ? err.message : String(err),
      } as GeometryWorkerStylesShardResultMessage);
    }
  }

  finalize(
    ifcApi: Pick<BytePrepassApi, 'finalizePrepassStyles' | 'setPrepassGeometryFinishes'>
      & Pick<SourcePrepassApi, 'finalizePrepassStylesFromSource'>,
    m: Extract<GeometryWorkerRequest, { type: 'finalize-styles' }>,
  ): void {
    // #5582: finalize has no finishes argument and consumes this stash, so
    // it is installed before each attempt (the SAB retry below too).
    const stashFinishes = () => m.geomFinishes && ifcApi.setPrepassGeometryFinishes?.(m.geomIds, m.geomFinishes);
    const args: FinalizeStyleArgs = [
      m.orphanIds, m.orphanColors, m.geomIds, m.geomColors,
      m.colourMapSpans, m.materialDefSpans, m.relMaterialSpans,
      m.voidSpans, m.fillsSpans, m.aggregateSpans, m.planeAngleToRadians, m.definesByTypeSpans,
    ];
    const callFinalize = (bytes: Uint8Array) => this.applied && canReuseWorkerSource(this.sessionId, m.sourceSessionId) && ifcApi.finalizePrepassStylesFromSource
      ? ifcApi.finalizePrepassStylesFromSource(...args)
      : ifcApi.finalizePrepassStyles(bytes, ...args);
    stashFinishes();
    let payload;
    try {
      payload = callFinalize(viewSharedBytes(m.sharedBuffer));
    } catch (err) {
      if (isColumnLengthRefusal(err)) throw err;
      // SAB-view rejection fallback (see scan-shard above).
      this.retry('finalize-prepass-styles', err);
      stashFinishes();
      payload = ifcApi.finalizePrepassStyles(materialiseSharedBytes(m.sharedBuffer), ...args);
    }
    const transfers = collectTransferableBuffers(payload);
    postWorkerMessage({ type: 'styles-final', payload }, transfers.length > 0 ? transfers : undefined);
  }

  async sparse(ifcApi: IfcAPI, m: Extract<GeometryWorkerRequest, { type: 'prepass-streaming-sparse' }>): Promise<void> {
    postWorkerMessage({ type: 'prepass-progress', phase: 'parsing' });
    const driver = await import('./worker-sparse-prepass.js').catch((error: unknown) => {
      postPrepassEvent({ type: 'sparse-facts', unsupported: `sparse pre-pass module unavailable: ${String(error)}` });
      return null;
    });
    if (!driver) return;
    driver.runSparsePrepass(ifcApi, m, (event) => {
      annotatePrepassComplete(ifcApi, event);
      postPrepassEvent(event);
    });
  }

  async scanFile(ifcApi: IfcAPI, m: Extract<GeometryWorkerRequest, { type: 'scan-file-shard' }>): Promise<void> {
    this.prepared = false;
    const { scanFileShard } = await import('./shard-file-scan.js');
    const res = await scanFileShard(ifcApi, m.file, m.rangeStart, m.rangeEnd);
    postShardResult(m.shardIndex, res);
  }

  scan(ifcApi: IfcAPI, m: Extract<GeometryWorkerRequest, { type: 'scan-shard' }>): void {
    const { sharedBuffer, shardIndex, rangeStart, rangeEnd } = m;
    const view = viewSharedBytes(sharedBuffer);
    const scanApi: ShardScanApi = ifcApi;
    if (m.windowed === true) { // out of core: no source install, this worker meshes from a sparse arena
      this.prepared = false;
      postShardResult(shardIndex, scanShardWindowedOn(scanApi, view, rangeStart, rangeEnd, (err) => this.retry('scan-entity-index-shard', err)));
      return;
    }
    const sourceApi: SourcePrepassApi = ifcApi;
    this.installed = false;
    this.bytes = view;
    this.prepared = m.sourceSessionId !== undefined;
    this.sessionId = m.sourceSessionId;
    const scan = (bytes: Uint8Array) => {
      this.bytes = bytes;
      if (this.prepared && sourceApi.scanEntityIndexShardFromSource) this.install(ifcApi);
      return this.applied && sourceApi.scanEntityIndexShardFromSource
        ? sourceApi.scanEntityIndexShardFromSource(rangeStart, rangeEnd)
        : scanApi.scanEntityIndexShard(bytes, rangeStart, rangeEnd);
    };
    let shard;
    try {
      shard = scan(view);
    } catch (err) {
      // Some runtimes reject SAB-backed views at the wasm boundary (same
      // fallback the streaming pre-pass ships) — retry with a copy.
      this.retry('scan-entity-index-shard', err);
      this.installed = false;
      shard = scan(materialiseSharedBytes(sharedBuffer));
    }
    postShardResult(shardIndex, shard);
  }
}
