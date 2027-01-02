// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { reviveJsonMeshTypedArrays } from './json-mesh-typed-arrays.js';
import { pollCachedData } from './poll-cached-data.js';
import { bodyBudgetMs } from './request-deadline.js';
import { withNarrowedCoordinateSpace,
  type HealthResponse,
  type MetadataResponse,
  type OptimizedParquetParseResponse,
  type ParquetBatch,
  type ParquetParseResponse,
  type ParquetStreamResult,
  type ParseResponse,
  type ServerConfig,
  type StreamEvent,
  type SymbolicData,
} from './types.js';
import { isParquetAvailable } from './parquet-decoder.js';
import { dataModelQuery, parquetStreamQuery, parseQuery } from './parse-query.js';
import { compressedUploadForm, parseRequestSignal } from './parse-request.js';
import type { ProcessedModelRef } from './processed-model.js';
import type { ParseRequestOptions, ParseStreamOptions } from './parse-options.js';
import { serverErrorFromResponse, IfcServerError } from './server-error.js';
import {
  executeParseParquet,
  executeParseParquetOptimized,
  type ClientTransport,
} from './client-parquet.js';
import {
  executeGetMetadata,
  executeParseParquetStream,
  executeParseStream,
} from './client-streams.js';

/**
 * Client for the IFC-Lite Server API.
 *
 * @example
 * ```typescript
 * const client = new IfcServerClient({
 *   baseUrl: 'https://ifc-lite.railway.app'
 * });
 *
 * // Check server health
 * const health = await client.health();
 * console.log(health.status);
 *
 * // Parse IFC file
 * const result = await client.parse(file);
 * console.log(`Meshes: ${result.meshes.length}`);
 * ```
 */
export type { ParseRequestOptions, ParseStreamOptions } from './parse-options.js';

/** Build the query string shared by the parse endpoints. */
export class IfcServerClient {
  private baseUrl: string;
  private readonly token?: string;
  private timeout: number;
  private readonly transport: ClientTransport;

  /**
   * Create a new IFC server client.
   *
   * @param config - Client configuration
   */
  constructor(config: ServerConfig) {
    // Remove trailing slash from base URL
    this.baseUrl = config.baseUrl.replace(/\/$/, '');
    this.timeout = config.timeout ?? 300000; // 5 minutes default
    this.token = config.token;
    const readBaseUrl = () => this.baseUrl;
    const readTimeout = () => this.timeout;
    this.transport = {
      get baseUrl(): string {
        return readBaseUrl();
      },
      get timeout(): number {
        return readTimeout();
      },
      authHeaders: (extra) => this.authHeaders(extra),
      postParse: (url, signal, body, extraHeaders) => this.postParse(url, signal, body, extraHeaders),
      streamUrl: (options, hash) => this.streamUrl(options, hash),
      handleError: (response) => this.handleError(response),
    };
  }
  /**
   * Authorization header for servers running with `IFC_SERVER_API_TOKEN`.
   * Empty when no token is configured, so open servers see no change.
   */
  private authHeaders(extra?: Record<string, string>): Record<string, string> {
    return this.token
      ? { Authorization: `Bearer ${this.token}`, ...extra }
      : { ...extra };
  }

  /** The streaming route; with `hash` (already normalized), the bodiless ask for a stored result. */
  private postParse(url: string, signal?: AbortSignal, body?: FormData, extraHeaders?: Record<string, string>): Promise<Response> {
    return fetch(url, {
      method: 'POST', headers: this.authHeaders(extraHeaders), body,
      signal: parseRequestSignal(signal, this.timeout),
    });
  }

  private streamUrl(options?: ParseStreamOptions, hash?: string): string {
    return `${this.baseUrl}/api/v1/parse/parquet-stream${parquetStreamQuery(options, hash)}`;
  }

  /**
   * Check server health.
   *
   * @returns Health status
   */
  async health(): Promise<HealthResponse> {
    const response = await fetch(`${this.baseUrl}/api/v1/health`, {
      signal: AbortSignal.timeout(this.timeout),
    });

    if (!response.ok) {
      throw await this.handleError(response);
    }

    return response.json();
  }

