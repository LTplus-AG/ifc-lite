/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * O(1)-RAM `IfcDataStore`-compatible facade for unbounded local IFC files.
 *
 * Answers `getEntityAsync`, `findByGlobalIdAsync`, `getPropertiesAsync`, and
 * `getQuantitiesAsync` in O(1) time at arbitrary 64-bit offsets (>4.5 GiB /
 * >50 GiB) via `EntityBlockIndex` + OPFS S1 `.sst` indices + bounded `File.slice`
 * reads. Composes occurrence and type-inherited `HasPropertySets` with the
 * canonical `mergeInheritedPropertySets` / `mergeInheritedQuantitySets` helpers,
 * exposes a lightweight `spatialHierarchy` facade, and maintains a generation-aware
 * 64-entity / 4 MiB LRU cache so `PropertiesPanel` hydrates picked entities cleanly.
 */

import {
  EntityTableBuilder, PropertyTableBuilder, QuantityTableBuilder,
  RelationshipGraphBuilder, StringTable,
  type IfcEntity, type PropertySet, type QuantitySet, type SpatialHierarchy,
} from '@ifc-lite/data';
import { declareLengthUnitScale, EMPTY_SOURCE_BYTES, type IfcDataStore } from '@ifc-lite/parser';
import type { EntityBlockIndex } from './entity-block-index.js';
import { isStorageLost } from './opfs-storage-error.js';
import { fnv1a64Ascii } from './sorted-guid-table.js';
import { maskFileReader } from './shadowed-record-file.js';
import {
  fetchAllStepRecords, fetchStepRecords, readAcrossReplay, readSingleRecord, UnreadRecordError, type LocatedRecordBatchResult, type LocatedStepRecord, type UnboundedFileReader,
} from './step-record-fetch.js';
import type { ProductBoundsSource } from './unbounded-product-bounds.js';
import { spatialMetadata } from './unbounded-spatial-tree.js';
import type { HydrationChangeEvent } from './use-unbounded-hydration.js';
import {
  decodeEntitySummary, estimateHydratedEntryBytes, extractDirectTypePropertySetIds, hydrateEntitySets,
  MAX_HYDRATION_BATCH_BYTES, type HydratedEntry, type UnboundedEntitySummary,
} from './unbounded-hydration-extract.js';

export type { UnboundedFileReader } from './step-record-fetch.js';
export type { HydratedEntry, UnboundedEntitySummary } from './unbounded-hydration-extract.js';

export interface UnboundedOpfsLookup {
  lookupGuid(hashHi: number, hashLo: number): Promise<number[]>;
  lookupEntityRels(expressId: number): Promise<{ psetIds: number[]; typeIds: number[] }>;
}

const MAX_HYDRATED_ENTITIES = 64;
const MAX_HYDRATED_BYTES = 4 * 1024 * 1024;
const SPATIAL_TREE_TYPES: ReadonlySet<string> = new Set([
  'IFCPROJECT', 'IFCSITE', 'IFCBUILDING', 'IFCBUILDINGSTOREY', 'IFCFACILITY', 'IFCFACILITYPART',
]);

function projectSummaryToIfcEntity(entity: UnboundedEntitySummary): IfcEntity {
  const attributes: IfcEntity['attributes'] = [
    entity.globalId || null, null, entity.name || null, entity.description || null, entity.objectType || null,
  ];
  // Preserve schema-verified Tag at STEP attribute index 7 for IfcElement / IfcTypeProduct (#13194).
  if (entity.tag !== null) attributes.push(null, null, entity.tag);
  return { expressId: entity.expressId, type: entity.type, attributes };
}

export class UnboundedDataStore implements IfcDataStore {
  readonly isUnboundedStore = true as const;
  fileSize: number;
  schemaVersion: IfcDataStore['schemaVersion'];
  entityCount = 0;
  parseTime = 0;
  lengthUnitScale = 1.0;
  /** Finds where elements are (#14750). Null while no tile layer is bound. */
  productBounds: ProductBoundsSource | null = null;
  /** Told when a lookup finds the stored index gone, so that the session can end with its message (#14797). */
  onStorageLost: ((error: Error) => void) | null = null;

