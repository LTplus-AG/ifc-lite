/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Parquet parse and cache-lookup helpers for `IfcServerClient`.
 */

import {
  withNarrowedCoordinateSpace,
  type OptimizedParquetMetadataHeader,
  type OptimizedParquetParseResponse,
  type ParquetMetadataHeader,
  type ParquetParseResponse,
} from './types.js';
import {
  decodeOptimizedParquetGeometry,
  decodeParquetGeometry,
  decodeParquetGeometryShapes,
  isParquetAvailable,
} from './parquet-decoder.js';
import { writeClientLog } from './console-stderr.js';
import { parseQuery } from './parse-query.js';
import { computeFileHash } from './file-hash.js';
import { compressedUploadForm, compressGzip, parseRequestSignal } from './parse-request.js';
import { assertProcessedModelHash, isProcessedModelRef, type ProcessedModelRef } from './processed-model.js';
import type { ParseRequestOptions, ParseStreamOptions } from './parse-options.js';
import { IfcServerError } from './server-error.js';

export interface ClientTransport {
  readonly baseUrl: string;
  readonly timeout: number;
  authHeaders(extra?: Record<string, string>): Record<string, string>;
  postParse(url: string, signal?: AbortSignal, body?: FormData, extraHeaders?: Record<string, string>): Promise<Response>;
  streamUrl(options?: ParseStreamOptions, hash?: string): string;
  handleError(response: Response): Promise<IfcServerError>;
}

export async function executeParseParquet(
  transport: ClientTransport,
  file: File | ArrayBuffer | ProcessedModelRef,
  options?: ParseRequestOptions,
): Promise<ParquetParseResponse> {
  options?.signal?.throwIfAborted();
  // Check if Parquet decoding is available
  const parquetReady = await isParquetAvailable();
  if (!parquetReady) {
    throw new Error(
      'Parquet parsing requires parquet-wasm and apache-arrow. ' +
      'Install them with: npm install parquet-wasm apache-arrow'
    );
  }

  if (isProcessedModelRef(file)) {
    const sha256 = assertProcessedModelHash(file.sha256);
    const stored = await fetchCachedGeometry(transport, sha256, options);
    if (!stored) throw new IfcServerError(`No processed model is stored for ${sha256.substring(0, 16)}...`, 404, 'NOT_FOUND');
    return stored;
  }
  // Step 1: Compute hash client-side (fast, ~50ms for large files)
  const hashStart = performance.now();
  const hash = await computeFileHash(file);
  const hashTime = performance.now() - hashStart;
  writeClientLog(`[client] Computed file hash in ${hashTime.toFixed(0)}ms: ${hash.substring(0, 16)}...`);

  // Step 2: Check if already cached
  const cacheCheckStart = performance.now();
  const cacheCheck = await fetch(`${transport.baseUrl}/api/v1/cache/check/${hash}${parseQuery(options, true)}`, {
    method: 'GET',
    headers: transport.authHeaders(),
    signal: parseRequestSignal(options?.signal, 5000), // 5s timeout for cache check
  });

  // Cache HIT - fetch without uploading! The check only sees an entry is there;
  // a 404 from the fetch means it was unusable and dropped: upload rewrites it (#7676).
  const cached = cacheCheck.ok ? await fetchCachedGeometry(transport, hash, options) : null;
  if (cached) return cached;

  // Cache MISS - upload and process as usual
  writeClientLog(`[client] Cache ${cacheCheck.ok ? 'entry unusable' : 'MISS'} (check: ${(performance.now() - cacheCheckStart).toFixed(0)}ms) - uploading file`);
  return uploadAndProcessParquet(transport, file, hash, options);
}

/**
 * Fetch cached geometry directly without uploading the file.
 * @private
 */
async function fetchCachedGeometry(
  transport: ClientTransport,
  hash: string,
  options?: ParseRequestOptions,
): Promise<ParquetParseResponse | null> {
  const fetchStart = performance.now();
  const response = await fetch(`${transport.baseUrl}/api/v1/cache/geometry/${hash}${parseQuery(options, true)}`, {
    method: 'GET',
    headers: transport.authHeaders(),
    signal: parseRequestSignal(options?.signal, transport.timeout),
  });

  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok) {
    throw await transport.handleError(response);
  }

  const fetchTime = performance.now() - fetchStart;
  writeClientLog(`[client] Fetched cached geometry in ${fetchTime.toFixed(0)}ms`);

  // Extract metadata from header
  const metadataHeader = response.headers.get('X-IFC-Metadata');
  if (!metadataHeader) {
    throw new Error('Missing X-IFC-Metadata header in cached geometry response');
  }

  const metadata = withNarrowedCoordinateSpace<ParquetMetadataHeader>(JSON.parse(metadataHeader));

  // Get binary payload
  const payloadBuffer = await response.arrayBuffer();
  const payloadSize = payloadBuffer.byteLength;

  // Parse response (same format as upload path)
  return parseParquetResponse(payloadBuffer, metadata, payloadSize, options);
}

