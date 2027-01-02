/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Inline Web Worker for IFC entity scanning.
 *
 * Moves the 7-8s entity scanning off the main thread so geometry streaming
 * and UI remain responsive. The scanning logic is embedded as a string (see
 * `scan-worker-source.ts`) to avoid bundler/import issues with Web Workers.
 */

import type { ScannedEntityColumns } from './entity-refs-from-index.js';
import { WORKER_CODE } from './scan-worker-source.js';
import { accountWorkerMessages } from '@ifc-lite/load-trace';

interface EntityRefWorkerResult {
  expressId: number;
  type: string;
  byteOffset: number;
  byteLength: number;
  lineNumber: number;
}

/** What one worker scan produced: the records it accepted, and how many it
 *  refused for an out-of-contract express id (#3395). The second half is not
 *  decoration — a guard that acts without reporting turns a corrupted index
 *  into a silently short one, which reads exactly like success. */
export interface EntityScanWorkerResult {
  /** One object per record; empty when the caller asked for columns. */
  refs: EntityRefWorkerResult[];
  /** The same records, in file order, as the number columns the worker sent. */
  columns?: ScannedEntityColumns;
  oversizedIdCount: number;
  /** See {@link StepTokenizer.malformedRecordCount} in tokenizer.ts — same
   *  condition, same recovery, counted by this worker's own copy of the
   *  scan loop. */
  malformedRecordCount: number;
}

export { WORKER_CODE };

let workerBlobUrl: string | null = null;

function getWorkerBlobUrl(): string {
  if (!workerBlobUrl) {
    const blob = new Blob([WORKER_CODE], { type: 'application/javascript' });
    workerBlobUrl = URL.createObjectURL(blob);
  }
  return workerBlobUrl;
}

/**
 * Scan IFC entities in a Web Worker (non-blocking).
 * Sends a structured clone of the buffer to the worker (browser handles copy).
 * Caller keeps the original buffer intact for columnar parsing.
 *
 * With `keepColumns` the worker's own arrays are handed on, so the main thread
 * builds no object per record; the columns carry no line numbers.
 */
export function scanEntitiesInWorker(
  buffer: ArrayBuffer | SharedArrayBuffer,
  keepColumns = false,
): Promise<EntityScanWorkerResult> {
  return new Promise((resolve, reject) => {
    // Declared outside the try so the catch block below can still reach it:
    // `new Worker(...)` can succeed and a later step in this same try (e.g.
    // `postMessage` on an already-detached buffer, or under memory pressure
    // while cloning a large one) can still throw. A `worker` scoped to the
    // try block would be unreachable from `catch`, leaking the spawned
    // worker — construct-then-fail with no handle to dispose it.
    let worker: Worker | undefined;
    try {
      worker = accountWorkerMessages(new Worker(getWorkerBlobUrl()), 'scan'); // #6957
      // TS loses the `worker` narrowing inside these closures (a captured
      // `let` is re-widened to `Worker | undefined` at the point the
      // callback body reads it), even though it is definitely assigned by
      // the time either callback can run. Alias to a const so the handlers
      // reference a known-`Worker` binding instead of asserting past the
      // checker.
      const activeWorker = worker;

      activeWorker.onmessage = (e: MessageEvent) => {
        const { ids, offsets, lengths, lines, typeIndices, typeStrings, count, oversizedIds, malformedRecords } = e.data;
        const columns: ScannedEntityColumns = {
          expressIds: new Uint32Array(ids), byteOffsets: new Uint32Array(offsets),
          byteLengths: new Uint32Array(lengths), typeIndices, typeStrings,
        };
        const refs: EntityRefWorkerResult[] = [];
        if (!keepColumns) {
          const lineArr = new Uint32Array(lines);
          for (let i = 0; i < count; i++) {
            refs.push({
              expressId: columns.expressIds[i],
              type: typeStrings[typeIndices[i]],
              byteOffset: columns.byteOffsets[i],
              byteLength: columns.byteLengths[i],
              lineNumber: lineArr[i],
            });
          }
        }

        activeWorker.terminate();
        resolve({ refs, ...(keepColumns ? { columns } : {}), oversizedIdCount: oversizedIds, malformedRecordCount: malformedRecords ?? 0 });
      };

      activeWorker.onerror = (e) => {
        activeWorker.terminate();
        reject(new Error(`Scan worker error: ${e.message}`));
      };

      // Send buffer copy to worker (structured clone — browser copies efficiently).
      // Do NOT transfer: caller needs the original buffer for columnar parsing.
      activeWorker.postMessage(buffer);
    } catch (err) {
      worker?.terminate();
      reject(err);
    }
  });
}
