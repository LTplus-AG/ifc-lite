/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createWorkerRpc, type RpcWorker } from '@ifc-lite/wasm-lifecycle';
import type {
  EvaluatorWorkerInbound, EvaluatorWorkerOutbound, WorkerInput, WorkerResult,
} from './evaluator-protocol.js';

export interface EvaluatorClientOptions {
  /** Worker factory for hosts that supply their own worker transport. */
  createWorker?: () => RpcWorker;
  /** Deadline for evaluation. Defaults to 30 seconds. */
  requestTimeoutMs?: number;
  /** Deadline for fetching and instantiating WASM. Defaults to 120 seconds. */
  startTimeoutMs?: number;
}

function outbound(data: unknown): EvaluatorWorkerOutbound | undefined {
  return data !== null && typeof data === 'object' ? data as EvaluatorWorkerOutbound : undefined;
}

export function createEvaluatorClient(options: EvaluatorClientOptions) {
  const worker = options.createWorker?.()
    ?? new Worker(new URL('./evaluator.worker.ts', import.meta.url), { type: 'module' });
  const rpc = createWorkerRpc({
    worker,
    label: 'IFCX evaluator worker',
    requestTimeoutMs: options.requestTimeoutMs ?? 30_000,
    onRequestTimeout: 'kill',
    decode: data => {
      const message = outbound(data);
      if (message?.type === 'result') return { id: message.id, value: message.result };
      if (message?.type === 'error') return { id: message.id, error: new Error(message.message) };
      return undefined;
    },
  });
  const ready = rpc.start({
    post: () => rpc.notify({ type: 'init' } satisfies EvaluatorWorkerInbound),
    accept: data => {
      const message = outbound(data);
      if (message?.type === 'ready') return { ready: undefined };
      if (message?.type === 'init-error') return { error: new Error(message.message) };
      return undefined;
    },
    timeoutMs: options.startTimeoutMs ?? 120_000,
  });

  // One request at a time, so a queued request's deadline starts when the worker can take it.
  let queue: Promise<unknown> = ready;
  return {
    get alive(): boolean {
      return rpc.alive;
    },
    evaluate(input: WorkerInput): Promise<WorkerResult> {
      const run = () => rpc.request<WorkerResult>(id => ({ type: 'evaluate', id, input } satisfies EvaluatorWorkerInbound));
      const result = queue.then(run, run);
      queue = result.catch(() => undefined);
      return result;
    },
    dispose(): void {
      rpc.dispose(new Error('IFCX evaluator is disposed'));
    },
  };
}