/**
 * Upload file and process on server.
 * @private
 */
async function uploadAndProcessParquet(
  transport: ClientTransport,
  file: File | ArrayBuffer,
  hash: string,
  options?: ParseRequestOptions,
): Promise<ParquetParseResponse> {
  const fileSize = file instanceof File ? file.size : file.byteLength;
  const fileName = file instanceof File ? file.name : 'model.ifc';

  // Skip compression for large files (>50MB) - compression time exceeds transfer savings
  // Also skip for localhost where bandwidth is not a bottleneck
  const isLocalhost = transport.baseUrl.includes('localhost') || transport.baseUrl.includes('127.0.0.1');
  const skipCompression = fileSize > 50 * 1024 * 1024 || isLocalhost;

  let uploadFile: Blob | File | ArrayBuffer;
  if (skipCompression) {
    writeClientLog(`[client] Skipping compression (file: ${(fileSize / 1024 / 1024).toFixed(1)}MB, localhost: ${isLocalhost})`);
    uploadFile = file instanceof File ? file : new Blob([file]);
  } else {
    const compressStart = performance.now();
    uploadFile = await compressGzip(file);
    writeClientLog(`[client] Compressed in ${(performance.now() - compressStart).toFixed(0)}ms: ${(fileSize / 1024 / 1024).toFixed(1)}MB → ${((uploadFile as Blob).size / 1024 / 1024).toFixed(1)}MB`);
  }

  const formData = new FormData();
  formData.append('file', uploadFile as Blob, fileName);

  const uploadStart = performance.now();
  const response = await transport.postParse(`${transport.baseUrl}/api/v1/parse/parquet${parseQuery(options, true)}`, options?.signal, formData);
  const uploadTime = performance.now() - uploadStart;
  writeClientLog(`[client] Upload and processing completed in ${uploadTime.toFixed(0)}ms`);

  if (!response.ok) {
    throw await transport.handleError(response);
  }

  // Extract metadata from header
  const metadataHeader = response.headers.get('X-IFC-Metadata');
  if (!metadataHeader) {
    throw new Error('Missing X-IFC-Metadata header in Parquet response');
  }

  const metadata = withNarrowedCoordinateSpace<ParquetMetadataHeader>(JSON.parse(metadataHeader));

  // Sanity check: the server cache key is the file hash plus request
  // suffixes (`{hash}-{opening_filter}[-q{level}]`), so verify derivation,
  // not equality — the old equality check warned on every fresh upload.
  if (!metadata.cache_key.startsWith(hash)) {
    console.warn(`[client] Cache key mismatch: expected a key derived from ${hash.substring(0, 16)}..., got ${metadata.cache_key.substring(0, 16)}...`);
  }

  // Get binary payload
  const payloadBuffer = await response.arrayBuffer();
  const payloadSize = payloadBuffer.byteLength;

  // Parse response (same format as cached path)
  return parseParquetResponse(payloadBuffer, metadata, payloadSize, options);
}

/**
 * Parse Parquet response payload into meshes.
 * @private
 */
