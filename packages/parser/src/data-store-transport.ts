/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Worker transport splits clone-safe columns from live store accessors.
 * toTransport serializes columns; fromTransport rebuilds their closures.
 * Source bytes stay in the shared buffer, supplied separately by the receiver.
 */

import {
  type StringTable as DataStringTable,
  StringTable,
  entityTableFromColumns,
  entityTableToColumns,
  propertyTableFromColumns,
  propertyTableToColumns,
  quantityTableFromColumns,
  quantityTableToColumns,
  relationshipGraphFromColumns,
  relationshipGraphToColumns,
} from '@ifc-lite/data';

import { CompactEntityIndex } from './compact-entity-index.js';
import {
  compactEntityIndexFromColumns,
  compactEntityIndexToColumns,
} from './compact-entity-index-transport.js';
import { reportedRecords } from './record-width.js';
import { asSourceBytes, type IfcSourceBytes } from './source-bytes.js';
import type { IfcDataStore } from './columnar-parser.js';
import { attachDataStoreAccessors } from './data-store-accessors.js';
import { LazyByTypeMap } from './lazy-by-type-map.js';
import {
  spatialHierarchyToColumns,
  spatialHierarchyFromColumns,
} from './spatial-hierarchy-transport.js';
import type {
  ParserMemorySnapshot,
  DataStoreTransport,
  DataStoreTransportEnvelope,
} from './data-store-transport-types.js';

export type {
  ParserMemorySnapshot,
  DataStoreTransport,
  DataStoreTransportEnvelope,
};
export { spatialHierarchyToColumns, spatialHierarchyFromColumns };

/**
 * Pull every typed-array buffer out of a `DataStoreTransport` into a flat
 * array suitable for the `postMessage` transfer list. Order is not
 * meaningful — the structured-clone algorithm matches by buffer identity.
 *
 * Exported so the parser worker can append additional buffers (e.g. memory
 * snapshot byte arrays) before posting.
 */
export function collectTransferables(payload: DataStoreTransport): Transferable[] {
  const list: Transferable[] = [];
  const push = (buf: ArrayBufferLike | undefined): void => {
    if (buf && buf instanceof ArrayBuffer) list.push(buf);
  };

  // @raw-entity-enumeration-ok Transport collects the four serialized source-index buffers, not live entities.
  push(payload.entityIndex.byId.expressIds.buffer);
  // @raw-entity-enumeration-ok Transport collects the serialized source-index byte offsets buffer.
  push(payload.entityIndex.byId.byteOffsets.buffer);
  // @raw-entity-enumeration-ok Transport collects the serialized source-index byte lengths buffer.
  push(payload.entityIndex.byId.byteLengths.buffer);
  // @raw-entity-enumeration-ok Transport collects the serialized source-index type indices buffer.
  push(payload.entityIndex.byId.typeIndices.buffer);

  if (payload.deferredEntityIndex) {
    push(payload.deferredEntityIndex.expressIds.buffer);
    push(payload.deferredEntityIndex.byteOffsets.buffer);
    push(payload.deferredEntityIndex.byteLengths.buffer);
    push(payload.deferredEntityIndex.typeIndices.buffer);
  }

  // EntityTableColumns
  for (const arr of [
    payload.entities.expressId,
    payload.entities.typeEnum,
    payload.entities.globalId,
    payload.entities.name,
    payload.entities.description,
    payload.entities.objectType,
    payload.entities.flags,
    payload.entities.containedInStorey,
    payload.entities.definedByType,
    payload.entities.geometryIndex,
  ]) push(arr.buffer);
  if (payload.entities.rawTypeName) push(payload.entities.rawTypeName.buffer);

  // PropertyTableColumns
  for (const arr of [
    payload.properties.entityId,
    payload.properties.psetName,
    payload.properties.psetGlobalId,
    payload.properties.propName,
    payload.properties.propType,
    payload.properties.valueString,
    payload.properties.valueReal,
    payload.properties.valueInt,
    payload.properties.valueBool,
    payload.properties.unitId,
  ]) push(arr.buffer);
  if (payload.properties.dataType) push(payload.properties.dataType.buffer);

  // QuantityTableColumns
  for (const arr of [
    payload.quantities.entityId,
    payload.quantities.qsetName,
    payload.quantities.qsetGlobalId,
    payload.quantities.quantityName,
    payload.quantities.quantityType,
    payload.quantities.value,
    payload.quantities.unitId,
    payload.quantities.formula,
  ]) push(arr.buffer);

  // RelationshipGraphColumns. shadowed* (#3782) are absent unless an edge
  // collapsed more than one IfcRel* instance.
  for (const half of [payload.relationships.forward, payload.relationships.inverse]) {
    for (const arr of [half.edgeTargets, half.edgeTypes, half.edgeRelIds, half.shadowedEdgeIndex, half.shadowedGroupOffsets, half.shadowedRelIds]) if (arr) push(arr.buffer);
  }
  list.push(...packedLookupBuffers(payload));

  // De-duplicate: a typed array sliced from another aliases the same
  // buffer, and listing the same Transferable twice throws.
  const seen = new Set<Transferable>();
  const unique: Transferable[] = [];
  for (const t of list) {
    if (!seen.has(t)) {
      seen.add(t);
      unique.push(t);
    }
  }
  return unique;
}

