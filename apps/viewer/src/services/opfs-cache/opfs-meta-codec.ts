/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Zero-copy 16-byte-aligned binary codec for `meta.bin` inside OPFS.
 *
 * Persists the parsed `IfcDataStore` metadata (lazy `StringTable`, aligned
 * `EntityTable`, sorted-CSR `RelationshipGraph`, `CompactEntityIndex`,
 * `SpatialHierarchy` with elevations/heights, `SelectionRelationshipIndex`)
 * plus a lightweight `GeometrySummary` (`totalVertices`, `totalTriangles`,
 * `coordinateInfo`, `maxExpressId`) so reopen hydrates the full queryable
 * store in ~2–5 ms without touching or re-scanning the 177 MB source file.
 */

import {
  PropertyTableBuilder,
  QuantityTableBuilder,
  StringTable,
  entityTableFromColumns,
  type IfcStoreBase,
  type IfcTypeEnum,
} from '@ifc-lite/data';
import {
  attachDataStoreAccessors,
  type IfcDataStore,
  type IfcSourceBytes,
  type IfcStoreData,
} from '@ifc-lite/parser';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import {
  META_MAGIC,
  OPFS_SNAPSHOT_FORMAT_VERSION,
  PayloadPacker,
  packFramedSection,
  unpackFramedSection,
  validPayloadRef,
  type PayloadRef,
} from './opfs-format.js';
import {
  createLazyUtf8StringTable,
  packCsrDirection,
  unpackSortedRelationshipGraph,
  type SerializedCsrDirection,
} from './opfs-meta-helpers.js';
import {
  packByIdIndex,
  packEntityIndex,
  unpackByIdIndex,
  unpackEntityIndex,
  type SerializedByIdIndex,
  type SerializedEntityIndex,
} from './opfs-entity-index-codec.js';
import {
  packSpatialHierarchy,
  unpackSpatialHierarchy,
  type SerializedSpatialHierarchy,
} from './opfs-spatial-codec.js';
import {
  packFlatSymbolic,
  unpackFlatSymbolic,
  type SerializedFlatSymbolic,
} from './opfs-symbolic-codec.js';
import { packAnalysisEvidence, unpackAnalysisEvidence, type AnalysisEvidence, type InstancedEvidence, type SerializedAnalysisEvidence } from './opfs-analysis-evidence.js';
import type { MeshData } from '@ifc-lite/geometry';
import type { FlatSymbolic } from '../../lib/overlay-parse/symbolic-flat.js';
import type { GeorefFacts } from '@ifc-lite/sdk/georef-doctor';

export interface OpfsGeometrySummary {
  totalVertices: number;
  totalTriangles: number;
  meshCount: number;
  maxExpressId: number;
  coordinateInfo: CoordinateInfo;
}

interface SerializedSelectionRelIndex {
  typeRows: number;
  typeReferences: number;
  missing: number[];
  unverifiedTypeRows: number[];
  retryTypeRows: number[];
  typeDefinitions: Array<[number, number[]]>;
  exceptionalSubjects: Array<[number, number[]]>;
  exceptionalDefinitionTargets: Array<[number, number[]]>;
  typeExceptionalReferences: Array<[number, number]>;
  typeRefusals: Array<[number, string]>;
}

export interface OpfsMetaExtras {
  analysis?: { meshes: readonly MeshData[]; instanced: InstancedEvidence };
  meshedExpressIds?: Uint32Array;
  georefFacts?: GeorefFacts | null;
  symbolicFlat?: FlatSymbolic;
  symbolicFlatComplete?: true;
  /** `sourceSpatialDigest` of the encoded hierarchy. */
  spatialDigest?: string;
}

