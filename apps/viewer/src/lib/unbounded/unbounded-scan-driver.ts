/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { registerEnglish, resolve as translate } from '../../i18n/registry.js';
import { unboundedStreamingEn } from '../../i18n/catalogues/unbounded-streaming.en.js';
import { isMissingWorkerScript, recoverMissingFile } from '../missing-file.js';
import { serializeBlocksToBuffer } from './entity-block-index.js';
import { UnusableLengthUnitError } from './length-unit-refusal.js';
import { loadPhase, type LoadPhase } from '../file-opening-text.js';
import { refusal } from '../refusal.js';
import type { OpfsStorageClient } from './opfs-storage-client.js';
import { OpfsSilenceError } from './opfs-storage-error.js';
import { STEP_LIMIT_MS, type FinalizeColdPayload } from './opfs-storage-host.js';
import { saveUnitClasses } from './project-unit-classes.js';
import { serializeTilesMeta } from './tile-codec.js';
import {
  SCAN_CREDITS, scanTransfers, type ScanCompletePayload, type ScanReply, type ScanRequest, type ScoutResult,
} from './unbounded-scan-protocol.js';
import { expectedStripeCount } from './unbounded-stripe-hash.js';
import { serializeSpatialTree } from './unbounded-spatial-tree.js';

registerEnglish(unboundedStreamingEn);

/** Watchdog silence is counted in ticks so a page stall or sleep counts as one tick rather than worker silence. */
const WATCHDOG_TICK_MS = 5_000;

export type { ScanCompletePayload, ScoutResult } from './unbounded-scan-protocol.js';

interface ScannerPort {
  onmessage: ((event: MessageEvent<ScanReply>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage(message: ScanRequest): void;
  terminate(): void;
}

interface ScanOptions {
  worker: ScannerPort;
  file: File;
  scout: ScoutResult;
  fingerprint: string;
  opfs: Pick<OpfsStorageClient, 'beginCold' | 'appendScan' | 'writeCachedTile' | 'finalizeCold' | 'invalidate' | 'deferAbortForRollback'>;
  signal: AbortSignal;
  /** Time allowed to drain pending OPFS writes and confirm invalidation. */
  rollbackTimeoutMs?: number;
  takeWindow0Blob?: () => ArrayBuffer | null;
  onProgress?: (phase: LoadPhase, percent: number) => void;
}

function exchange<T>(
  worker: ScannerPort,
  request: ScanRequest,
  signal: AbortSignal,
  receive: (reply: ScanReply, resolve: (value: T) => void, fail: (error: unknown) => void) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    function cleanup() {
      signal.removeEventListener('abort', abort);
      worker.onmessage = worker.onmessageerror = worker.onerror = null;
    }
    function fail(error: unknown) {
      cleanup();
      reject(error);
    }
    function abort() { fail(signal.reason); }
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    worker.onerror = event => {
      if (!isMissingWorkerScript(event)) { fail(new Error(event.message || 'IFC scanner worker failed')); return; }
      void recoverMissingFile({ shownByCaller: true });
      fail(new Error(translate('viewerShell.missingFile.message')));
    };
    worker.onmessageerror = () => fail(new Error('Could not deserialize IFC scanner reply'));
    worker.onmessage = ({ data }: MessageEvent<ScanReply>) => {
      try {
        if (data.kind === 'error') return fail(data.lengthUnitRefused ? new UnusableLengthUnitError() : new Error(data.error));
        receive(data, value => { cleanup(); resolve(value); }, fail);
      } catch (error) {
        fail(error);
      }
    };
    try {
      worker.postMessage(request);
    } catch (error) {
      fail(error);
    }
  });
}

/** The caller owns the scout worker until it passes it to driveFullBackgroundScan. */
export function runHeadTailScout(file: File, wasmModule: WebAssembly.Module | null, signal: AbortSignal) {
  signal.throwIfAborted();
  const worker = new Worker(new URL('./unbounded-scanner.worker.ts', import.meta.url), { type: 'module' });
  const promise = exchange<ScoutResult>(worker, { kind: 'scout', file, wasmModule }, signal, (reply, resolve) => {
    if (reply.kind !== 'scoutDone') throw new Error('Unexpected IFC scout response');
    resolve(reply.scout);
  }).catch(error => {
    worker.terminate();
    throw error;
  });
  return { worker, promise };
}

