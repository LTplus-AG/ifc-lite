/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * O(1)-RAM `IfcDataStore`-compatible facade for `?perf.unbounded=1`.
 *
 * Never builds 1.68B-row in-RAM entity/property/relationship tables. Answers
 * `getEntityAsync`, `findByGlobalIdAsync`, `getPropertiesAsync`, and
 * `getQuantitiesAsync` in O(1) time (< 10 ms even at >50 GB byte offsets) via
 * the 64-bit `EntityBlockIndex` + OPFS S1 `.sst` indices + bounded `File.slice`
 * reads, and maintains a 64-entity byte-capped LRU hydration cache so
 * `PropertiesPanel` displays picked entities seamlessly.
 */

import {
  EntityTableBuilder,
  PropertyTableBuilder,
  QuantityTableBuilder,
  RelationshipGraphBuilder,
  StringTable,
  type IfcEntity,
  type PropertySet,
  type QuantitySet,
} from '@ifc-lite/data';
import { EMPTY_SOURCE_BYTES, type IfcDataStore } from '@ifc-lite/parser';
import type { EntityBlockIndex } from './entity-block-index.js';
import { fnv1a64Ascii } from './sorted-guid-table.js';
import {
  decodePropertyRecord,
  decodeQuantityRecord,
  findStepRecordInBlock,
  parseRefList,
  splitStepArgs,
  toIfcPascalType,
  unescapeStepString,
  type DecodedPropertySet,
  type DecodedQuantitySet,
  type DecodedStepRecord,
} from './step-record-decode.js';

export interface UnboundedEntitySummary {
  expressId: number;
  type: string;
  upperType: string;
  globalId: string | null;
  name: string | null;
  description: string | null;
  objectType: string | null;
  tag: string | null;
  byteOffset: number;
}

export interface UnboundedOpfsLookup {
  lookupGuid(hashHi: number, hashLo: number): Promise<number[]>;
  lookupEntityRels(expressId: number): Promise<{ psetIds: number[]; typeIds: number[] }>;
}

interface HydratedEntry {
  entity: UnboundedEntitySummary;
  propertySets: DecodedPropertySet[];
  quantitySets: DecodedQuantitySet[];
  approxBytes: number;
}

const MAX_HYDRATED_ENTITIES = 64;
const MAX_HYDRATED_BYTES = 4 * 1024 * 1024;
const MAX_BLOCK_READ_BYTES = 2 * 1024 * 1024;

export class UnboundedDataStore implements IfcDataStore {
  readonly isUnboundedStore = true as const;
  fileSize: number;
  schemaVersion: IfcDataStore['schemaVersion'];
  entityCount = 0;
  parseTime = 0;
  lengthUnitScale = 1.0;

  private readonly file: File;
  private blocks: EntityBlockIndex;
  private readonly opfs: UnboundedOpfsLookup;
  private indexReadyResolve: (() => void) | null = null;
  private readonly indexReadyPromise: Promise<void>;
  private indexReady = false;
  private readonly hydrated = new Map<number, HydratedEntry>();
  private hydratedBytes = 0;
  private hydrationListeners = new Set<() => void>();

  // Minimal 0-row standard tables backed by the 64-entity LRU hydration cache
  // so UnboundedDataStore genuinely satisfies IfcDataStore with zero casts.
  readonly source = EMPTY_SOURCE_BYTES;
  readonly entityIndex: IfcDataStore['entityIndex'] = { byId: new Map(), byType: new Map() };
  readonly spatialHierarchy: IfcDataStore['spatialHierarchy'] = undefined;
  readonly strings = new StringTable();
  readonly relationships = new RelationshipGraphBuilder().build();
  readonly entities: IfcDataStore['entities'];
  readonly properties: IfcDataStore['properties'];
  readonly quantities: IfcDataStore['quantities'];