  private file: UnboundedFileReader;
  blocks: EntityBlockIndex;
  private readonly opfs: UnboundedOpfsLookup;
  private indexReadyResolve: (() => void) | null = null;
  private readonly indexReadyPromise: Promise<void>;
  private indexReady = false;
  private ended = false;
  private hydration = new AbortController();
  private readonly hydrated = new Map<number, HydratedEntry>();
  /** Active single-slot fallback for an entry whose retained bytes exceed `MAX_HYDRATED_BYTES`. */
  private activeOversized: { uid: number; entry: HydratedEntry } | null = null;
  private readonly unread = new Set<number>();
  private activeEntityId: number | null = null;
  private readonly inFlight = new Map<number, Promise<HydratedEntry | null>>();
  private spatialMeta = spatialMetadata(undefined);
  private hydratedBytes = 0;
  private readonly hydrationListeners = new Set<(event?: HydrationChangeEvent) => void>();

  readonly source = EMPTY_SOURCE_BYTES;
  readonly entityIndex: IfcDataStore['entityIndex'] = { byId: new Map(), byType: new Map() };
  spatialHierarchy: (SpatialHierarchy & { truncated?: boolean }) | undefined = undefined;
  readonly strings = new StringTable();
  readonly relationships = new RelationshipGraphBuilder().build();
  readonly entities: IfcDataStore['entities'];
  readonly properties: IfcDataStore['properties'];
  readonly quantities: IfcDataStore['quantities'];

  constructor(
    private readonly sourceFile: UnboundedFileReader,
    initialBlocks: EntityBlockIndex,
    opfs: UnboundedOpfsLookup,
    schemaVersion = 'IFC4',
    lengthUnitScale = 1.0,
    shadowedRecords?: Blob,
  ) {
    this.file = maskFileReader(sourceFile, shadowedRecords);
    this.fileSize = sourceFile.size;
    this.blocks = initialBlocks;
    this.opfs = opfs;
    this.schemaVersion = schemaVersion.startsWith('IFC2X3') ? 'IFC2X3' : (schemaVersion.startsWith('IFC4X3') ? 'IFC4X3' : 'IFC4');
    this.lengthUnitScale = Number.isFinite(lengthUnitScale) && lengthUnitScale > 0 ? lengthUnitScale : 1.0;
    declareLengthUnitScale(this.entityIndex, this.lengthUnitScale, 'declared');
    this.indexReadyPromise = new Promise<void>((res) => { this.indexReadyResolve = res; });

    const baseEntities = new EntityTableBuilder(0, this.strings).build();
    this.entities = {
      ...baseEntities,
      getName: (id: number): string => {
        const uid = id >>> 0;
        return this.getCached(uid)?.entity.name ?? this.spatialMeta.get(uid)?.name ?? '';
      },
      getGlobalId: (id: number): string => this.getCached(id >>> 0)?.entity.globalId ?? '',
      getDescription: (id: number): string => this.getCached(id >>> 0)?.entity.description ?? '',
      getObjectType: (id: number): string => this.getCached(id >>> 0)?.entity.objectType ?? '',
      getTypeName: (id: number): string => {
        const uid = id >>> 0;
        return this.getCached(uid)?.entity.type ?? this.spatialMeta.get(uid)?.type ?? 'Unknown';
      },
    };
    const baseProps = new PropertyTableBuilder(this.strings).build();
    this.properties = {
      ...baseProps,
      getForEntity: (id: number): PropertySet[] => this.getCached(id >>> 0)?.propertySets ?? [],
    };
    const baseQtys = new QuantityTableBuilder(this.strings).build();
    this.quantities = {
      ...baseQtys,
      getForEntity: (id: number): QuantitySet[] => this.getCached(id >>> 0)?.quantitySets ?? [],
    };
  }

  private getCached(uid: number): HydratedEntry | undefined {
    return this.hydrated.get(uid) ?? (this.activeOversized?.uid === uid ? this.activeOversized.entry : undefined);
  }

