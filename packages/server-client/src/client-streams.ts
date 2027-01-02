/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Streaming parse and metadata helpers for `IfcServerClient`.
 */

import { bodyBudgetMs, METADATA_HEADER_TIMEOUT_MS, requestDeadline } from './request-deadline.js';
import type {
  MetadataResponse,
  ParquetBatch,
  ParquetStreamResult,
  StreamEvent,
} from './types.js';
import { isParquetAvailable } from './parquet-decoder.js';
import { parseQuery } from './parse-query.js';
import { computeFileHash } from './file-hash.js';
import { writeClientLog } from './console-stderr.js';
import { assertProcessedModelHash, isProcessedModelRef, type ProcessedModelRef } from './processed-model.js';
import type { ParseRequestOptions, ParseStreamOptions } from './parse-options.js';
import {
  consumeParquetStream,
  STREAM_ENDED_WITHOUT_TERMINAL_EVENT,
} from './parquet-stream-events.js';
import type { ClientTransport } from './client-parquet.js';
import { reviveJsonMeshTypedArrays } from './json-mesh-typed-arrays.js';

/**
 * How long the hash-only cache probe may take to answer with its HEADERS
 * before the client gives up and uploads (issue #3901).
 *
 * Short on purpose, and short of `timeout`, which covers the replay body once
 * the headers have arrived. The probe's whole value is being cheaper than the
 * upload; a probe that is not cheap has to get out of the way of it. Matches
 * the 5s the `/cache/check` request it replaced used, for the same reason.
 */
const PROBE_HEADER_TIMEOUT_MS = 5000;

/**
 * Probe statuses that mean "no cached replay, send the file", as opposed to a
 * failure worth surfacing.
 *
 * `404` is the server saying it looked and found nothing. The rest are a
 * server that does not understand the probe at all: `@ifc-lite/server-client`
 * is published to npm and pointed at a user-supplied `baseUrl`, so a client
 * upgraded ahead of a self-hosted server is ordinary. On a server built before
 * #3901 the route's `Multipart` extractor rejects a bodyless POST with `400`
 * (axum's InvalidBoundary); `405`/`415`/`501` cover a proxy or a future server
 * refusing the shape. Treating those as a failure would take the streaming
 * path from working to broken on every such deployment, when uploading is
 * right there and always correct. `503` is admission shedding: queueing for
 * the upload is the older, better behaviour.
 */
const PROBE_NOT_ANSWERED = new Set([400, 404, 405, 415, 501, 503]);

export async function executeParseParquetStream(
  transport: ClientTransport,
  file: File | ArrayBuffer | ProcessedModelRef,
  onBatch: (batch: ParquetBatch) => void,
  options?: ParseStreamOptions,
): Promise<ParquetStreamResult> {
  options?.signal?.throwIfAborted();
  const parquetReady = await isParquetAvailable();
  if (!parquetReady) {
    throw new Error(
      'Parquet streaming requires parquet-wasm and apache-arrow. ' +
      'Install them with: npm install parquet-wasm apache-arrow'
    );
  }

  if (isProcessedModelRef(file)) { // the reference is the whole request: no hash, no upload, a miss is an error
    const start = performance.now();
    const response = await transport.postParse(transport.streamUrl(options, assertProcessedModelHash(file.sha256)), options?.signal);
    if (!response.ok) throw await transport.handleError(response);
    return consumeParquetStream(response, onBatch, start, options);
  }

  const fileSize = file instanceof File ? file.size : file.byteLength;
  const fileName = file instanceof File ? file.name : 'model.ifc';

  if (!options?.skipCacheProbe) {
    // Hash locally and ask by hash. On a hit this is the WHOLE request: the
    // 40 MB the upload would have cost never leaves the machine.
    const hashStart = performance.now();
    const hash = await computeFileHash(file);
    writeClientLog(`[client] Stream: computed hash in ${(performance.now() - hashStart).toFixed(0)}ms: ${hash.substring(0, 16)}...`);

    // Two budgets on one signal. The probe's HEADERS must arrive fast or the
    // probe is not worth waiting for — the upload it is trying to avoid
    // would already be in flight. Once they do, the same request is the
    // replay, and draining it gets the full request timeout. Without the
    // split, a server that is slow to answer burns `this.timeout` (5 min by
    // default) and then rejects with an AbortError that never reaches the
    // fallback below, so the load dies instead of uploading.
    const controller = new AbortController();
    const signal = options?.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
    let timer = setTimeout(() => controller.abort(), PROBE_HEADER_TIMEOUT_MS);
    const probeStart = performance.now();

    let probe: Response | null = null;
    try {
      probe = await fetch(transport.streamUrl(options, hash), { method: 'POST', headers: transport.authHeaders(), signal });
    } catch (error) {
      options?.signal?.throwIfAborted();
      // A probe that times out or fails to connect is not an answer about
      // the cache. Upload, which is what would have happened without it.
      console.warn('[client] Stream: hash probe failed; uploading instead:', error);
    } finally {
      clearTimeout(timer);
    }

    if (probe?.ok) {
      writeClientLog(`[client] Stream: cache HIT by hash (${(performance.now() - probeStart).toFixed(0)}ms) - replaying without upload`);
      timer = setTimeout(() => controller.abort(), transport.timeout);
      try {
        return await consumeParquetStream(probe, onBatch, probeStart, options);
      } finally {
        clearTimeout(timer);
      }
    }

    if (probe && !PROBE_NOT_ANSWERED.has(probe.status)) {
      // A real server-side failure. Surfacing it beats silently spending the
      // upload the probe exists to avoid.
      throw await transport.handleError(probe);
    }
    await probe?.body?.cancel();
    writeClientLog(`[client] Stream: no cached replay (${(performance.now() - probeStart).toFixed(0)}ms) - uploading`);
  }

  options?.signal?.throwIfAborted();
  writeClientLog(`[client] Stream: starting upload for ${fileName} (${(fileSize / 1024 / 1024).toFixed(1)}MB)`);

  const formData = new FormData();
  formData.append('file', file instanceof File ? file : new Blob([file]), fileName);

  const uploadStart = performance.now();
  const response = await transport.postParse(transport.streamUrl(options), options?.signal, formData);

  if (!response.ok) {
    throw await transport.handleError(response);
  }

  return consumeParquetStream(response, onBatch, uploadStart, options);
}