/** Buffers `toTransport` creates for the message alone, so even a partial publication may transfer them. */
export function packedLookupBuffers(payload: DataStoreTransport): ArrayBuffer[] {
  const { relationships: { forward, inverse }, spatialHierarchy } = payload;
  return [
    forward.rows?.ids, forward.rows?.starts, inverse.rows?.ids, inverse.rows?.starts,
    spatialHierarchy?.packedElementToStorey?.keys, spatialHierarchy?.packedElementToStorey?.values,
    spatialHierarchy?.packedElementToContainer?.keys, spatialHierarchy?.packedElementToContainer?.values,
  ].flatMap((column) => (column ? [column.buffer as ArrayBuffer] : []));
}

function sumBytes(payload: DataStoreTransport): number {
  let total = 0;
  for (const transferable of collectTransferables(payload)) {
    if (transferable instanceof ArrayBuffer) total += transferable.byteLength;
  }
  return total;
}

/**
 * Convert a live `IfcDataStore` into a structured-clone-safe payload plus a
 * list of buffers to move via `postMessage(payload, transfers)`.
 *
 * `source` is dropped from the payload because the parser worker and main
 * thread both view the same upstream `SharedArrayBuffer`. Callers must
 * reattach `source` on the receiving side when calling `fromTransport`.
 */
export function toTransport(
  store: IfcDataStore,
  indexOverride?: DataStoreTransport['entityIndex'],
  omitOnDemandMaps?: boolean,
  packLookups?: boolean,
): DataStoreTransportEnvelope {
  const byTypeEntries: Array<[string, number[]]> = [];
  if (!indexOverride) {
    // @raw-entity-enumeration-ok Worker transport copies the parsed source index before live edits exist.
    const byType = store.entityIndex.byType;
    if (byType instanceof LazyByTypeMap) byType.materializeAll();
    for (const [key, value] of byType) {
      byTypeEntries.push([key, [...value]]);
    }
  }

  // @raw-entity-enumeration-ok Worker transport requires parsed compact source-index columns.
  const compactById = store.entityIndex.byId as unknown;
  if (!(compactById instanceof CompactEntityIndex)) {
    throw new Error('toTransport requires CompactEntityIndex (the lite parser path always provides one)');
  }

  const reported = reportedRecords(store.source);
  const payload: DataStoreTransport = {
    ...(reported.size > 0 ? { reportedRecords: [...reported] } : {}),
    fileSize: store.fileSize,
    schemaVersion: store.schemaVersion,
    sourceKind: store.sourceKind,
    sourceHeader: store.sourceHeader,
    entityCount: store.entityCount,
    parseTime: store.parseTime,
    dropCensus: store.dropCensus,
    ...(store.scanWarnings ? { scanWarnings: store.scanWarnings } : {}),
    ...(store.unreadRecords ? { unreadRecords: store.unreadRecords } : {}),
    lengthUnitScale: store.lengthUnitScale,
    lengthUnitSource: store.lengthUnitSource,
    georeferencing: store.georeferencing,

    entityIndex: indexOverride ?? {
      byId: compactEntityIndexToColumns(compactById),
      byType: byTypeEntries,
    },
    deferredEntityIndex: store.deferredEntityIndex instanceof CompactEntityIndex
      ? compactEntityIndexToColumns(store.deferredEntityIndex)
      : undefined,

    strings: store.strings.getAll(),
    entities: entityTableToColumns(store.entities),
    properties: propertyTableToColumns(store.properties),
    quantities: quantityTableToColumns(store.quantities),
    relationships: relationshipGraphToColumns(store.relationships, packLookups),
    selectionRelationshipIndex: store.selectionRelationshipIndex,
    // The spatial-ready store crosses the worker boundary still marked as such (#9192).
    ...(store.relationshipsPending ? { relationshipsPending: true as const } : {}),

    spatialHierarchy: store.spatialHierarchy
      ? spatialHierarchyToColumns(store.spatialHierarchy, packLookups)
      : undefined,

    onDemandPropertyMap: !omitOnDemandMaps && store.onDemandPropertyMap
      ? [...store.onDemandPropertyMap.entries()].map(([k, v]) => [k, [...v]])
      : [],
    onDemandQuantityMap: !omitOnDemandMaps && store.onDemandQuantityMap
      ? [...store.onDemandQuantityMap.entries()].map(([k, v]) => [k, [...v]])
      : [],
    onDemandClassificationMap: !omitOnDemandMaps && store.onDemandClassificationMap
      ? [...store.onDemandClassificationMap.entries()].map(([k, v]) => [k, [...v]])
      : [],
    onDemandMaterialMap: !omitOnDemandMaps && store.onDemandMaterialMap
      ? [...store.onDemandMaterialMap.entries()]
      : [],
    resolvedMaterials: store.resolvedMaterials
      ? [...store.resolvedMaterials].map(([owner, defs]) => [owner, [...defs]])
      : undefined,
    onDemandDocumentMap: !omitOnDemandMaps && store.onDemandDocumentMap
      ? [...store.onDemandDocumentMap.entries()].map(([k, v]) => [k, [...v]])
      : [],
  };

  return { payload, transfers: collectTransferables(payload) };
}

