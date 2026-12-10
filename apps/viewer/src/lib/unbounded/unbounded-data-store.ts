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
  EntityTableBuilder,
  IfcTypeEnumToString,
  PropertyTableBuilder,
  QuantityTableBuilder,
  RelationshipGraphBuilder,
  StringTable,
  type IfcEntity,
  type PropertySet,
  type QuantitySet,
  type SpatialHierarchy,
  type SpatialNode,
} from '@ifc-lite/data';
import {
  EMPTY_SOURCE_BYTES,
  mergeInheritedPropertySets,
  mergeInheritedQuantitySets,
  type IfcDataStore,
} from '@ifc-lite/parser';
import type { EntityBlockIndex } from './entity-block-index.js';
import { fnv1a64Ascii } from './sorted-guid-table.js';
import {
  findStepRecordInBlock,
  findStepRecordsInBlock,
  parseRefList,
  splitStepArgs,
  type DecodedStepRecord,
} from './step-record-decode.js';
import type { HydrationChangeEvent } from './use-unbounded-hydration.js';
import {
  decodeEntitySummary,
  extractSetsFromRecords,
  type HydratedEntry,
  type UnboundedEntitySummary,
} from './unbounded-hydration-extract.js';

export type { HydratedEntry, UnboundedEntitySummary } from './unbounded-hydration-extract.js';

export interface UnboundedOpfsLookup {
  lookupGuid(hashHi: number, hashLo: number): Promise<number[]>;
  lookupEntityRels(expressId: number): Promise<{ psetIds: number[]; typeIds: number[] }>;
}