function collectScan(options: ScanOptions, folder?: string): Promise<ScanCompletePayload> {
  const { file, scout, worker, signal, opfs, onProgress } = options;
  const { rtcZup, needsShift, lengthScale, planeAngleToRadians, lengthUnitRefused, lengthUnitPending } = scout;
  const frame = {
    rtcZup, needsShift, lengthScale, planeAngleToRadians,
    ...(lengthUnitRefused && { lengthUnitRefused }), ...(lengthUnitPending && { lengthUnitPending }),
  };
  let inFlight = 0;
  let scanned = 0;
  let entities = 0;
  let complete: ScanCompletePayload | undefined;
  let lastPercent = -1;
  let replaying = false;
  let replayText: 'unboundedStreaming.progress.replay' | 'unboundedStreaming.progress.projectUnits' = 'unboundedStreaming.progress.replay';
  let restarting = false;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let watchdogArmed = false;
  function clearWatchdog() {
    clearTimeout(watchdog);
    watchdog = undefined;
    watchdogArmed = false;
  }
  function armWatchdog(limitMs: number, fail: (error: unknown) => void) {
    clearTimeout(watchdog);
    watchdogArmed = true;
    const stepMs = Math.min(WATCHDOG_TICK_MS, Math.max(1, Math.ceil(limitMs / 2)));
    let silentMs = 0;
    const tick = () => {
      if (!watchdogArmed) return;
      silentMs += stepMs;
      if (silentMs >= limitMs) {
        clearWatchdog();
        fail(new OpfsSilenceError(limitMs / 1000));
        return;
      }
      watchdog = setTimeout(tick, stepMs);
    };
    watchdog = setTimeout(tick, stepMs);
  }
  return exchange<ScanCompletePayload>(worker, { kind: 'scanFull', file, frame, folder }, signal, (reply, resolve, fail) => {
    if (complete) throw new Error('Unexpected response after IFC scan completion');
    if (reply.kind === 'scanAlive') {
      armWatchdog(reply.limitMs, fail);
      return;
    }
    if (restarting) throw new Error('Unexpected IFC scan response before replay was ready');
    if (reply.kind === 'scanReplay') {
      if (replaying || scanned !== file.size) throw new Error('Unexpected IFC duplicate replay');
      restarting = true;
      replaying = true;
      // The worker waits for the storage now, whose own limits apply.
      const watched = watchdogArmed;
      clearWatchdog();
      if (reply.projectUnits) replayText = 'unboundedStreaming.progress.projectUnits';
      // Appends and the reset are serialized in the storage worker. It holds
      // the same handles throughout, and none of these runs are committed.
      void opfs.appendScan({ restart: true }).then(() => {
        if (!worker.onmessage || signal.aborted) return;
        if (inFlight) throw new Error('IFC replay reset before all appends finished');
        scanned = entities = 0;
        lastPercent = -1;
        restarting = false;
        if (watched) armWatchdog(STEP_LIMIT_MS, fail);
        worker.postMessage({ kind: 'replayReady' });
      }).catch(fail);
      return;
    }
    if (reply.kind === 'scanComplete') {
      clearWatchdog();
      const result = reply.result;
      // Even a window containing no entities produces a batch. Empty STEP
      // sections are valid, but a terminal message alone proves no coverage.
      if (!scanned || scanned !== file.size || result.totalEntities !== entities ||
          (entities > 0 && !result.blocks.count) ||
          !Number.isSafeInteger(result.totalProducts) || result.totalProducts < 0 || result.totalProducts > entities ||
          (result.totalProducts > 0 && !result.tiles.length) ||
          result.stripeHashes.length !== expectedStripeCount(file.size) ||
          (Boolean(result.shadowedRecords || lengthUnitPending) && !replaying) ||
          Boolean(result.replayUnits) !== replaying || (replaying && result.unresolvedDuplicates)) {
        throw new Error('Incomplete IFC scan');
      }
      complete = result;
      if (inFlight === 0) resolve(complete);
      return;
    }
    if (reply.kind !== 'scanBatch' || inFlight >= SCAN_CREDITS) {
      throw new Error('Unexpected IFC scan batch');
    }
    const { batch, bytesScanned, totalEntities } = reply;
    if (watchdogArmed) armWatchdog(STEP_LIMIT_MS, fail);
    // finish() can emit a final batch at the same byte position.
    if (!Number.isSafeInteger(bytesScanned) || bytesScanned <= 0 || bytesScanned > file.size ||
        bytesScanned < scanned || !Number.isSafeInteger(totalEntities) || totalEntities < entities) {
      throw new Error('Invalid IFC scan progress');
    }
    scanned = bytesScanned;
    entities = totalEntities;
    const pct = Math.min(95, 5 + Math.floor(90 * bytesScanned / file.size));
    if (pct !== lastPercent) {
      lastPercent = pct;
      const replay = replaying ? refusal(replayText) : undefined;
      onProgress?.(
        replay ? { phase: replay.reason, message: replay.message } : loadPhase('unboundedIndexing', { count: totalEntities }),
        pct,
      );
    }
    signal.throwIfAborted();
    inFlight++;
    // A worker may finish while OPFS is still sorting its last batches.
    // Only acknowledged writes release credits or permit manifest publication.
    void opfs.appendScan(batch, scanTransfers(batch)).then(() => {
      inFlight--;
      if (complete) {
        if (inFlight === 0) resolve(complete);
      } else if (worker.onmessage && !signal.aborted && !restarting) {
        worker.postMessage({ kind: 'credit' });
      }
    }).catch(fail);
  }).finally(() => clearWatchdog());
}

function preambleBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}

function coldPayload({ file, fingerprint, scout }: ScanOptions, result: ScanCompletePayload): FinalizeColdPayload {
  const { schema } = scout;
  const { lengthScale, planeAngleToRadians, unitReports, projectUnits } = result.replayUnits ?? { ...scout, projectUnits: undefined };
  const { rtcZup, needsShift } = { ...scout, ...result.replayUnits };
  const { totalEntities, oversizedIdCount, truncatedRecordCount, totalProducts,
    stripeHashes, boundsMinYup, boundsMaxYup, shadowedRecords, unresolvedDuplicates, projectIds } = result;
  return {
    manifestBase: {
      fingerprint, fileName: file.name, fileSize: file.size, lastModified: file.lastModified,
      schema, lengthScale, planeAngleToRadians, unitReports, rtcZup, needsShift, stripeHashes,
      ...(projectUnits && { projectUnits: saveUnitClasses(projectUnits) }), ...(projectIds && { projectIds }),
      totalEntities, oversizedIdCount, truncatedRecordCount, totalProducts,
      ...(shadowedRecords && { shadowedRecordBytes: shadowedRecords.size }),
      ...(unresolvedDuplicates && { unresolvedDuplicates: true }),
      boundsMinYup, boundsMaxYup, preambleBase64: preambleBase64(scout.preamble),
      knownRepMapIds: Array.from(result.knownRepMapIds), tileCount: result.tiles.length,
    },
    blocksBuf: serializeBlocksToBuffer(result.blocks),
    tilesMetaBuf: serializeTilesMeta(result.tiles),
    spatialTreeBuf: serializeSpatialTree(result.spatialTree),
  };
}

/** Call after checking storage support and a warm miss. Keep OPFS alive for hydration. */
export async function driveFullBackgroundScan(options: ScanOptions): Promise<ScanCompletePayload> {
  const { signal, opfs, fingerprint, worker } = options;
  let opened = false;
  let releaseAbort: (() => void) | undefined;
  try {
    let result: ScanCompletePayload;
    try {
      signal.throwIfAborted();
      const { folder } = await opfs.beginCold(fingerprint);
      opened = true;
      releaseAbort = opfs.deferAbortForRollback(signal);
      result = await collectScan(options, folder);
    } finally {
      // Neither finalization nor rollback needs the scanner's WASM memory.
      worker.terminate();
    }
    signal.throwIfAborted();
    options.onProgress?.(loadPhase('unboundedMergeIndex'), 96);
    signal.throwIfAborted();
    const blob = result.replayUnits || options.scout.projectUnits ? null : options.takeWindow0Blob?.();
    if (blob) await opfs.writeCachedTile(0, blob);
    signal.throwIfAborted();
    const payload = coldPayload(options, result);
    const { blocksBuf, tilesMetaBuf, spatialTreeBuf } = payload;
    await opfs.finalizeCold(payload, spatialTreeBuf ? [blocksBuf, tilesMetaBuf, spatialTreeBuf] : [blocksBuf, tilesMetaBuf]);
    signal.throwIfAborted();
    return result;
  } catch (error) {
    if (opened) {
      try {
        await opfs.invalidate(fingerprint, options.rollbackTimeoutMs ?? 10_000);
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'IFC scan and invalidation failed');
      }
    }
    throw error;
  } finally {
    releaseAbort?.();
  }
}