  setSpatialHierarchy(hierarchy: (SpatialHierarchy & { truncated?: boolean }) | undefined): void {
    this.spatialHierarchy = hierarchy;
    this.spatialMeta = spatialMetadata(hierarchy?.project);
  }

  updateIndex(blocks: EntityBlockIndex, totalEntities: number, parseTimeMs: number,
    shadowedRecords?: File, lengthUnitScale = this.lengthUnitScale): void {
    this.file = maskFileReader(this.sourceFile, shadowedRecords);
    if (lengthUnitScale !== this.lengthUnitScale) {
      this.lengthUnitScale = lengthUnitScale;
      declareLengthUnitScale(this.entityIndex, lengthUnitScale, 'declared');
    }
    this.blocks = blocks;
    this.entityCount = totalEntities;
    this.parseTime = parseTimeMs;
    this.indexReady = true;
    this.indexReadyResolve?.();
    this.indexReadyResolve = null;
    this.clearHydrationCache();
  }

  clearHydrationCache(): void {
    this.hydration.abort();
    this.hydration = new AbortController();
    this.inFlight.clear();
    this.hydrated.clear();
    this.unread.clear();
    this.activeOversized = null;
    this.hydratedBytes = 0;
    this.notifyHydrationListeners({ kind: 'invalidated' });
  }

  /** Settle pending GUID queries when the owner abandons an unfinished scan. */
  endSession(): void {
    this.ended = true;
    this.onStorageLost = null;
    this.indexReady = false;
    this.indexReadyResolve?.();
    this.indexReadyResolve = null;
    this.clearHydrationCache();
  }

  isIndexReady(): boolean { return this.indexReady; }
  /** Nothing more can be read: unlike an index that is not ready yet, this is final (#14898). */
  isSessionEnded(): boolean { return this.ended; }
  whenIndexReady(): Promise<void> { return this.indexReadyPromise; }
  /** Its record could not be looked for in the whole file. */
  isEntityUnread(expressId: number): boolean { return this.unread.has(expressId >>> 0); }
  isEntityHydrated(expressId: number): boolean { return this.hydrated.has(expressId >>> 0); }
  isEntitySetsTruncated(expressId: number): boolean { return Boolean(this.getCached(expressId >>> 0)?.setsTruncated); }
  hasOmittedPredefinedSets(expressId: number): boolean { return Boolean(this.getCached(expressId >>> 0)?.predefinedSetsOmitted); }

  /** Track active panel selection so an oversized entry stays readable until selection moves away. */
  setActiveEntity(expressId: number | null): void {
    const next = expressId ? (expressId >>> 0) : null;
    this.activeEntityId = next;
    if (this.activeOversized && this.activeOversized.uid !== next) {
      const dropped = this.activeOversized.uid;
      this.activeOversized = null;
      this.notifyHydrationListeners({ kind: 'hydrated', expressId: dropped });
    }
  }

  getEntity(expressId: number): IfcEntity | null {
    const uid = expressId >>> 0;
    if (uid === 0) return null;
    const h = this.getCached(uid);
    if (h) return projectSummaryToIfcEntity(h.entity);
    const meta = this.spatialMeta.get(uid);
    return meta ? { expressId: uid, type: meta.type, attributes: [null, null, meta.name || null, null, null] } : null;
  }

  /**
   * Synchronous type enumeration is complete only for spatial container types
   * backed by `spatialHierarchy`. Non-spatial types (or truncated/unloaded
   * hierarchies) throw rather than returning a silently truncated LRU subset.
   */
  getEntitiesByType(typeName: string): IfcEntity[] {
    const upper = typeName.toUpperCase();
    if (!SPATIAL_TREE_TYPES.has(upper)) {
      throw new Error(`UnboundedDataStore.getEntitiesByType('${typeName}') is unsupported for non-spatial types in O(1)-RAM streaming mode`);
    }
    if (!this.spatialHierarchy) throw new Error(`UnboundedDataStore.getEntitiesByType('${typeName}') requires spatialHierarchy to be loaded`);
    if (this.spatialHierarchy.truncated) throw new Error(`UnboundedDataStore.getEntitiesByType('${typeName}') cannot enumerate a truncated spatial hierarchy`);
    const out: IfcEntity[] = [];
    for (const [id, meta] of this.spatialMeta) {
      // Exclude synthetic fallback navigation root (expressId 0) from file-entity enumeration.
      if (id === 0 || meta.type.toUpperCase() !== upper) continue;
      const entity = this.getEntity(id);
      if (entity) out.push(entity);
    }
    return out;
  }