interface MetaTable {
  analysis?: SerializedAnalysisEvidence;
  schemaVersion: IfcDataStore['schemaVersion'];
  entityCount: number;
  fileSize: number;
  geometry: OpfsGeometrySummary;
  georeferencing?: IfcDataStore['georeferencing'];
  lengthUnitScale?: number;
  lengthUnitSource?: IfcDataStore['lengthUnitSource'];
  sourceHeader?: IfcDataStore['sourceHeader'];
  dropCensus?: IfcDataStore['dropCensus'];
  deferredEntityIndex?: SerializedByIdIndex;
  georefFacts?: GeorefFacts | null;
  hasGeorefFacts?: true;
  meshedExpressIds?: PayloadRef;
  symbolicFlat?: SerializedFlatSymbolic;
  symbolicFlatComplete?: true;
  spatialDigest?: string;
  stringsOffsets: PayloadRef;
  stringsData: PayloadRef;
  entities: {
    count: number;
    expressId: PayloadRef;
    typeEnum: PayloadRef;
    globalId: PayloadRef;
    name: PayloadRef;
    description: PayloadRef;
    objectType: PayloadRef;
    flags: PayloadRef;
    containedInStorey: PayloadRef;
    definedByType: PayloadRef;
    geometryIndex: PayloadRef;
    rawTypeName?: PayloadRef;
    typeRanges: Array<[IfcTypeEnum, number, number]>;
  };
  relationships: {
    forward: SerializedCsrDirection;
    inverse: SerializedCsrDirection;
  };
  entityIndex?: SerializedEntityIndex;
  spatialHierarchy?: SerializedSpatialHierarchy;
  selectionRelationshipIndex?: SerializedSelectionRelIndex;
  payloadBytes: number;
}

const utf8Encoder = new TextEncoder();

function packStrings(packer: PayloadPacker, strings: StringTable): { stringsOffsets: PayloadRef; stringsData: PayloadRef } {
  const all = strings.getAll();
  const count = all.length;
  const encoded: Uint8Array[] = new Array(count);
  const offsets = new Uint32Array(count + 1);
  let total = 0;
  for (let i = 0; i < count; i++) {
    const b = utf8Encoder.encode(all[i]);
    encoded[i] = b;
    offsets[i] = total;
    total += b.byteLength;
  }
  offsets[count] = total;
  const data = new Uint8Array(total);
  for (let i = 0; i < count; i++) data.set(encoded[i], offsets[i]);
  return { stringsOffsets: packer.place(offsets), stringsData: packer.place(data) };
}

function packSelectionRelIndex(val: IfcStoreBase['selectionRelationshipIndex']): SerializedSelectionRelIndex | undefined {
  if (!val) return undefined;
  return {
    typeRows: val.typeRows,
    typeReferences: val.typeReferences,
    missing: val.missing,
    unverifiedTypeRows: val.unverifiedTypeRows,
    retryTypeRows: val.retryTypeRows,
    typeDefinitions: Array.from(val.typeDefinitions.entries()),
    exceptionalSubjects: Array.from(val.exceptionalSubjects.entries()),
    exceptionalDefinitionTargets: Array.from(val.exceptionalDefinitionTargets.entries()),
    typeExceptionalReferences: Array.from(val.typeExceptionalReferences.entries()),
    typeRefusals: Array.from(val.typeRefusals.entries()),
  };
}

function unpackSelectionRelIndex(raw: SerializedSelectionRelIndex | undefined): IfcStoreBase['selectionRelationshipIndex'] {
  if (!raw) return undefined;
  return {
    typeRows: raw.typeRows,
    typeReferences: raw.typeReferences,
    missing: raw.missing,
    unverifiedTypeRows: raw.unverifiedTypeRows,
    retryTypeRows: raw.retryTypeRows,
    typeDefinitions: new Map(raw.typeDefinitions),
    exceptionalSubjects: new Map(raw.exceptionalSubjects),
    exceptionalDefinitionTargets: new Map(raw.exceptionalDefinitionTargets),
    typeExceptionalReferences: new Map(raw.typeExceptionalReferences),
    typeRefusals: new Map(raw.typeRefusals),
  };
}

