/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Reads the values a draft writes. Each message carries its own structured clone of the file. */

import { createLocalValues } from '@ifc-lite/param-runtime/local';
import { initWasmWithRetry } from '@ifc-lite/wasm-lifecycle';
import * as evaluator from 'ifcx-param';
import wasmUrl from 'ifcx-param/wasm?url';
import type { HostWorkerRequest, HostWorkerResponse } from './host-protocol.js';

let ready: Promise<unknown> | undefined;

function post(message: HostWorkerResponse): void {
  self.postMessage(message);
}

self.onmessage = async ({ data }: MessageEvent<HostWorkerRequest>) => {
  try {
    ready ??= initWasmWithRetry(() => evaluator.init(wasmUrl), { label: 'ifcx-param draft values' });
    await ready;
    const values = createLocalValues(evaluator);
    try {
      const reply = { id: data.id, evaluator: values.id };
      if (data.ask === 'values') post({ ...reply, ask: data.ask, answer: await values.values(data.request) });
      else post({ ...reply, ask: data.ask, answer: await values.canonical(data.definition, data.file) });
    } finally {
      values.dispose();
    }
  } catch (error) {
    post({ id: data.id, error: error instanceof Error ? error.message : String(error) });
  }
};