async function parseParquetResponse(
  payloadBuffer: ArrayBuffer,
  metadata: ParquetMetadataHeader,
  payloadSize: number,
  options?: ParseRequestOptions,
): Promise<ParquetParseResponse> {
  // Extract geometry and data model from combined Parquet format
  // Format: [geometry_len][geometry_data][data_model_len][data_model_data]
  // Note: geometry_data itself contains [mesh_len][mesh_data][vertex_len][vertex_data][index_len][index_data]
  const view = new DataView(payloadBuffer);
  let offset = 0;

  // Detect format: check if payload starts with length prefix (wrapped format)
  // Even if metadata.data_model_stats is undefined, cached responses use wrapped format
  const firstLen = view.getUint32(0, true);
  const hasWrapper = firstLen > 0 && firstLen < payloadBuffer.byteLength && firstLen < payloadBuffer.byteLength - 4;

  let geometryData: ArrayBuffer;
  let dataModelBuffer: ArrayBuffer | undefined;

  if (hasWrapper) {
    // Wrapped format: [geometry_len][geometry_data][data_model_len][data_model_data]
    const geometryLen = firstLen;
    offset += 4;

    // Validate geometry length
    if (geometryLen > payloadBuffer.byteLength || geometryLen === 0 || offset + geometryLen > payloadBuffer.byteLength) {
      throw new Error(`Invalid geometry length: ${geometryLen}, buffer size: ${payloadBuffer.byteLength}, offset: ${offset}`);
    }

    geometryData = payloadBuffer.slice(offset, offset + geometryLen);
    offset += geometryLen;

    // Extract data model if present (need at least 4 bytes for the u32 length prefix)
    if (offset + 4 <= payloadBuffer.byteLength) {
      const dataModelLen = view.getUint32(offset, true);
      offset += 4;
      if (dataModelLen > 0 && offset + dataModelLen <= payloadBuffer.byteLength) {
        dataModelBuffer = payloadBuffer.slice(offset, offset + dataModelLen);
      }
    }
  } else {
    // Old format: geometry Parquet directly (no wrapper)
    writeClientLog('[client] Detected old format (no wrapper), using entire payload as geometry');
    geometryData = payloadBuffer;
    dataModelBuffer = undefined;
  }

  // Decode Parquet geometry
  const decodeStart = performance.now();
  const { meshes, shapes } = options?.sharedShapes
    ? await decodeParquetGeometryShapes(geometryData, options)
    : { meshes: await decodeParquetGeometry(geometryData, options), shapes: undefined };
  const decodeTime = performance.now() - decodeStart;

  return {
    cache_key: metadata.cache_key,
    meshes,
    ...(shapes ? { shared_shapes: shapes } : {}),
    mesh_coordinate_space: metadata.mesh_coordinate_space,
    site_transform: metadata.site_transform,
    building_transform: metadata.building_transform,
    metadata: metadata.metadata,
    stats: metadata.stats,
    parquet_stats: {
      payload_size: payloadSize,
      decode_time_ms: Math.round(decodeTime),
    },
    data_model: dataModelBuffer,
  };
}

export async function executeParseParquetOptimized(
  transport: ClientTransport,
  file: File | ArrayBuffer,
  options?: ParseRequestOptions,
): Promise<OptimizedParquetParseResponse> {
  options?.signal?.throwIfAborted();
  // Check if Parquet decoding is available
  const parquetReady = await isParquetAvailable();
  if (!parquetReady) {
    throw new Error(
      'Parquet parsing requires parquet-wasm and apache-arrow. ' +
      'Install them with: npm install parquet-wasm apache-arrow'
    );
  }

  const formData = await compressedUploadForm(file);
  const response = await transport.postParse(`${transport.baseUrl}/api/v1/parse/parquet/optimized${parseQuery(options)}`, options?.signal, formData);

  if (!response.ok) {
    throw await transport.handleError(response);
  }

  // Extract metadata from header
  const metadataHeader = response.headers.get('X-IFC-Metadata');
  if (!metadataHeader) {
    throw new Error('Missing X-IFC-Metadata header in optimized Parquet response');
  }

  const metadata = withNarrowedCoordinateSpace<OptimizedParquetMetadataHeader>(JSON.parse(metadataHeader));

  // Get binary payload
  const payloadBuffer = await response.arrayBuffer();
  const payloadSize = payloadBuffer.byteLength;

  // Decode optimized Parquet geometry
  const decodeStart = performance.now();
  const meshes = await decodeOptimizedParquetGeometry(payloadBuffer, metadata.vertex_multiplier);
  const decodeTime = performance.now() - decodeStart;

  return {
    cache_key: metadata.cache_key,
    meshes,
    mesh_coordinate_space: metadata.mesh_coordinate_space,
    site_transform: metadata.site_transform,
    building_transform: metadata.building_transform,
    metadata: metadata.metadata,
    stats: metadata.stats,
    optimization_stats: metadata.optimization_stats,
    parquet_stats: {
      payload_size: payloadSize,
      decode_time_ms: Math.round(decodeTime),
    },
  };
}