  /**
   * Parse IFC file and return all geometry.
   *
   * For large files (>10MB), consider using `parseStream()` instead
   * to receive progressive updates.
   *
   * @param file - File or ArrayBuffer containing IFC data
   * @returns Parse result with all meshes
   *
   * @example
   * ```typescript
   * const result = await client.parse(file);
   * for (const mesh of result.meshes) {
   *   const object = createMesh(mesh.positions, mesh.indices, mesh.color);
   *   // Positions are relative to `origin`; the field is absent when it is zero.
   *   object.position.set(...(mesh.origin ?? [0, 0, 0]));
   *   scene.add(object);
   * }
   * ```
   */
  async parse(file: File | ArrayBuffer, options?: ParseRequestOptions): Promise<ParseResponse> {
    options?.signal?.throwIfAborted();
    const formData = await compressedUploadForm(file);
    const response = await this.postParse(`${this.baseUrl}/api/v1/parse${parseQuery(options)}`, options?.signal, formData);

    if (!response.ok) {
      throw await this.handleError(response);
    }

    const parsed = await response.json();
    reviveJsonMeshTypedArrays(parsed);
    return withNarrowedCoordinateSpace<ParseResponse>(parsed);
  }

  /**
   * Parse IFC file and return geometry in Parquet format.
   *
   * Cache-aware: computes file hash client-side and checks cache before uploading.
   * Requires `parquet-wasm` and `apache-arrow` peer dependencies.
   *
   * @param file - File or ArrayBuffer containing IFC data, or a {@link ProcessedModelRef} to fetch a stored result
   * @returns Parse result with all meshes (decoded from Parquet)
   */
  parseParquet(file: File | ArrayBuffer | ProcessedModelRef, options?: ParseRequestOptions): Promise<ParquetParseResponse> {
    return executeParseParquet(this.transport, file, options);
  }

  /**
   * Parse IFC file with streaming Parquet response for progressive rendering.
   *
   * Hash-probes `/parse/parquet-stream` first before uploading unless `skipCacheProbe` is set (issue #3901).
   * After streaming completes, fetch the data model via `fetchDataModel(cacheKey)`.
   *
   * @param file - IFC file to parse (File or ArrayBuffer), or a {@link ProcessedModelRef} to replay a stored result
   * @param onBatch - Callback for each geometry batch (for immediate rendering)
   * @returns Final result with cache_key, stats, and metadata
   */
  parseParquetStream(
    file: File | ArrayBuffer | ProcessedModelRef,
    onBatch: (batch: ParquetBatch) => void,
    options?: ParseStreamOptions
  ): Promise<ParquetStreamResult> {
    return executeParseParquetStream(this.transport, file, onBatch, options);
  }

  /**
   * Fetch the data model for a previously parsed file.
   * 
   * The data model is processed in the background after geometry is returned.
   * This method polls until the data model is ready (with exponential backoff).
   *
   * @param cacheKey - The cache key from the geometry parse response
   * @param options - Maximum number of retries (default: 10), or an options
   *   object with `maxRetries`, `signal`, and `dataModelEntities`. Pass the same
   *   `dataModelEntities` the parse call used (#6034): the full and the
   *   rooted-only data model are separate entries, and each is served only to
   *   a request that names it. The parse call's own options object works here.
   * @returns Data model Parquet buffer, or null for 404 or exhausted pending (202) responses.
   * @throws HTTP errors, exhausted transport failures, decode failures, or caller cancellation.
   * Pass `signal` in the options object to cancel requests and backoff.
   *
   * @example
   * ```typescript
   * const geometryResult = await client.parseParquet(file);
   * // Start rendering geometry immediately...
   * 
   * // Then fetch data model in background
   * const dataModelBuffer = await client.fetchDataModel(geometryResult.cache_key);
   * if (dataModelBuffer) {
   *   const dataModel = await decodeDataModel(dataModelBuffer);
   * }
   *
   * // Objects only (#6034): same option on the parse and on the fetch.
   * const options = { dataModelEntities: 'rooted' } as const;
   * const optimized = await client.parseParquetOptimized(file, options);
   * const rootedBuffer = await client.fetchDataModel(optimized.cache_key, options);
   * ```
   */
  async fetchDataModel(
    cacheKey: string,
    options: number | (Pick<ParseRequestOptions, 'dataModelEntities'> & { maxRetries?: number; signal?: AbortSignal }) = 10
  ): Promise<ArrayBuffer | null> {
    const settings = typeof options === 'number' ? { maxRetries: options } : options;
    return pollCachedData(
      `${this.baseUrl}/api/v1/parse/data-model/${cacheKey}${dataModelQuery(settings)}`,
      this.authHeaders(), { ...settings, bodyTimeoutMs: bodyBudgetMs(this.timeout) }, response => response.arrayBuffer(), response => this.handleError(response),
    );
  }