export interface UnboundedFileReader {
  readonly size: number;
  slice(start?: number, end?: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

const MAX_HYDRATED_ENTITIES = 64;
const MAX_HYDRATED_BYTES = 4 * 1024 * 1024;
const MAX_BLOCK_READ_BYTES = 2 * 1024 * 1024;
const MAX_DEFS_PER_ENTITY = 128;
const MAX_CHILDREN_PER_ENTITY = 2048;

export class UnboundedDataStore implements IfcDataStore {
  readonly isUnboundedStore = true as const;
  fileSize: number;
  schemaVersion: IfcDataStore['schemaVersion'];
  entityCount = 0;
  parseTime = 0;
  lengthUnitScale = 1.0;

  private readonly file: UnboundedFileReader;
  private blocks: EntityBlockIndex;
  private readonly opfs: UnboundedOpfsLookup;
  private indexReadyResolve: (() => void) | null = null;
  private readonly indexReadyPromise: Promise<void>;
  private indexReady = false;
  private hydrationGeneration = 0;
  private readonly hydrated = new Map<number, HydratedEntry>();
  private readonly inFlight = new Map<string, Promise<HydratedEntry | null>>();
  private readonly spatialMeta = new Map<number, { name: string; type: string }>();
  private hydratedBytes = 0;
  private readonly hydrationListeners = new Set<(event?: HydrationChangeEvent) => void>();

  readonly source = EMPTY_SOURCE_BYTES;
  readonly entityIndex: IfcDataStore['entityIndex'] = { byId: new Map(), byType: new Map() };
  spatialHierarchy: SpatialHierarchy | undefined = undefined;
  readonly strings = new StringTable();
  readonly relationships = new RelationshipGraphBuilder().build();
  readonly entities: IfcDataStore['entities'];
  readonly properties: IfcDataStore['properties'];
  readonly quantities: IfcDataStore['quantities'];

  constructor(
    file: UnboundedFileReader,
    initialBlocks: EntityBlockIndex,
    opfs: UnboundedOpfsLookup,
    schemaVersion = 'IFC4',
    lengthUnitScale = 1.0,
  ) {
    this.file = file;
    this.fileSize = file.size;
    this.blocks = initialBlocks;
    this.opfs = opfs;
    this.schemaVersion = schemaVersion.startsWith('IFC2X3') ? 'IFC2X3' : (schemaVersion.startsWith('IFC4X3') ? 'IFC4X3' : 'IFC4');
    this.lengthUnitScale = lengthUnitScale;
    this.indexReadyPromise = new Promise<void>((res) => { this.indexReadyResolve = res; });

    const baseEntities = new EntityTableBuilder(0, this.strings).build();
    this.entities = {
      ...baseEntities,
      getName: (id: number): string => {
        const uid = id >>> 0;
        return this.hydrated.get(uid)?.entity.name ?? this.spatialMeta.get(uid)?.name ?? '';
      },
      getGlobalId: (id: number): string => this.hydrated.get(id >>> 0)?.entity.globalId ?? '',
      getDescription: (id: number): string => this.hydrated.get(id >>> 0)?.entity.description ?? '',
      getObjectType: (id: number): string => this.hydrated.get(id >>> 0)?.entity.objectType ?? '',
      getTypeName: (id: number): string => {
        const uid = id >>> 0;
        return this.hydrated.get(uid)?.entity.type ?? this.spatialMeta.get(uid)?.type ?? 'Unknown';
      },
    };
    const baseProps = new PropertyTableBuilder(this.strings).build();
    this.properties = {
      ...baseProps,
      getForEntity: (id: number): PropertySet[] => this.hydrated.get(id >>> 0)?.propertySets ?? [],
    };
    const baseQtys = new QuantityTableBuilder(this.strings).build();
    this.quantities = {
      ...baseQtys,
      getForEntity: (id: number): QuantitySet[] => this.hydrated.get(id >>> 0)?.quantitySets ?? [],
    };
  }

  setSpatialHierarchy(hierarchy: SpatialHierarchy | undefined): void {
    this.spatialHierarchy = hierarchy;
    this.spatialMeta.clear();
    if (!hierarchy?.project) return;
    const stack: SpatialNode[] = [hierarchy.project];
    while (stack.length > 0) {
      const node = stack.pop()!;
      this.spatialMeta.set(node.expressId >>> 0, {
        name: node.name,
        type: IfcTypeEnumToString(node.type),
      });
      for (const child of node.children) stack.push(child);
    }
  }

  updateIndex(blocks: EntityBlockIndex, totalEntities: number, parseTimeMs: number): void {
    this.blocks = blocks;
    this.entityCount = totalEntities;
    this.parseTime = parseTimeMs;
    const becameReady = !this.indexReady;
    this.indexReady = true;
    if (becameReady) {
      this.indexReadyResolve?.();
      this.indexReadyResolve = null;
    }
    this.clearHydrationCache();
  }

  clearHydrationCache(): void {
    this.hydrationGeneration++;
    this.hydrated.clear();
    this.hydratedBytes = 0;
    this.notifyHydrationListeners({ kind: 'invalidated' });
  }

  isIndexReady(): boolean { return this.indexReady; }
  whenIndexReady(): Promise<void> { return this.indexReadyPromise; }
  isEntityHydrated(expressId: number): boolean { return this.hydrated.has(expressId >>> 0); }

  getEntity(expressId: number): IfcEntity | null {
    const h = this.hydrated.get(expressId >>> 0);
    if (!h) return null;
    return {
      expressId: h.entity.expressId,
      type: h.entity.type,
      attributes: [h.entity.globalId || null, null, h.entity.name || null, h.entity.description || null, h.entity.objectType || null],
    };
  }

  getEntitiesByType(typeName: string): IfcEntity[] {
    const upper = typeName.toUpperCase();
    const out: IfcEntity[] = [];
    for (const h of this.hydrated.values()) {
      if (h.entity.type.toUpperCase() === upper) {
        out.push({ expressId: h.entity.expressId, type: h.entity.type, attributes: [h.entity.globalId || null, null, h.entity.name || null] });
      }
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

  /** Fetch one raw STEP record by 32-bit `expressId` at any 64-bit byte offset. */
  async fetchStepRecord(expressId: number): Promise<(DecodedStepRecord & { byteOffset: number }) | null> {
    const uid = expressId >>> 0;
    const spans = this.blocks.findSpansForId(uid);
    for (const sp of spans) {
      if (sp.byteLength <= 0 || sp.byteLength > MAX_BLOCK_READ_BYTES) continue;
      const buf = await this.file.slice(sp.start, sp.start + sp.byteLength).arrayBuffer();
      const rec = findStepRecordInBlock(new Uint8Array(buf), uid);
      if (rec) return { ...rec, byteOffset: sp.start + rec.localOffset };
    }
    return null;
  }

  /** Coalesced batch fetch for multiple `expressId`s (property sets + values). */
  async fetchStepRecordsBatch(ids: readonly number[]): Promise<Map<number, DecodedStepRecord>> {
    const result = new Map<number, DecodedStepRecord>();
    if (ids.length === 0) return result;
    const remaining = new Set<number>();
    for (const v of ids) {
      const uid = v >>> 0;
      if (uid > 0) remaining.add(uid);
    }
    if (remaining.size === 0) return result;
    const sorted = Uint32Array.from(remaining).sort((a, b) => a - b);
    const spans = this.blocks.coalesceSpansForSortedIds(sorted);
    for (const sp of spans) {
      if (remaining.size === 0) break;
      if (sp.byteLength <= 0 || sp.byteLength > MAX_BLOCK_READ_BYTES) continue;
      const bytes = new Uint8Array(await this.file.slice(sp.start, sp.start + sp.byteLength).arrayBuffer());
      for (const [id, rec] of findStepRecordsInBlock(bytes, remaining)) {
        result.set(id, rec);
        remaining.delete(id);
      }
    }
    return result;
  }

  async getEntityAsync(expressId: number): Promise<UnboundedEntitySummary | null> {
    const uid = expressId >>> 0;
    const cached = this.hydrated.get(uid);
    if (cached) return cached.entity;
    const rec = await this.fetchStepRecord(uid);
    if (!rec) return null;
    return decodeEntitySummary(rec);
  }

  async findByGlobalIdAsync(guid: string): Promise<number | null> {
    if (!guid || guid.length !== 22) return null;
    await this.whenIndexReady();
    const { hi, lo } = fnv1a64Ascii(guid);
    const candidates = await this.opfs.lookupGuid(hi, lo);
    for (const id of candidates) {
      const ent = await this.getEntityAsync(id);
      if (ent && ent.globalId === guid) return ent.expressId;
    }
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
  async hydrateEntityAsync(expressId: number): Promise<HydratedEntry | null> {
    const uid = expressId >>> 0;
    const existing = this.hydrated.get(uid);
    if (existing) {
      this.hydrated.delete(uid);
      this.hydrated.set(uid, existing);
      return existing;
    }
    const gen = this.hydrationGeneration;
    const flightKey = `${gen}:${uid}`;
    const pending = this.inFlight.get(flightKey);
    if (pending) return pending;

    const work = this.runHydration(uid, gen).finally(() => {
      this.inFlight.delete(flightKey);
    });
    this.inFlight.set(flightKey, work);
    return work;
  }

  private async runHydration(uid: number, gen: number): Promise<HydratedEntry | null> {
    const rec = await this.fetchStepRecord(uid);
    if (!rec) return null;
    const entity = decodeEntitySummary(rec);

    const { psetIds, typeIds } = this.indexReady
      ? await this.opfs.lookupEntityRels(uid)
      : { psetIds: [], typeIds: [] };

    const ownDefIds = psetIds.slice(0, MAX_DEFS_PER_ENTITY);
    const inheritedDefIds: number[] = [];
    if (typeIds.length > 0) {
      const typeRecs = await this.fetchStepRecordsBatch(typeIds.slice(0, 16));
      for (const tid of typeIds.slice(0, 16)) {
        const trec = typeRecs.get(tid >>> 0);
        if (!trec) continue;
        const tArgs = splitStepArgs(trec.body);
        for (const pid of parseRefList(tArgs[5])) {
          if (inheritedDefIds.length < MAX_DEFS_PER_ENTITY) inheritedDefIds.push(pid);
        }
      }
    }

    const allDefIds = Array.from(new Set([...ownDefIds, ...inheritedDefIds])).slice(0, MAX_DEFS_PER_ENTITY * 2);
    const defRecs = await this.fetchStepRecordsBatch(allDefIds);
    const extraDefIds: number[] = [];
    for (const drec of defRecs.values()) {
      if (drec.upperType === 'IFCPROPERTYSETDEFINITIONSET') {
        const dArgs = splitStepArgs(drec.body);
        for (const sub of parseRefList(dArgs[0])) {
          if (!defRecs.has(sub) && extraDefIds.length < MAX_DEFS_PER_ENTITY) extraDefIds.push(sub);
        }
      }
    }
    if (extraDefIds.length > 0) {
      for (const [k, v] of await this.fetchStepRecordsBatch(extraDefIds)) defRecs.set(k, v);
    }

    const childIds: number[] = [];
    for (const drec of defRecs.values()) {
      const dArgs = splitStepArgs(drec.body);
      const list = drec.upperType === 'IFCPROPERTYSET'
        ? parseRefList(dArgs[4])
        : (drec.upperType === 'IFCELEMENTQUANTITY' ? parseRefList(dArgs[5]) : []);
      for (const cid of list) {
        if (childIds.length < MAX_CHILDREN_PER_ENTITY) childIds.push(cid);
      }
    }
    const childRecs = await this.fetchStepRecordsBatch(childIds);

    const own = extractSetsFromRecords(ownDefIds, defRecs, childRecs);
    const inherited = extractSetsFromRecords(inheritedDefIds, defRecs, childRecs);
    const propertySets = mergeInheritedPropertySets(own.propertySets, inherited.propertySets);
    const quantitySets = mergeInheritedQuantitySets(own.quantitySets, inherited.quantitySets);

    let approxBytes = 512;
    for (const ps of propertySets) approxBytes += 128 + ps.properties.length * 96;
    for (const qs of quantitySets) approxBytes += 128 + qs.quantities.length * 64;
    const entry: HydratedEntry = { entity, propertySets, quantitySets, approxBytes };

    if (this.hydrationGeneration !== gen) return entry;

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