export async function* executeParseStream(
  transport: ClientTransport,
  file: File | ArrayBuffer,
  options?: ParseRequestOptions,
): AsyncGenerator<StreamEvent> {
  options?.signal?.throwIfAborted();
  const formData = new FormData();
  const blob = file instanceof File ? file : new Blob([file], { type: 'application/octet-stream' });
  formData.append(
    'file',
    blob,
    file instanceof File ? file.name : 'model.ifc'
  );

  const response = await transport.postParse(`${transport.baseUrl}/api/v1/parse/stream${parseQuery(options)}`, options?.signal, formData, { Accept: 'text/event-stream' });

  if (!response.ok) {
    throw await transport.handleError(response);
  }

  if (!response.body) {
    throw new Error('Response body is null');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  // A stream that stops before `complete`/`error` is a failed parse, not
  // a finished one — the same contract `parseStreamToParquet` enforces.
  let terminated = false;

  // Decode one SSE frame. Returns undefined (and warns) for a frame we
  // cannot parse, so a dropped event is never invisible. The yield must
  // stay outside the try: an error thrown *into* this generator by the
  // consumer surfaces at the yield point and would be swallowed as if it
  // were a malformed frame.
  const decodeFrame = (frame: string): StreamEvent | undefined => {
    if (!frame.startsWith('data: ')) return undefined;
    let event: StreamEvent;
    try {
      event = JSON.parse(frame.slice(6)) as StreamEvent;
    } catch (err) {
      console.warn('[client] Skipping malformed SSE event:', frame, err);
      return undefined;
    }
    reviveJsonMeshTypedArrays(event);
    return event;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });

      // Parse SSE events
      const lines = buffer.split('\n\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const data = decodeFrame(line);
        if (!data) continue;
        if (data.type === 'complete' || data.type === 'error') terminated = true;
        yield data;
      }
    }

    // Process remaining buffer
    const tail = decodeFrame(buffer);
    if (tail) {
      if (tail.type === 'complete' || tail.type === 'error') terminated = true;
      yield tail;
    }

    if (!terminated) {
      throw new Error(STREAM_ENDED_WITHOUT_TERMINAL_EVENT);
    }
  } finally {
    reader.releaseLock();
  }
}

export async function executeGetMetadata(
  transport: ClientTransport,
  file: File | ArrayBuffer,
): Promise<MetadataResponse> {
  const formData = new FormData();
  formData.append(
    'file',
    file instanceof File ? file : new Blob([file]),
    file instanceof File ? file.name : 'model.ifc'
  );

  // 30 s for the upload and the server's answer, then the client timeout (at least 30 s) for the body (see `requestDeadline`).
  const deadline = requestDeadline();
  deadline.arm(METADATA_HEADER_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${transport.baseUrl}/api/v1/parse/metadata`, {
      method: 'POST',
      headers: transport.authHeaders(),
      body: formData,
      signal: deadline.signal,
    });
  } finally {
    deadline.clear();
  }
  deadline.arm(bodyBudgetMs(transport.timeout));
  try {
    if (!response.ok) {
      throw await transport.handleError(response);
    }
    return await response.json();
  } finally {
    deadline.clear();
  }
}
