// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

export type { Georeferencing } from './georeferencing.js';
import type { MeshCoordinateSpace } from './mesh-coordinate-space.js';
export { MESH_COORDINATE_SPACES, asMeshCoordinateSpace, withNarrowedCoordinateSpace, type MeshCoordinateSpace } from './mesh-coordinate-space.js';
import type { MeshData, ModelMetadata, ProcessingStats } from './core-types.js';
export type { ServerConfig, MeshData, ModelMetadata, CoordinateInfo, ProcessingStats } from './core-types.js';
export type {
  ParquetMetadataHeader,
  ParquetParseResponse,
  OptimizationStats,
  OptimizedParquetMetadataHeader,
  OptimizedParquetParseResponse,
  ParquetStreamEvent,
  ParquetStreamStartEvent,
  ParquetStreamProgressEvent,
  ParquetStreamBatchEvent,
  ParquetStreamCompleteEvent,
  ParquetStreamErrorEvent,
  ParquetBatch,
  ParquetStreamResult,
} from './parquet-types.js';

// The `GeometryDiagnostics` wire shape lives in `geometry-diagnostics-types.ts`
// and is re-exported here, so this module's public surface is unchanged (#3857).
export * from './geometry-diagnostics-types.js';

// ============================================
// 2D Symbol Data (IfcAnnotation + IfcGrid)
// ============================================
//
// UNRESOLVED SCALARS. `world_y` and `hatch_angle_secondary` arrive as `null`
// when the server could not resolve them — the Rust model spells that
// `f32::NAN` and `serde_json` writes a non-finite float as JSON `null`.
//
// `null` is NOT `0`. `world_y: 0` is a real elevation at datum; `world_y:
// null` means the placement chain never produced one. Branch on `x === null`
// (or `typeof x === 'number'`) — do not coerce, because `Number(null)` is `0`
// and would silently invent a datum-level elevation. Anything that buckets or
// sorts by elevation must exclude the `null`s rather than treat them as zero.

// The symbolic (2D drawing) wire shapes live in `symbolic-types.ts` and are
// re-exported here, so this module's public surface is unchanged (#3199).
// `export *` re-exports without binding locally, so the names this file still
// REFERENCES are imported too.
import type { SymbolicData } from './symbolic-types.js';
export * from './symbolic-types.js';

/**
 * Full parse response with all meshes.
 */
export interface ParseResponse {
  /** Cache key for this result (SHA256 of file content) */
  cache_key: string;
  /** All meshes extracted from the IFC file */
  meshes: MeshData[];
  /**
   * Coordinate space of serialized mesh vertices. Absent on older servers,
   * and on a server that sent a value outside the three tiers (see
   * [`MeshCoordinateSpace`]): the client refuses to pass an unrecognised tag
   * off as one of them.
   */
  mesh_coordinate_space?: MeshCoordinateSpace;
  /** IfcSite ObjectPlacement as a column-major 4×4 matrix (metres). */
  site_transform?: number[];
  /** IfcBuilding ObjectPlacement as a column-major 4×4 matrix (metres). */
  building_transform?: number[];
  /** Model metadata */
  metadata: ModelMetadata;
  /** Processing statistics */
  stats: ProcessingStats;
  /**
   * 2D symbol data (`IfcAnnotation` + `IfcGrid`). Omitted when the model has
   * no 2D symbols.
   */
  symbolic_data?: SymbolicData;
}

/** Metadata-only response (no geometry). */
export interface MetadataResponse {
  /** Total number of entities */
  entity_count: number;
  /** Geometry jobs a default parse schedules, equal to that parse's `metadata.geometry_entity_count` (#8341). Counts IfcBuildingStorey, IfcFacility and IfcFacilityPart (and subtypes) only when they carry a Representation, and one job per type-only representation map. */
  geometry_count: number;
  /** IFC schema version */
  schema_version: string;
  /** File size in bytes */
  file_size: number;
  /** Records refused for a `u32`-overflowing name (#3395). Absent on older servers: "not scanned for", never "clean". */
  oversized_id_count?: number;
  /** The scan stopped at a record with no `;` (#3695), so `entity_count` is partial. Absent on older servers, as above. */
  malformed_record_found?: boolean;
}

/** Health check response. */
export interface HealthResponse {
  /** Server status */
  status: string;
  /** Server version */
  version: string;
  /** Service name */
  service: string;
}

/**
 * The body of every error response from the server, on every route and
 * status. The client decodes it into an `IfcServerError`.
 */
export interface ErrorResponse {
  /** Human-readable message. */
  error: string;
  /** Stable identifier to branch on (`NOT_FOUND`, `BAD_REQUEST`, `OVERLOADED`, ...). */
  code: string;
}

/**
 * Server-Sent Event types for streaming responses.
 */
export type StreamEvent =
  | StreamStartEvent
  | StreamProgressEvent
  | StreamBatchEvent
  | StreamCompleteEvent
  | StreamErrorEvent;

/**
 * Initial event with estimated totals.
 */
export interface StreamStartEvent {
  type: 'start';
  /** Estimated number of geometry entities */
  total_estimate: number;
}

/**
 * Progress update event.
 */
export interface StreamProgressEvent {
  type: 'progress';
  /** Number of entities processed */
  processed: number;
  /** Total entities to process */
  total: number;
  /** Current entity type being processed */
  current_type: string;
}

/**
 * Batch of processed meshes.
 */
export interface StreamBatchEvent {
  type: 'batch';
  /** Meshes in this batch */
  meshes: MeshData[];
  /** Batch sequence number */
  batch_number: number;
}

/**
 * Processing complete event.
 */
export interface StreamCompleteEvent {
  type: 'complete';
  /** Final processing statistics */
  stats: ProcessingStats;
  /** Model metadata */
  metadata: ModelMetadata;
  /**
   * @deprecated Not sent by a server that includes #7676. `/parse/stream`
   * caches nothing, and the bare file hash this carried named no cache entry
   * (`GET /api/v1/cache/{key}` refused it). Use `parse()` or a Parquet method
   * for a `cache_key` to fetch by later.
   */
  cache_key?: string;
  /**
   * 2D symbol data (`IfcAnnotation` + `IfcGrid`). Omitted when the model has
   * no 2D symbols.
   */
  symbolic_data?: SymbolicData;
}

/**
 * Error event.
 */
export interface StreamErrorEvent {
  type: 'error';
  /** Error message */
  message: string;
  /** The error envelope's `code` (e.g. `PARSE_MEMORY_LIMIT`), when the server sends one */
  code?: string;
}
