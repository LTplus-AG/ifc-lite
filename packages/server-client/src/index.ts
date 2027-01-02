// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * @ifc-lite/server-client
 *
 * TypeScript client SDK for IFC-Lite Server.
 *
 * @example
 * ```typescript
 * import { IfcServerClient } from '@ifc-lite/server-client';
 *
 * const client = new IfcServerClient({
 *   baseUrl: 'https://your-server.railway.app'
 * });
 *
 * // Full parse
 * const result = await client.parse(file);
 * console.log(`Processed ${result.stats.total_meshes} meshes`);
 *
 * // Streaming parse. The README shows how to draw the meshes: which ones to
 * // leave out, and how to keep each part in its place.
 * for await (const event of client.parseStream(file)) {
 *   if (event.type === 'batch') {
 *     console.log(`${event.meshes.length} more meshes`);
 *   }
 * }
 * ```
 */

export * from './client.js';
export { assertProcessedModelHash, isProcessedModelRef, normalizeProcessedModelHash, processedModelSize, type ProcessedModelRef } from './processed-model.js';
export * from './types.js';
export { IfcServerError } from './server-error.js';
export { decodeParquetGeometry, decodeParquetGeometryShapes, decodeOptimizedParquetGeometry, isParquetAvailable } from './parquet-decoder.js';
export type { SharedShape, SharedShapeGeometry, SharedShapeOccurrence } from './parquet-shared-shapes.js';
// The per-batch decoders of a cross-batch stream (#5407), for a consumer that
// kept the batches (object storage, a browser cache) and replays them without
// the live SSE response `parseParquetStream` reads.
export { SharedShapeTracker } from './parquet-shared-shapes.js';
export { StreamShapeStore, decodeCrossBatch, decodeCrossBatchShapes } from './parquet-stream-shapes.js';
export {
  decodeDataModel,
  ServerEntityIndex,
  type ServerEntityColumns,
  type EntityMetadata,
  type DataModel,
  type Quantity,
  type QuantitySet,
  type ClassificationAssociation,
  type MaterialAssociation,
  type DocumentAssociation,
} from './data-model-decoder.js';
