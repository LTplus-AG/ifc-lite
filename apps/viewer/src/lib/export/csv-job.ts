/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The CSV export job (#15259) and the messages between `workers/csvExport.worker.ts`
 * and `csv.ts`. Both the worker and the calling thread run {@link runCsvJob}.
 */

import { isWasmRuntimeTrap, type GeometryProcessor } from '@ifc-lite/geometry';
import type { DedicatedWorkerMessageScope } from '../../workers/dedicatedWorkerScope.js';

export type CsvMode = 'entities' | 'properties' | 'quantities' | 'spatial';

/** The slice of `GeometryProcessor` the export drives, and a test seam (see csv.test.ts). */
export type CsvProcessor = Pick<GeometryProcessor, 'init' | 'exportCsv' | 'dispose'>
  & Partial<Pick<GeometryProcessor, 'ensureExtras'>>;

export interface CsvJob {
  bytes: Uint8Array;
  mode: CsvMode;
  delimiter: string;
  includeProperties: boolean;
}

export type CsvWorkerResponse =
  | { type: 'complete'; csv: string }
  /** `verdict`: the export itself refused, so another thread would answer the same. */
  | { type: 'error'; error: unknown; verdict: boolean };

/** One export on this thread. `onReady` is called once the engine has started, and stops the export if it throws. */
export async function runCsvJob(job: CsvJob, createProcessor: () => CsvProcessor, onReady?: () => void): Promise<string> {
  const gp = createProcessor();
  try {
    await gp.init();
    await gp.ensureExtras?.();
    onReady?.();
    const csv = gp.exportCsv(job.bytes, job.mode, job.delimiter, job.includeProperties);
    if (csv == null) throw new Error('CSV export returned no data');
    // Viewer CSV exports are UI-sized; decode to keep the string contract.
    return new TextDecoder().decode(csv);
  } finally {
    gp.dispose();
  }
}

/** Answers every job with exactly one message. The page ends the worker after the first. */
export function installCsvWorker(scope: DedicatedWorkerMessageScope<CsvJob>, createProcessor: () => CsvProcessor): void {
  scope.onmessage = async (event) => {
    let ready = false;
    try {
      const csv = await runCsvJob(event.data, createProcessor, () => { ready = true; });
      // From here on only sending can fail, which is no verdict either.
      ready = false;
      // Text, not bytes: the page takes a finished string over faster than it decodes one.
      scope.postMessage({ type: 'complete', csv } satisfies CsvWorkerResponse);
    } catch (error) {
      // An engine that did not start, or ran out of memory, says nothing about the export. Out of
      // memory in Rust is a trap like any panic, so every trap counts as that.
      const verdict = ready && !isWasmRuntimeTrap(error) && !(error instanceof RangeError);
      scope.postMessage({
        type: 'error', error: error instanceof Error ? new Error(error.message) : String(error), verdict,
      } satisfies CsvWorkerResponse);
    }
  };
}