/** Encode a live `IfcDataStore`, geometry summary, and optional extras into a zero-copy `meta.bin` buffer. */
export function encodeOpfsMeta(store: IfcDataStore, geometry: OpfsGeometrySummary, extras?: OpfsMetaExtras): ArrayBuffer {
  const packer = new PayloadPacker();
  const { stringsOffsets, stringsData } = packStrings(packer, store.strings);
  const e = store.entities;
  const typeRanges: Array<[IfcTypeEnum, number, number]> = [];
  for (const [t, r] of e.typeRanges) typeRanges.push([t, r.start, r.end]);
  const entities = {
    count: e.count,
    expressId: packer.place(e.expressId),
    typeEnum: packer.place(e.typeEnum),
    globalId: packer.place(e.globalId),
    name: packer.place(e.name),
    description: packer.place(e.description),
    objectType: packer.place(e.objectType),
    flags: packer.place(e.flags),
    containedInStorey: packer.place(e.containedInStorey),
    definedByType: packer.place(e.definedByType),
    geometryIndex: packer.place(e.geometryIndex),
    ...(e.rawTypeName ? { rawTypeName: packer.place(e.rawTypeName) } : {}),
    typeRanges,
  };
  const relationships = {
    forward: packCsrDirection(packer, store.relationships.forward),
    inverse: packCsrDirection(packer, store.relationships.inverse),
  };
  const entityIndex = packEntityIndex(packer, store.entityIndex);
  const deferredEntityIndex = packByIdIndex(packer, store.deferredEntityIndex);
  const spatialHierarchy = store.spatialHierarchy ? packSpatialHierarchy(packer, store.spatialHierarchy) : undefined;
  const selectionRelationshipIndex = packSelectionRelIndex(store.selectionRelationshipIndex);
  const meshedExpressIds = extras?.meshedExpressIds ? packer.place(extras.meshedExpressIds) : undefined;
  const symbolicFlat = extras?.symbolicFlat ? packFlatSymbolic(extras.symbolicFlat, packer) : undefined;
  return packFramedSection(META_MAGIC, OPFS_SNAPSHOT_FORMAT_VERSION, {
    schemaVersion: store.schemaVersion,
    entityCount: store.entityCount,
    fileSize: store.fileSize,
    geometry,
    ...(store.georeferencing !== undefined ? { georeferencing: store.georeferencing } : {}),
    ...(store.lengthUnitScale !== undefined ? { lengthUnitScale: store.lengthUnitScale } : {}),
    ...(store.lengthUnitSource !== undefined ? { lengthUnitSource: store.lengthUnitSource } : {}),
    ...(store.sourceHeader !== undefined ? { sourceHeader: store.sourceHeader } : {}),
    ...(store.dropCensus !== undefined ? { dropCensus: store.dropCensus } : {}),
    ...(deferredEntityIndex ? { deferredEntityIndex } : {}),
    ...(extras && 'georefFacts' in extras ? { hasGeorefFacts: true as const, georefFacts: extras.georefFacts ?? null } : {}),
    ...(meshedExpressIds ? { meshedExpressIds } : {}),
    ...(extras?.analysis ? { analysis: packAnalysisEvidence(extras.analysis.meshes, extras.analysis.instanced, packer, geometry.coordinateInfo) } : {}),
    ...(symbolicFlat ? { symbolicFlat, ...(extras?.symbolicFlatComplete ? { symbolicFlatComplete: true } : {}) } : {}),
    ...(extras?.spatialDigest ? { spatialDigest: extras.spatialDigest } : {}),
    stringsOffsets,
    stringsData,
    entities,
    relationships,
    ...(entityIndex ? { entityIndex } : {}),
    ...(spatialHierarchy ? { spatialHierarchy } : {}),
    ...(selectionRelationshipIndex ? { selectionRelationshipIndex } : {}),
  }, packer);
}

