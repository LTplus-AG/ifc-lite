/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createWorkerTraceHost, type MessageEndpoint } from '@ifc-lite/load-trace';

// #6957: the worker's counter helpers, re-exported so geometry.worker.ts keeps one load-trace import.
export { countCopy, meterTypedArrayArgs } from '@ifc-lite/load-trace';

function workerEndpoint(): MessageEndpoint {
  const target: unknown = self;
  if (typeof target !== 'object' || target === null || typeof Reflect.get(target, 'postMessage') !== 'function') {
    throw new Error('Geometry worker global scope has no postMessage endpoint');
  }
  return target as MessageEndpoint;
}

/**
 * Worker-side load-trace spans (#6956): which geometry-worker requests become
 * a span when the pool enabled tracing (`enableWorkerTrace` in
 * geometry-parallel.ts). Each span is the whole serialised handler, posted back
 * as soon as it settles; untraced loads pass straight through.
 */
export const traceGeometryWorkerMessage = createWorkerTraceHost({
  spanNames: {
    init: 'worker.init',
    'scan-shard': 'shard.scan',
    'scan-file-shard': 'shard.scanFile',
    'prepass-streaming': 'prepass.scan',
    'prepass-streaming-sharded': 'prepass.sharded',
    'prepass-streaming-sparse': 'prepass.sparse',
    'resolve-styles-shard': 'styles.shard',
    'finalize-styles': 'styles.finalize',
    'stream-chunk': 'geometry.firstChunk',
  },
  // Only the first chunk: one span per slice would cost a message per batch.
  onceTypes: ['stream-chunk'],
  post: (message) => workerEndpoint().postMessage(message),
  endpoint: workerEndpoint,
});

/**
 * Post a pre-pass event. The host terminates the pre-pass worker as soon as it
 * receives the final `complete` event, before this worker's handler returns,
 * so the completed scan span and counters are flushed ahead of that message
 * (#6993). Merely draining finished spans loses the still-running handler.
 */
export function postPrepassEvent(event: unknown): void {
  if ((event as { type?: unknown } | null)?.type === 'complete') {
    traceGeometryWorkerMessage.flush('prepass.scan');
    traceGeometryWorkerMessage.flush('prepass.sharded');
    traceGeometryWorkerMessage.flush('prepass.sparse');
  }
  workerEndpoint().postMessage({ type: 'prepass-stream', event });
}