  constructor(
    file: File,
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
      getName: (id: number): string => this.hydrated.get(id >>> 0)?.entity.name ?? '',
      getGlobalId: (id: number): string => this.hydrated.get(id >>> 0)?.entity.globalId ?? '',
      getDescription: (id: number): string => this.hydrated.get(id >>> 0)?.entity.description ?? '',
      getObjectType: (id: number): string => this.hydrated.get(id >>> 0)?.entity.objectType ?? '',
      getTypeName: (id: number): string => this.hydrated.get(id >>> 0)?.entity.type ?? 'IfcProduct',
    };
    const baseProps = new PropertyTableBuilder(this.strings).build();
    this.properties = {
      ...baseProps,
      getForEntity: (id: number): PropertySet[] => (this.hydrated.get(id >>> 0)?.propertySets ?? []) as PropertySet[],
    };
    const baseQtys = new QuantityTableBuilder(this.strings).build();
    this.quantities = {
      ...baseQtys,
      getForEntity: (id: number): QuantitySet[] => (this.hydrated.get(id >>> 0)?.quantitySets ?? []) as QuantitySet[],
    };
  }

  updateIndex(blocks: EntityBlockIndex, totalEntities: number, parseTimeMs: number): void {
    this.blocks = blocks;
    this.entityCount = totalEntities;
    this.parseTime = parseTimeMs;
    if (!this.indexReady) {
      this.indexReady = true;
      this.indexReadyResolve?.();
      this.indexReadyResolve = null;
    }
  }

  isIndexReady(): boolean { return this.indexReady; }
  whenIndexReady(): Promise<void> { return this.indexReadyPromise; }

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

  onHydrationChange(listener: () => void): () => void {
    this.hydrationListeners.add(listener);
    return () => { this.hydrationListeners.delete(listener); };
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
    const sorted = Uint32Array.from(new Set(ids.map((v) => v >>> 0))).sort((a, b) => a - b);
    const spans = this.blocks.coalesceSpansForSortedIds(sorted);
    for (const sp of spans) {
      if (sp.byteLength <= 0 || sp.byteLength > MAX_BLOCK_READ_BYTES) continue;
      const bytes = new Uint8Array(await this.file.slice(sp.start, sp.start + sp.byteLength).arrayBuffer());
      for (let i = 0; i < sorted.length; i++) {
        const id = sorted[i]!;
        if (result.has(id)) continue;
        const rec = findStepRecordInBlock(bytes, id);
        if (rec) result.set(id, rec);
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
    return this.decodeEntitySummary(rec);
  }

  private decodeEntitySummary(rec: DecodedStepRecord & { byteOffset: number }): UnboundedEntitySummary {
    const args = splitStepArgs(rec.body);
    const clean = (s: string | undefined): string | null =>
      s && s !== '$' && s !== '*' ? unescapeStepString(s) : null;
    return {
      expressId: rec.expressId,
      type: toIfcPascalType(rec.upperType),
      upperType: rec.upperType,
      globalId: clean(args[0]),
      name: clean(args[2]),
      description: clean(args[3]),
      objectType: clean(args[4]),
      tag: clean(args[7]),
      byteOffset: rec.byteOffset,
    };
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

  async getPropertiesAsync(expressId: number): Promise<DecodedPropertySet[]> {
    const h = await this.hydrateEntityAsync(expressId);
    return h?.propertySets ?? [];
  }

  async getQuantitiesAsync(expressId: number): Promise<DecodedQuantitySet[]> {
    const h = await this.hydrateEntityAsync(expressId);
    return h?.quantitySets ?? [];
  }

  /** Hydrate one entity + its occurrence & type-inherited property/quantity sets into the 64-entry LRU. */
  async hydrateEntityAsync(expressId: number): Promise<HydratedEntry | null> {
    const uid = expressId >>> 0;
    const existing = this.hydrated.get(uid);
    if (existing) {
      // Touch LRU order.
      this.hydrated.delete(uid);
      this.hydrated.set(uid, existing);
      return existing;
    }

    const rec = await this.fetchStepRecord(uid);
    if (!rec) return null;
    const entity = this.decodeEntitySummary(rec);

    const { psetIds, typeIds } = this.indexReady
      ? await this.opfs.lookupEntityRels(uid)
      : { psetIds: [], typeIds: [] };

    // Collect occurrence psets + type-inherited psets (IfcTypeObject.HasPropertySets = slot 5).
    const allDefIds = new Set<number>(psetIds);
    if (typeIds.length > 0) {
      const typeRecs = await this.fetchStepRecordsBatch(typeIds);
      for (const trec of typeRecs.values()) {
        const tArgs = splitStepArgs(trec.body);
        for (const pid of parseRefList(tArgs[5])) allDefIds.add(pid);
      }
    }

    // Fetch property set / quantity set definitions (unwrapping IFC4 IfcPropertySetDefinitionSet).
    const defRecs = await this.fetchStepRecordsBatch([...allDefIds]);
    const extraDefIds: number[] = [];
    for (const drec of defRecs.values()) {
      if (drec.upperType === 'IFCPROPERTYSETDEFINITIONSET') {
        const dArgs = splitStepArgs(drec.body);
        for (const sub of parseRefList(dArgs[0])) if (!defRecs.has(sub)) extraDefIds.push(sub);
      }
    }
    if (extraDefIds.length > 0) {
      for (const [k, v] of await this.fetchStepRecordsBatch(extraDefIds)) defRecs.set(k, v);
    }

    const childIds: number[] = [];
    for (const drec of defRecs.values()) {
      const dArgs = splitStepArgs(drec.body);
      if (drec.upperType === 'IFCPROPERTYSET') {
        for (const pid of parseRefList(dArgs[4])) childIds.push(pid);
      } else if (drec.upperType === 'IFCELEMENTQUANTITY') {
        for (const qid of parseRefList(dArgs[5])) childIds.push(qid);
      }
    }
    const childRecs = await this.fetchStepRecordsBatch(childIds);

    const propertySets: DecodedPropertySet[] = [];
    const quantitySets: DecodedQuantitySet[] = [];
    for (const drec of defRecs.values()) {
      const dArgs = splitStepArgs(drec.body);
      const setName = dArgs[2] && dArgs[2] !== '$' ? unescapeStepString(dArgs[2]) : `#${drec.expressId}`;
      if (drec.upperType === 'IFCPROPERTYSET') {
        const props = [];
        for (const pid of parseRefList(dArgs[4])) {
          const pr = childRecs.get(pid);
          if (pr) { const dp = decodePropertyRecord(pr); if (dp) props.push(dp); }
        }
        if (props.length > 0) propertySets.push({ name: setName, properties: props });
      } else if (drec.upperType === 'IFCELEMENTQUANTITY') {
        const qtys = [];
        for (const qid of parseRefList(dArgs[5])) {
          const qr = childRecs.get(qid);
          if (qr) { const dq = decodeQuantityRecord(qr); if (dq) qtys.push(dq); }
        }
        if (qtys.length > 0) quantitySets.push({ name: setName, quantities: qtys });
      }
    }

    const approxBytes = 512 + propertySets.length * 512 + quantitySets.length * 256;
    while (this.hydrated.size >= MAX_HYDRATED_ENTITIES || this.hydratedBytes + approxBytes > MAX_HYDRATED_BYTES) {
      const oldestKey = this.hydrated.keys().next().value;
      if (oldestKey === undefined) break;
      const old = this.hydrated.get(oldestKey);
      this.hydrated.delete(oldestKey);
      if (old) this.hydratedBytes = Math.max(0, this.hydratedBytes - old.approxBytes);
    }
    const entry: HydratedEntry = { entity, propertySets, quantitySets, approxBytes };
    this.hydrated.set(uid, entry);
    this.hydratedBytes += approxBytes;
    for (const fn of this.hydrationListeners) fn();
    return entry;
  }
}

export function isUnboundedDataStore(value: unknown): value is UnboundedDataStore {
  return value instanceof UnboundedDataStore;
}