  getProperties(expressId: number): PropertySet[] { return this.properties.getForEntity(expressId); }
  getQuantities(expressId: number): QuantitySet[] { return this.quantities.getForEntity(expressId); }

  onHydrationChange(listener: (event?: HydrationChangeEvent) => void): () => void {
    this.hydrationListeners.add(listener);
    return () => { this.hydrationListeners.delete(listener); };
  }

  private notifyHydrationListeners(event: HydrationChangeEvent): void {
    for (const fn of this.hydrationListeners) fn(event);
  }

  /** Fetch one raw STEP record by 32-bit `expressId` at any 64-bit byte offset. Rejects when a part of the file it can stand in is not read. */
  async fetchStepRecord(expressId: number): Promise<LocatedStepRecord | null> {
    return readAcrossReplay(this, () => readSingleRecord(this.file, this.blocks, expressId >>> 0));
  }

  /** Coalesced batch fetch capped by cumulative decoded UTF-16 byte budget. */
  async fetchStepRecordsBatchBudgeted(ids: readonly number[], maxBytes = MAX_HYDRATION_BATCH_BYTES): Promise<LocatedRecordBatchResult> {
    return readAcrossReplay(this, () => fetchStepRecords(this.file, this.blocks, ids, maxBytes));
  }

  /** Every record of `ids`, however many. Rejects when one could not be looked for in the whole file. */
  fetchStepRecordsBatch(ids: readonly number[]): Promise<Map<number, LocatedStepRecord>> {
    return readAcrossReplay(this, () => {
      const { file, blocks } = this;
      return fetchAllStepRecords(ids, rest => fetchStepRecords(file, blocks, rest, MAX_HYDRATION_BATCH_BYTES));
    });
  }

  async getEntityAsync(expressId: number): Promise<UnboundedEntitySummary | null> {
    const uid = expressId >>> 0;
    const cached = this.getCached(uid);
    if (cached) return cached.entity;
    return readAcrossReplay(this, async () => {
      const rec = await readSingleRecord(this.file, this.blocks, uid);
      return rec ? decodeEntitySummary(rec, this.schemaVersion) : null;
    });
  }

  /** The caller gets the error as well: it has no answer. */
  private async lookup<T>(request: Promise<T>): Promise<T> {
    try {
      return await request;
    } catch (error) {
      if (error instanceof Error && isStorageLost(error)) this.onStorageLost?.(error);
      throw error;
    }
  }

  async findByGlobalIdAsync(guid: string): Promise<number | null> {
    if (!guid || guid.length !== 22) return null;
    await this.whenIndexReady();
    if (!this.indexReady) return null;
    const { hi, lo } = fnv1a64Ascii(guid);
    const candidates = await this.lookup(this.opfs.lookupGuid(hi, lo));
    let unread: unknown;
    for (const id of candidates) {
      const ent = await this.getEntityAsync(id).catch((error: unknown) => { unread = error; return null; });
      if (ent && ent.globalId === guid) return ent.expressId;
    }
    if (unread) throw unread;
    return null;
  }

  async getPropertiesAsync(expressId: number): Promise<PropertySet[]> {
    const h = await this.hydrateEntityAsync(expressId);
    return h?.propertySets ?? [];
  }

  async getQuantitiesAsync(expressId: number): Promise<QuantitySet[]> {
    const h = await this.hydrateEntityAsync(expressId);
    return h?.quantitySets ?? [];
  }

