/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createWorkerTraceHost } from '@ifc-lite/load-trace';
import { collectTransferableBuffers, postWorkerMessage, workerEndpoint } from './worker-post.js';

// #6957: the worker's counter helpers, re-exported so geometry.worker.ts keeps one load-trace import.
export { countCopy, meterTypedArrayArgs } from '@ifc-lite/load-trace';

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
  post: (message) => postWorkerMessage(message),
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
  const transfers = collectTransferableBuffers(event);
  postWorkerMessage({ type: 'prepass-stream', event }, transfers.length > 0 ? transfers : undefined);
}
