/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Structured-clone payload and memory snapshot types for `data-store-transport`.
 */

import type {
  EntityTableColumns,
  PropertyTableColumns,
  QuantityTableColumns,
  RelationshipGraphColumns,
} from '@ifc-lite/data';
import type { CompactEntityIndexColumns } from './compact-entity-index-columns.js';
import type { IfcDataStore } from './columnar-parser.js';
import type { GeoreferenceInfo } from './georef-extractor.js';
import type { MaterialInfo } from './material-resolver-types.js';
import type { SpatialHierarchyColumns } from './spatial-hierarchy-transport.js';

/** Worker memory and byte-accounting snapshot attached to transport results. */
export interface ParserMemorySnapshot {
  /** `performance.memory.usedJSHeapSize` from inside the parser worker (Chromium). */
  jsHeapBytes?: number;
  /** Per-realm bytes from `performance.measureUserAgentSpecificMemory()` (cross-origin-isolated). */
  uaMemoryBytes?: number;
  /** Total byte length of all transferable typed arrays in the payload. */
  transportBytes: number;
  /** Source buffer byteLength (unchanged by parse, included for the receiver's overall accounting). */
  sourceBytes: number;
  /** Wall-clock parse duration in milliseconds. */
  parseTimeMs: number;
}

/** Top-level cloneable worker-transport payload for an `IfcDataStore`. */
export interface DataStoreTransport {
  /** Worker-prepared render data (#3983); absent on older transports. */
  sourceContentKey?: string | null;
  georeferencing?: GeoreferenceInfo | null;
  fileSize: number;
  schemaVersion: IfcDataStore['schemaVersion'];
  sourceKind?: IfcDataStore['sourceKind'];
  sourceHeader?: IfcDataStore['sourceHeader'];
  entityCount: number;
  /** Byte offsets of the refused records the worker reported (#14546). */
  reportedRecords?: number[];
  /** Absent on older transports: the receiver's store then has no census, which means unknown (#14738). */
  dropCensus?: IfcDataStore['dropCensus'];
  scanWarnings?: IfcDataStore['scanWarnings'];
  unreadRecords?: IfcDataStore['unreadRecords'];
  parseTime: number;
  lengthUnitScale?: number;
  lengthUnitSource?: IfcDataStore['lengthUnitSource'];

  entityIndex: {
    byId: CompactEntityIndexColumns;
    byType: Array<[string, number[]]>;
  };
  deferredEntityIndex?: CompactEntityIndexColumns;

  strings: string[];
  entities: EntityTableColumns;
  properties: PropertyTableColumns;
  quantities: QuantityTableColumns;
  relationships: RelationshipGraphColumns;
  relationshipsPending?: true;
  selectionRelationshipIndex?: IfcDataStore['selectionRelationshipIndex'];

  spatialHierarchy?: SpatialHierarchyColumns;

  onDemandPropertyMap: Array<[number, number[]]>;
  onDemandQuantityMap: Array<[number, number[]]>;
  onDemandClassificationMap: Array<[number, number[]]>;
  onDemandMaterialMap: Array<[number, number[]]>;
  resolvedMaterials?: Array<[number, Array<[number, MaterialInfo]>]>;
  onDemandDocumentMap: Array<[number, number[]]>;

  memory?: ParserMemorySnapshot;
}

/**
 * Shape of the value `toTransport` returns: the cloneable payload plus the
 * list of `Transferable` buffers that should be moved (rather than copied)
 * via `postMessage(payload, transfers)`.
 */
export interface DataStoreTransportEnvelope {
  payload: DataStoreTransport;
  transfers: Transferable[];
}