/**
 * Reconstruct a live `IfcDataStore` (closures rebuilt) from a
 * `DataStoreTransport` payload and the `source` buffer view that lives on
 * the receiving thread.
 */
export function fromTransport(
  payload: DataStoreTransport,
  source: Uint8Array | IfcSourceBytes,
  byTypeOverride?: Map<string, number[]>,
): IfcDataStore {
  const strings: DataStringTable = StringTable.fromArray(payload.strings);
  const entities = entityTableFromColumns(payload.entities, strings);
  const properties = propertyTableFromColumns(payload.properties, strings);
  const quantities = quantityTableFromColumns(payload.quantities, strings);
  const relationships = relationshipGraphFromColumns(payload.relationships);

  // @raw-entity-enumeration-ok Transport reconstruction restores the parsed source index from its wire columns.
  const byIdIndex = compactEntityIndexFromColumns(payload.entityIndex.byId);
  // @raw-entity-enumeration-ok Transport reconstruction restores source type buckets from the wire payload.
  const byType = byTypeOverride ?? new Map<string, number[]>(
    payload.entityIndex.byType.map(([k, v]) => [k, [...v]]),
  );
  const deferredEntityIndex = payload.deferredEntityIndex
    ? compactEntityIndexFromColumns(payload.deferredEntityIndex)
    : undefined;

  const spatialHierarchy = payload.spatialHierarchy
    ? spatialHierarchyFromColumns(payload.spatialHierarchy)
    : undefined;

  const entityIndex = {
    byId: byIdIndex,
    byType,
  };
  const onDemandPropertyMap = new Map(payload.onDemandPropertyMap.map(([k, v]) => [k, [...v]]));
  const onDemandQuantityMap = new Map(payload.onDemandQuantityMap.map(([k, v]) => [k, [...v]]));
  const sourceBytes = asSourceBytes(source);
  if (payload.reportedRecords) {
    const reported = reportedRecords(sourceBytes);
    for (const offset of payload.reportedRecords) reported.add(offset);
  }
  // Lazy accessors are wired by the shared helper so the fresh-parse, transport,
  // and cache-restore paths can never drift (see data-store-accessors.ts).
  const store = attachDataStoreAccessors({
    fileSize: payload.fileSize,
    schemaVersion: payload.schemaVersion,
    sourceKind: payload.sourceKind,
    sourceHeader: payload.sourceHeader,
    entityCount: payload.entityCount,
    parseTime: payload.parseTime,
    dropCensus: payload.dropCensus,
    ...(payload.scanWarnings ? { scanWarnings: payload.scanWarnings } : {}),
    ...(payload.unreadRecords ? { unreadRecords: payload.unreadRecords } : {}),
    lengthUnitScale: payload.lengthUnitScale,
    lengthUnitSource: payload.lengthUnitSource,
    georeferencing: payload.georeferencing,

    source: sourceBytes,
    entityIndex,
    deferredEntityIndex: deferredEntityIndex,

    strings,
    entities,
    properties,
    quantities,
    relationships,
    selectionRelationshipIndex: payload.selectionRelationshipIndex,
    ...(payload.relationshipsPending ? { relationshipsPending: true as const } : {}),
    spatialHierarchy,

    onDemandPropertyMap,
    onDemandQuantityMap,
    onDemandClassificationMap: new Map(payload.onDemandClassificationMap.map(([k, v]) => [k, [...v]])),
    onDemandMaterialMap: new Map(payload.onDemandMaterialMap),
    resolvedMaterials: payload.resolvedMaterials
      ? new Map(payload.resolvedMaterials.map(([owner, defs]) => [owner, new Map(defs)]))
      : undefined,
    onDemandDocumentMap: new Map(payload.onDemandDocumentMap.map(([k, v]) => [k, [...v]])),
  });
  return store;
}

/**
 * Convenience: compute the byte-size of the transferable payload so the
 * receiver can record it in the memory accounting snapshot.
 */
export function transportByteSize(payload: DataStoreTransport): number {
  return sumBytes(payload);
}