  /**
   * Fetch the 2D symbol stream (`IfcAnnotation` + `IfcGrid`) for a previously
   * parsed file.
   *
   * The JSON endpoints (`parse`, `parseStream`) and the streaming Parquet path
   * already deliver `symbolic_data` inline. This helper is for the binary
   * Parquet transports (`parseParquet`, `parseParquetOptimized`) whose payloads
   * can't carry it inline — fetch it by the `cache_key` returned in their
   * result, mirroring {@link fetchDataModel}.
   *
   * Symbolic data is cached synchronously by the non-streaming endpoints, so
   * this typically returns on the first attempt; the streaming endpoint caches
   * it in the background, hence the bounded retry.
   *
   * @param cacheKey - The `cache_key` from a parse response
   * @param options - Retry count (default: 10), or `{ maxRetries, signal }`.
   * @returns Decoded symbol data, or null for 404 or exhausted pending (202) responses.
   * @throws HTTP errors, exhausted transport failures, decode failures, or caller cancellation.
   * Pass `{ maxRetries, signal }` to cancel requests and backoff.
   *
   * @example
   * ```typescript
   * const result = await client.parseParquet(file);
   * const symbols = await client.fetchSymbolic(result.cache_key);
   * if (symbols) {
   *   console.log(`${symbols.grid_axes.length} grid axes, ${symbols.texts.length} labels`);
   * }
   * ```
   */
  async fetchSymbolic(
    cacheKey: string,
    options: number | { maxRetries?: number; signal?: AbortSignal } = 10,
  ): Promise<SymbolicData | null> {
    return pollCachedData(
      `${this.baseUrl}/api/v1/parse/symbolic/${cacheKey}`, this.authHeaders(),
      { ...(typeof options === 'number' ? { maxRetries: options } : options), bodyTimeoutMs: bodyBudgetMs(this.timeout) },
      async response => (await response.json()) as SymbolicData, response => this.handleError(response),
    );
  }

  /**
   * Check if Parquet parsing is available.
   *
   * @returns true if parquet-wasm is available for parseParquet()
   */
  async isParquetSupported(): Promise<boolean> {
    return isParquetAvailable();
  }

  /**
   * Parse IFC file using the ara3d BOS-optimized Parquet format.
   * Requires `parquet-wasm` and `apache-arrow` peer dependencies.
   *
   * @param file - File or ArrayBuffer containing IFC data
   * @returns Parse result with all meshes (decoded from optimized Parquet)
   */
  parseParquetOptimized(file: File | ArrayBuffer, options?: ParseRequestOptions): Promise<OptimizedParquetParseResponse> {
    return executeParseParquetOptimized(this.transport, file, options);
  }

  /**
   * Parse IFC file with streaming response.
   *
   * @param file - File or ArrayBuffer containing IFC data
   * @yields Stream events (start, progress, batch, complete, error)
   * @throws If the stream ends without a `complete` or `error` event — a dropped connection or a server-side failure mid-parse.
   */
  async *parseStream(
    file: File | ArrayBuffer,
    options?: ParseRequestOptions
  ): AsyncGenerator<StreamEvent> {
    yield* executeParseStream(this.transport, file, options);
  }

  /**
   * Get quick metadata about an IFC file without processing geometry.
   *
   * @param file - File or ArrayBuffer containing IFC data
   * @returns Metadata about the file
   */
  getMetadata(file: File | ArrayBuffer): Promise<MetadataResponse> {
    return executeGetMetadata(this.transport, file);
  }

  /**
   * Retrieve a cached parse result by key.
   *
   * @param key - The request `cache_key` a parse returned (`result.cache_key`):
   *   the file's SHA-256 plus its opening-filter suffix, and a `-q{level}`
   *   suffix for a non-default tessellation quality. Not the bare hash.
   * @returns Cached parse result, or null if the server has not cached one
   * @throws {IfcServerError} `BAD_REQUEST` when `key` is not a request cache key
   *
   * @example
   * ```typescript
   * // Store the cache key from a previous parse
   * const result = await client.parse(file);
   * const cacheKey = result.cache_key;
   *
   * // Later, retrieve from cache
   * const cached = await client.getCached(cacheKey);
   * if (cached) {
   *   console.log('Loaded from cache!');
   * }
   * ```
   */
  async getCached(key: string): Promise<ParseResponse | null> {
    const response = await fetch(`${this.baseUrl}/api/v1/cache/${key}`, {
      headers: this.authHeaders(),
      signal: AbortSignal.timeout(this.timeout),
    });

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw await this.handleError(response);
    }

    const parsed = await response.json();
    reviveJsonMeshTypedArrays(parsed);
    return withNarrowedCoordinateSpace<ParseResponse>(parsed);
  }

  /** Decode an error response from the server (the `{ error, code }` envelope). */
  private handleError(response: Response): Promise<IfcServerError> {
    return serverErrorFromResponse(response);
  }
}
