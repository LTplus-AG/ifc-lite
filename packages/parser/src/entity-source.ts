/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcEntity } from '@ifc-lite/data';
import type { EntityByIdIndex } from './columnar-parser-indexes.js';
import { EntityExtractor } from './entity-extractor.js';
import type { IfcSourceBytes } from './source-bytes.js';

interface EntityLookup {
  byId: EntityByIdIndex;
  byType: Map<string, number[]> | { get(key: string): number[] | undefined };
}

interface EntitySourceStore {
  source: Uint8Array | IfcSourceBytes;
  entityIndex: EntityLookup;
  deferredEntityIndex?: EntityByIdIndex;
}

export class BufferEntitySource {
  private extractor: EntityExtractor;
  private index: EntityLookup;
  private deferredById?: EntityByIdIndex;

  constructor(source: Uint8Array | IfcSourceBytes, index: EntityLookup, deferredById?: EntityByIdIndex) {
    this.extractor = new EntityExtractor(source);
    this.index = index;
    this.deferredById = deferredById;
  }

  getEntity(expressId: number): IfcEntity | null {
    const ref = this.index.byId.get(expressId) ?? this.deferredById?.get(expressId);
    if (!ref) return null;
    return this.extractor.extractEntity(ref);
  }

  getEntitiesByType(typeName: string): IfcEntity[] {
    const ids = this.index.byType.get(typeName.toUpperCase()) ?? [];
    const result: IfcEntity[] = [];
    for (const id of ids) {
      const entity = this.getEntity(id);
      if (entity) result.push(entity);
    }
    return result;
  }
}

interface CachedEntityReader {
  source: Uint8Array | IfcSourceBytes;
  index: EntityLookup;
  deferred: EntityByIdIndex | undefined;
  reader: BufferEntitySource;
}

const readers = new WeakMap<EntitySourceStore, CachedEntityReader>();
const stepEntityAccessors = new WeakSet<EntitySourceStoreAccessor>();

type EntitySourceStoreAccessor = (id: number) => IfcEntity | null;

/** Custom accessors may read mutable tables or include overlay state. */
export function isStepEntityAccessor(read: EntitySourceStoreAccessor): boolean {
  return stepEntityAccessors.has(read);
}

function isEntitySourceStore(value: unknown): value is EntitySourceStore {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<EntitySourceStore>;
  // @raw-entity-enumeration-ok Check the source index lookup method without reading entities or testing live membership.
  return candidate.source !== undefined
    && typeof candidate.entityIndex === 'object'
    && candidate.entityIndex !== null
    && typeof candidate.entityIndex.byId?.get === 'function';
}

function readerFor(store: EntitySourceStore): BufferEntitySource {
  const { source, entityIndex, deferredEntityIndex } = store;
  let cached = readers.get(store);
  if (!cached || cached.source !== source || cached.index !== entityIndex || cached.deferred !== deferredEntityIndex) {
    cached = {
      source,
      index: entityIndex,
      deferred: deferredEntityIndex,
      reader: new BufferEntitySource(source, entityIndex, deferredEntityIndex),
    };
    readers.set(store, cached);
  }
  return cached.reader;
}

/** A refreshed or shallow-copied store can replace its source or byte indexes independently.
 * Resolve `this` per store instance and fall back to `getStore()` for detached calls. */
export function entityAccessors(getStore: () => EntitySourceStore) {
  const target = (receiver: unknown): EntitySourceStore =>
    isEntitySourceStore(receiver) ? receiver : getStore();
  const accessors = {
    getEntity(this: unknown, expressId: number): IfcEntity | null {
      return readerFor(target(this)).getEntity(expressId);
    },
    getEntitiesByType(this: unknown, typeName: string): IfcEntity[] {
      return readerFor(target(this)).getEntitiesByType(typeName);
    },
  };
  stepEntityAccessors.add(accessors.getEntity);
  return accessors;
}