export interface DecodedOpfsMeta {
  analysis?: AnalysisEvidence;
  dataStore: IfcDataStore;
  geometry: OpfsGeometrySummary;
  meshedExpressIds?: Uint32Array;
  hasGeorefFacts: boolean;
  georefFacts?: GeorefFacts | null;
  symbolicFlat?: FlatSymbolic;
  symbolicFlatComplete?: true;
  spatialDigest?: string;
}

/**
 * Decode `meta.bin` with zero-copy typed array views into `buffer`, wiring lazy
 * strings, lazy entity indexes, sorted-CSR relationships, and direct single-
 * entity on-demand property/quantity accessors.
 */
export function decodeOpfsMeta(
  buffer: ArrayBuffer,
  source: IfcSourceBytes,
  attachLazyOnDemand: (store: IfcStoreData) => void,
  verifyPayload = true,
): DecodedOpfsMeta | null {
  const unpacked = unpackFramedSection<MetaTable>(buffer, META_MAGIC, OPFS_SNAPSHOT_FORMAT_VERSION, verifyPayload);
  if (!unpacked) return null;
  const { table, payloadStart, payloadBytes } = unpacked;
  if (!validPayloadRef(table.stringsOffsets, payloadBytes, 4) || !validPayloadRef(table.stringsData, payloadBytes, 1)) return null;
  const u32 = (r: PayloadRef) => new Uint32Array(buffer, payloadStart + r[0], r[1] / 4);
  const i32 = (r: PayloadRef) => new Int32Array(buffer, payloadStart + r[0], r[1] / 4);
  const u16 = (r: PayloadRef) => new Uint16Array(buffer, payloadStart + r[0], r[1] / 2);
  const u8 = (r: PayloadRef) => new Uint8Array(buffer, payloadStart + r[0], r[1]);

  const strOffsets = u32(table.stringsOffsets);
  const strData = u8(table.stringsData);
  if (strOffsets.length === 0 || strOffsets[0] !== 0 || (strOffsets.length > 1 && strOffsets[1] !== 0) || strOffsets[strOffsets.length - 1] !== strData.byteLength) return null;
  const strings = createLazyUtf8StringTable(strOffsets, strData);

  const em = table.entities;
  if (
    !em || !Number.isInteger(em.count) || em.count < 0
    || !validPayloadRef(em.expressId, payloadBytes, 4) || em.expressId[1] !== em.count * 4
    || !validPayloadRef(em.typeEnum, payloadBytes, 2) || em.typeEnum[1] !== em.count * 2
    || !validPayloadRef(em.globalId, payloadBytes, 4) || em.globalId[1] !== em.count * 4
    || !validPayloadRef(em.name, payloadBytes, 4) || em.name[1] !== em.count * 4
    || !validPayloadRef(em.description, payloadBytes, 4) || em.description[1] !== em.count * 4
    || !validPayloadRef(em.objectType, payloadBytes, 4) || em.objectType[1] !== em.count * 4
    || !validPayloadRef(em.flags, payloadBytes, 1) || em.flags[1] !== em.count
    || !validPayloadRef(em.containedInStorey, payloadBytes, 4) || em.containedInStorey[1] !== em.count * 4
    || !validPayloadRef(em.definedByType, payloadBytes, 4) || em.definedByType[1] !== em.count * 4
    || !validPayloadRef(em.geometryIndex, payloadBytes, 4) || em.geometryIndex[1] !== em.count * 4
    || (em.rawTypeName && (!validPayloadRef(em.rawTypeName, payloadBytes, 4) || em.rawTypeName[1] !== em.count * 4))
  ) return null;

  const typeRanges = new Map<IfcTypeEnum, { start: number; end: number }>();
  for (const [t, start, end] of em.typeRanges ?? []) typeRanges.set(t, { start, end });
  const entities = entityTableFromColumns({
    count: em.count,
    expressId: u32(em.expressId),
    typeEnum: u16(em.typeEnum),
    globalId: u32(em.globalId),
    name: u32(em.name),
    description: u32(em.description),
    objectType: u32(em.objectType),
    flags: u8(em.flags),
    containedInStorey: i32(em.containedInStorey),
    definedByType: i32(em.definedByType),
    geometryIndex: i32(em.geometryIndex),
    ...(em.rawTypeName ? { rawTypeName: u32(em.rawTypeName) } : {}),
    typeRanges,
  }, strings);

  const relationships = unpackSortedRelationshipGraph(buffer, payloadStart, payloadBytes, table.relationships.forward, table.relationships.inverse);
  if (!relationships) return null;

  let entityIndex: IfcDataStore['entityIndex'] = { byId: new Map(), byType: new Map() };
  if (table.entityIndex) {
    const unpackedIndex = unpackEntityIndex(buffer, payloadStart, payloadBytes, table.entityIndex);
    if (!unpackedIndex) return null;
    entityIndex = unpackedIndex;
  }
  const deferredEntityIndex = table.deferredEntityIndex
    ? unpackByIdIndex(buffer, payloadStart, payloadBytes, table.deferredEntityIndex)
    : undefined;
  if (table.deferredEntityIndex && !deferredEntityIndex) return null;

  const spatialHierarchy = table.spatialHierarchy
    ? unpackSpatialHierarchy(buffer, payloadStart, payloadBytes, table.spatialHierarchy)
    : undefined;
  if (table.spatialHierarchy && !spatialHierarchy) return null;

  const meshedExpressIds = table.meshedExpressIds
    ? (validPayloadRef(table.meshedExpressIds, payloadBytes, 4) ? u32(table.meshedExpressIds) : null)
    : undefined;
  if (meshedExpressIds === null) return null;
  const symbolicFlat = table.symbolicFlat
    ? unpackFlatSymbolic(buffer, payloadStart, payloadBytes, table.symbolicFlat)
    : undefined;
  if (table.symbolicFlat && !symbolicFlat) return null;
  const analysis = table.analysis === undefined ? undefined : unpackAnalysisEvidence(buffer, payloadStart, payloadBytes, table.analysis);
  if (analysis === null) return null;

  const storeData: IfcStoreData = {
    schemaVersion: table.schemaVersion,
    entityCount: table.entityCount,
    fileSize: table.fileSize,
    parseTime: 0,
    source,
    strings,
    entities,
    properties: new PropertyTableBuilder(strings).build(),
    quantities: new QuantityTableBuilder(strings).build(),
    relationships,
    entityIndex,
    ...(deferredEntityIndex ? { deferredEntityIndex } : {}),
    spatialHierarchy: spatialHierarchy ?? undefined,
    ...(table.georeferencing !== undefined ? { georeferencing: table.georeferencing } : {}),
    ...(table.lengthUnitScale !== undefined ? { lengthUnitScale: table.lengthUnitScale } : {}),
    ...(table.lengthUnitSource !== undefined ? { lengthUnitSource: table.lengthUnitSource } : {}),
    ...(table.sourceHeader !== undefined ? { sourceHeader: table.sourceHeader } : {}),
    ...(table.dropCensus !== undefined ? { dropCensus: table.dropCensus } : {}),
    selectionRelationshipIndex: unpackSelectionRelIndex(table.selectionRelationshipIndex),
  };
  attachLazyOnDemand(storeData);
  return {
    dataStore: attachDataStoreAccessors(storeData, { directLazyLookup: true }),
    geometry: table.geometry,
    ...(analysis ? { analysis } : {}),
    ...(meshedExpressIds ? { meshedExpressIds } : {}),
    hasGeorefFacts: table.hasGeorefFacts === true,
    ...(table.hasGeorefFacts ? { georefFacts: table.georefFacts ?? null } : {}),
    ...(symbolicFlat ? { symbolicFlat, ...(table.symbolicFlatComplete === true ? { symbolicFlatComplete: true } : {}) } : {}),
    ...(typeof table.spatialDigest === 'string' ? { spatialDigest: table.spatialDigest } : {}),
  };
}
