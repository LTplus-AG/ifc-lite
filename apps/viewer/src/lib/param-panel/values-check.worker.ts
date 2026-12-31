/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Checks the values of the parameter panel. It shares the `ifcx-param` wasm with the definition editor's worker, so
 * the page downloads it once, when the panel of a parametric occurrence first opens.
 */

import { initWasmWithRetry } from '@ifc-lite/wasm-lifecycle';
import * as evaluator from 'ifcx-param';
import wasmUrl from 'ifcx-param/wasm?url';
import { openValuesChecker, type ValuesChecker } from './values-check.js';
import type { ValuesWorkerRequest, ValuesWorkerResponse } from './values-check-protocol.js';

let ready: Promise<unknown> | undefined;
let checker: ValuesChecker | undefined;

function post(message: ValuesWorkerResponse): void {
  self.postMessage(message);
}

self.onmessage = async ({ data: { id, open, values } }: MessageEvent<ValuesWorkerRequest>) => {
  try {
    ready ??= initWasmWithRetry(() => evaluator.init(wasmUrl), { label: 'ifcx-param values' });
    await ready;
    if (open) {
      checker?.free();
      checker = undefined;
      checker = openValuesChecker(evaluator, open);
    }
    if (!checker) throw new Error('The value check has no definition');
    post({ id, report: checker.check(values) });
  } catch (error) {
    post({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