  /** Hydrate one entity + occurrence/type-inherited property & quantity sets into the bounded LRU. */
  hydrateEntityAsync(expressId: number): Promise<HydratedEntry | null> {
    return readAcrossReplay(this, () => this.hydrateCurrent(expressId >>> 0));
  }

  private async hydrateCurrent(uid: number): Promise<HydratedEntry | null> {
    const existing = this.hydrated.get(uid);
    if (existing) {
      this.hydrated.delete(uid);
      this.hydrated.set(uid, existing);
      return existing;
    }
    if (this.activeOversized?.uid === uid) return this.activeOversized.entry;
    const pending = this.inFlight.get(uid);
    if (pending) return pending;
    const { signal } = this.hydration;
    const work = this.runHydration(uid, signal).catch((error: unknown) => {
      if (signal.aborted && error === signal.reason) return null;
      if (!signal.aborted && error instanceof UnreadRecordError) this.unread.add(uid);
      throw error;
    }).finally(() => {
      if (!signal.aborted) this.inFlight.delete(uid);
    });
    this.inFlight.set(uid, work);
    return work;
  }

  private async runHydration(uid: number, signal: AbortSignal): Promise<HydratedEntry | null> {
    const { file, blocks } = this;
    const rec = await readSingleRecord(file, blocks, uid, signal);
    if (!rec || signal.aborted) return null;
    const entity = decodeEntitySummary(rec, this.schemaVersion);

    const { psetIds, typeIds } = this.indexReady
      ? await this.lookup(this.opfs.lookupEntityRels(uid))
      : { psetIds: [], typeIds: [] };
    if (signal.aborted) return null;
    // Directly selected IfcTypeObject entities own HasPropertySets on attribute[5] rather than IfcRelDefinesByProperties (#13194).
    const directTypePsetIds = extractDirectTypePropertySetIds(rec, this.schemaVersion);
    const ownPsetIds = directTypePsetIds.length > 0 ? Array.from(new Set([...psetIds, ...directTypePsetIds])) : psetIds;

    const { propertySets, quantitySets, setsTruncated, predefinedSetsOmitted } = await hydrateEntitySets(
      ownPsetIds,
      typeIds,
      // Only the outer hydration retries after replay (#14979).
      (ids, maxBytes) => fetchStepRecords(file, blocks, ids, maxBytes, signal),
    );
    if (signal.aborted) return null;
    const approxBytes = estimateHydratedEntryBytes(entity, propertySets, quantitySets);
    const entry: HydratedEntry = {
      entity, propertySets, quantitySets, approxBytes,
      ...(setsTruncated ? { setsTruncated } : {}),
      ...(predefinedSetsOmitted ? { predefinedSetsOmitted } : {}),
    };

    if (approxBytes > MAX_HYDRATED_BYTES) {
      // Preserve an already-pinned selected oversized entity if a different background entity finishes oversized.
      if (!this.activeOversized || this.activeEntityId === null || this.activeOversized.uid !== this.activeEntityId || uid === this.activeEntityId) {
        const prevUid = this.activeOversized?.uid;
        this.activeOversized = { uid, entry };
        if (prevUid !== undefined && prevUid !== uid) this.notifyHydrationListeners({ kind: 'hydrated', expressId: prevUid });
      }
      this.notifyHydrationListeners({ kind: 'hydrated', expressId: uid });
      return entry;
    }

    while (this.hydrated.size >= MAX_HYDRATED_ENTITIES || this.hydratedBytes + approxBytes > MAX_HYDRATED_BYTES) {
      const oldestKey = this.hydrated.keys().next().value;
      if (oldestKey === undefined) break;
      const old = this.hydrated.get(oldestKey);
      this.hydrated.delete(oldestKey);
      if (old) this.hydratedBytes = Math.max(0, this.hydratedBytes - old.approxBytes);
    }
    this.hydrated.set(uid, entry);
    this.hydratedBytes += approxBytes;
    this.notifyHydrationListeners({ kind: 'hydrated', expressId: uid });
    return entry;
  }
}

export function isUnboundedDataStore(value: unknown): value is UnboundedDataStore {
  return value instanceof UnboundedDataStore;
}
