/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Scanner worker driver & cold-scan OPFS finalizer extracted from
 * `unbounded-coordinator.ts` so every module stays strictly under 400 lines.
 */

import type { SerializedEntityBlocks } from './entity-block-index.js';
import { serializeBlocksToBuffer } from './entity-block-index.js';
import { serializeTilesMeta, type UnboundedTileMeta } from './tile-codec.js';
import { bytesToBase64, type OpfsStorageClient } from './unbounded-worker-pool.js';

const INITIAL_SCAN_CREDITS = 4;

export interface ScoutResult {
  schema: string;
  lengthScale: number;
  planeAngleToRadians: number;
  rtcZup: [number, number, number];
  needsShift: boolean;
  preamble: Uint8Array;
  blocks: SerializedEntityBlocks;
  firstProductIds: Uint32Array;
  repMapIds: Uint32Array;
  voidKeys: Uint32Array;
  voidVals: Uint32Array;
  styleKeys: Uint32Array;
  styleVals: Uint32Array;
  window0BoundsMin: [number, number, number];
  window0BoundsMax: [number, number, number];
}

export interface ScanCompletePayload {
  totalEntities: number;
  oversizedIdCount: number;
  totalProducts: number;
  stripeHashes: string[];
  knownRepMapIds: Uint32Array;
  blocks: SerializedEntityBlocks;
  tiles: UnboundedTileMeta[];
  boundsMinYup: [number, number, number];
  boundsMaxYup: [number, number, number];
}

type ScannerEvent =
  | ({ kind: 'scoutDone' } & ScoutResult)
  | ({ kind: 'scanComplete' } & ScanCompletePayload)
  | { kind: 'scanProgress'; bytesScanned: number; totalEntities: number }
  | {
      kind: 'scanBatch';
      guidHashLo: Uint32Array; guidHashHi: Uint32Array; guidIds: Uint32Array;
      propKeys: Uint32Array; propVals: Uint32Array;
      typeKeys: Uint32Array; typeVals: Uint32Array;
      voidKeys: Uint32Array; voidVals: Uint32Array;
      styleKeys: Uint32Array; styleVals: Uint32Array;
      matKeys: Uint32Array; matVals: Uint32Array;
      tileKeys: Uint32Array; tileProductIds: Uint32Array;
    }
  | { kind: 'error'; error?: string };

export function runHeadTailScout(
  file: File,
  wasmModule: WebAssembly.Module | null,
): { worker: Worker; promise: Promise<ScoutResult> } {
  const worker = new Worker(new URL('./unbounded-scanner.worker.ts', import.meta.url), { type: 'module' });
  const promise = new Promise<ScoutResult>((resolve, reject) => {
    const onMsg = (ev: MessageEvent<ScannerEvent>) => {
      const d = ev.data;
      if (d.kind === 'scoutDone') { worker.removeEventListener('message', onMsg); resolve(d); }
      else if (d.kind === 'error') { worker.removeEventListener('message', onMsg); reject(new Error(d.error ?? 'Scout failed')); }
    };
    worker.addEventListener('message', onMsg);
    worker.postMessage({ kind: 'scout', file, wasmModule });
  });
  return { worker, promise };
}

export async function driveFullBackgroundScan(args: {
  worker: Worker;
  file: File;
  wasmModule: WebAssembly.Module | null;
  opfs: OpfsStorageClient;
  fingerprint: string;
  schema: string;
  lengthScale: number;
  planeAngleToRadians: number;
  rtcZup: [number, number, number];
  needsShift: boolean;
  preambleBytes: Uint8Array;
  takeWindow0Blob: () => ArrayBuffer | null;
  isDisposed: () => boolean;
  onProgress: (phase: string, percent: number) => void;
}): Promise<ScanCompletePayload | null> {
  const { worker, file, opfs, fingerprint, isDisposed, onProgress } = args;
  await opfs.call('beginCold', { key: fingerprint });
  if (isDisposed()) return null;

  const completed = await new Promise<ScanCompletePayload>((resolve, reject) => {
    const onMsg = (ev: MessageEvent<ScannerEvent>) => {
      const d = ev.data;
      if (d.kind === 'scanBatch') {
        const transfers: Transferable[] = [
          d.guidHashLo.buffer, d.guidHashHi.buffer, d.guidIds.buffer,
          d.propKeys.buffer, d.propVals.buffer, d.typeKeys.buffer, d.typeVals.buffer,
          d.voidKeys.buffer, d.voidVals.buffer, d.styleKeys.buffer, d.styleVals.buffer,
          d.matKeys.buffer, d.matVals.buffer, d.tileKeys.buffer, d.tileProductIds.buffer,
        ];
        const { kind: _ignoredKind, ...batchPayload } = d;
        void opfs.call('appendScan', batchPayload, transfers).then(
          () => { if (!isDisposed()) worker.postMessage({ kind: 'credit', count: 1 }); },
          (err) => reject(err),
        );
      } else if (d.kind === 'scanProgress') {
        const pct = Math.min(95, Math.round((d.bytesScanned / Math.max(1, file.size)) * 90) + 5);
        onProgress(`Indexing ${d.totalEntities.toLocaleString()} entities...`, pct);
      } else if (d.kind === 'scanComplete') {
        worker.removeEventListener('message', onMsg);
        resolve(d);
      } else if (d.kind === 'error') {
        worker.removeEventListener('message', onMsg);
        reject(new Error(d.error ?? 'Scan error'));
      }
    };
    worker.addEventListener('message', onMsg);
    worker.postMessage({
      kind: 'scanFull', file, wasmModule: args.wasmModule,
      lengthScale: args.lengthScale, rtcZup: args.rtcZup, needsShift: args.needsShift,
      initialCredits: INITIAL_SCAN_CREDITS,
    });
  });

  if (isDisposed()) return null;
  onProgress('Merging external OPFS indices...', 96);

  const w0Blob = args.takeWindow0Blob();
  if (w0Blob) {
    await opfs.call('writeCachedTile', { tileId: 0, buffer: w0Blob, flushManifest: false }, [w0Blob]).catch(() => {
      /* swallow-ok: warm tile cache best-effort */
    });
  }
  const blocksBuf = serializeBlocksToBuffer(completed.blocks);
  const tilesMetaBuf = serializeTilesMeta(completed.tiles);
  await opfs.call('finalizeCold', {
    manifestBase: {
      fingerprint, fileName: file.name, fileSize: file.size, lastModified: file.lastModified,
      stripeHashes: completed.stripeHashes, schema: args.schema,
      lengthScale: args.lengthScale, planeAngleToRadians: args.planeAngleToRadians,
      rtcZup: args.rtcZup, needsShift: args.needsShift,
      totalEntities: completed.totalEntities, oversizedIdCount: completed.oversizedIdCount,
      totalProducts: completed.totalProducts,
      boundsMinYup: completed.boundsMinYup, boundsMaxYup: completed.boundsMaxYup,
      preambleBase64: bytesToBase64(args.preambleBytes),
      knownRepMapIds: Array.from(completed.knownRepMapIds), tileCount: completed.tiles.length,
    },
    blocksBuf, tilesMetaBuf,
  }, [blocksBuf, tilesMetaBuf]);

  return completed;
}
