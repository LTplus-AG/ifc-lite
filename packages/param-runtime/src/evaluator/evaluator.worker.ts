/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { initWasmWithRetry } from '@ifc-lite/wasm-lifecycle';
import { createParamFiles, errorMessage } from './evaluator-core.js';
import type { EvaluatorWorkerInbound, EvaluatorWorkerOutbound } from './evaluator-protocol.js';

let files: ReturnType<typeof createParamFiles> | undefined;

function post(message: EvaluatorWorkerOutbound, transfer: Transferable[] = []): void {
  self.postMessage(message, { transfer });
}

async function init() {
  try {
    const wasm = await import('@ifc-lite/wasm/ifcx-param');
    await initWasmWithRetry(() => wasm.default(), { label: 'ifcx-param' });
    files = createParamFiles((documents, meshes) => new wasm.IfcxParamFile(documents, meshes));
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
  if (data.type === 'release') {
    files?.release(data.file);
    return;
  }
  const { id } = data;
  if (!files) {
    post({ type: 'error', id, message: 'IFCX evaluator worker has not initialized' });
    return;
  }
  const { message, transfer } = files.evaluate(data);
  try {
    post(message, transfer);
  } catch (error) {
    post({ type: 'error', id, message: errorMessage(error) });
  }
};
