/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The panel's side of the value check: one worker for the page, which answers for the newest values only. */

import { createLatestWorker, type LatestWorkerLike } from '@/lib/workers/latest-worker';
import type { OpenDefinition, StatedValues, ValueReport } from './values-check.js';
import type { ValuesWorkerRequest, ValuesWorkerResponse } from './values-check-protocol.js';

export type ValuesWorkerLike = LatestWorkerLike<ValuesWorkerRequest, ValuesWorkerResponse>;

/** Includes the first download of the wasm. The evaluator's own watchdogs end normal work well before. */
const TIMEOUT_MS = 60_000;

const createWorker = (): ValuesWorkerLike =>
  new Worker(new URL('./values-check.worker.ts', import.meta.url), { type: 'module' });

export interface ValuesClient {
  /** Pass the same `open` object for the same definition: the worker then keeps it loaded. */
  check(open: OpenDefinition, values: StatedValues): Promise<ValueReport | null>;
  dispose(): void;
}

export function createValuesClient(
  { create = createWorker, timeoutMs = TIMEOUT_MS }: { create?: () => ValuesWorkerLike; timeoutMs?: number } = {},
): ValuesClient {
  let held: OpenDefinition | undefined;
  const worker = createLatestWorker<{ open: OpenDefinition; values: StatedValues }, ValueReport, ValuesWorkerRequest, { id: number; report: ValueReport }>({
    create, timeoutMs, name: 'The value check',
    request: ({ open, values }, id, fresh) => {
      const send = fresh || held !== open;
      held = open;
      return { id, values, ...(send ? { open } : {}) };
    },
    result: ({ report }) => {
      // A watchdog may have stopped the load itself. Retry on the next edit without restarting the worker.
      if (report.pending !== undefined) held = undefined;
      return report;
    },
  });
  return { check: (open, values) => worker.run({ open, values }), dispose: worker.dispose };
}
