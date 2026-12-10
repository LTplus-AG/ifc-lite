/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { initWasmWithRetry } from '@ifc-lite/wasm-lifecycle';
import { evaluateOnApi, meshTransferables } from './evaluator-core.js';
import type { EvaluatorWorkerInbound, EvaluatorWorkerOutbound } from './evaluator-protocol.js';

let evaluate: typeof import('@ifc-lite/wasm/ifcx-param').evaluateIfcxParamSlice | undefined;

function post(message: EvaluatorWorkerOutbound, transfer: Transferable[] = []): void {
  self.postMessage(message, { transfer });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function init() {
  try {
    const wasm = await import('@ifc-lite/wasm/ifcx-param');
    await initWasmWithRetry(() => wasm.default(), { label: 'ifcx-param' });
    evaluate = wasm.evaluateIfcxParamSlice;
    post({ type: 'ready' });
  } catch (error) {
    post({ type: 'init-error', message: errorMessage(error) });
  }
}

// The client waits for ready before sending work. Each WASM call is synchronous,
// so the worker answers evaluations in the order they were posted.
self.onmessage = ({ data }: MessageEvent<EvaluatorWorkerInbound>) => {
  if (data.type === 'init') {
    void init();
    return;
  }
  const { id, input } = data;
  try {
    if (!evaluate) throw new Error('IFCX evaluator worker has not initialized');
    const result = evaluateOnApi(evaluate, input);
    post({ type: 'result', id, result }, meshTransferables(result));
  } catch (error) {
    // A WASM trap leaves the instance unusable: let the error event kill this worker,
    // so the client replaces it and cools down the definition that trapped.
    if (error instanceof WebAssembly.RuntimeError) throw error;
    post({ type: 'error', id, message: errorMessage(error) });
  }
};
