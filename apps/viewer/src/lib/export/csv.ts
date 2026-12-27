/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * CSV export helper — produced in Rust (`ifc-lite-export`) from the model's source
 * bytes. Replaces the per-call-site `new CSVExporter(store).export*()` usage.
 *
 * The export is one synchronous wasm call that takes seconds on a large model, so it
 * runs in a worker that is ended after the job (#15259).
 */

import { GeometryProcessor } from '@ifc-lite/geometry';
import { oneShotWorkerRun } from '@/lib/workers/one-shot-worker';
import { runCsvJob, type CsvJob, type CsvMode, type CsvProcessor, type CsvWorkerResponse } from './csv-job';

export type { CsvMode, CsvProcessor };

export interface CsvExportOptions {
  includeProperties?: boolean;
  delimiter?: string;
  /** Ends the worker, and starts no export on this thread any more. */
  signal?: AbortSignal;
}

/** The worker gave no answer about the export: it did not start, died, or went silent. */
class CsvWorkerFailed extends Error {}

/**
 * Smaller files stay on this thread: starting the worker's engine takes about a tenth of a
 * second, and the export of a file this size stops the page for less than that.
 */
const WORKER_MIN_BYTES = 1_000_000;

const failed = (what: string, error?: unknown) =>
  new CsvWorkerFailed(error === undefined ? what : `${what}: ${error instanceof Error ? error.message : String(error)}`);

/**
 * Longest wait for an answer: a minute, and a second per MB of source, ten times the slowest
 * rate measured. A worker the system killed for its memory sends no event at all.
 */
const timeoutFor = (bytes: Uint8Array): number => 60_000 + bytes.byteLength / 1_000;

function runInWorker(job: CsvJob, signal: AbortSignal | undefined): Promise<string> {
  return oneShotWorkerRun<Worker, CsvWorkerResponse, string>({
    createWorker: () => new Worker(new URL('../../workers/csvExport.worker.ts', import.meta.url), { type: 'module' }),
    hasFallback: true,
    signal,
    createAbortError: () => signal?.reason,
    timeoutMs: timeoutFor(job.bytes),
    createStartError: (error) => failed('it could not be started', error),
    createTimeoutError: () => failed('it stopped responding'),
    createCrashError: ({ message }) => failed('it crashed', message),
    createMessageError: () => failed('its message could not be read'),
    createPostError: (error) => failed('the model could not be sent', error),
    onMessage: (message, { resolve, reject }) => {
      if (message.type === 'complete') resolve(message.csv);
      else reject(message.verdict ? message.error : failed('its engine failed', message.error));
    },
    post: (worker) => {
      // Shared memory is seen by both threads. Anything else can be the loaded model's own
      // buffer, and the fallback needs it too, so the worker gets a copy and never the original.
      if (!(job.bytes.buffer instanceof ArrayBuffer)) return worker.postMessage(job);
      const bytes = new Uint8Array(job.bytes);
      worker.postMessage({ ...job, bytes } satisfies CsvJob, [bytes.buffer]);
    },
  });
}

/**
 * Export a CSV view from raw IFC bytes via the Rust pipeline. `bytes` stay the caller's.
 *
 * A small file, or one whose worker failed, runs once on this thread with the engine of
 * `createProcessor` (the real wasm processor; tests inject a stub). An error of the
 * export itself is not tried again.
 */
export async function exportCsvFromBytes(
  bytes: Uint8Array,
  mode: CsvMode,
  opts: CsvExportOptions = {},
  createProcessor: () => CsvProcessor = () => new GeometryProcessor(),
): Promise<string> {
  const { signal } = opts;
  const job: CsvJob = { bytes, mode, delimiter: opts.delimiter ?? ',', includeProperties: opts.includeProperties ?? false };
  if (bytes.byteLength >= WORKER_MIN_BYTES && typeof Worker !== 'undefined') {
    try {
      return await runInWorker(job, signal);
    } catch (error) {
      if (!(error instanceof CsvWorkerFailed)) throw error;
      signal?.throwIfAborted();
      console.warn(`CSV export worker failed, exporting on the main thread: ${error.message}`);
    }
  }
  signal?.throwIfAborted();
  return runCsvJob(job, createProcessor, () => signal?.throwIfAborted());
}
