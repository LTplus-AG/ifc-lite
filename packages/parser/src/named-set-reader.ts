/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PropertySet, QuantitySet } from '@ifc-lite/data';
import { isParserReaderOf, type extractPropertiesOnDemand, type extractQuantitiesOnDemand, type IfcDataStore } from './columnar-parser.js';
import { getEntityRefFromStore } from './columnar-parser-root-attributes.js';
import { readOccurrenceQuantities } from './current-occurrence-quantities.js';
import { isTypeObjectEntity, typeOwnPropertySetIds, typeRelatedPropertyIds } from './current-property-sets.js';
import { EntityExtractor } from './entity-extractor.js';
import { getInheritanceChain, normalizeIfcTypeName } from './ifc-schema.js';
import { extractPsetsFromIds, extractSourceTypeProperties } from './on-demand-extractors.js';
import { setIdentityKey } from './property-set-merge.js';

/** Whether the set can be passed over: its name is known without decoding it, and is not asked for. */
function hasOtherName(store: IfcDataStore, extractor: EntityExtractor, setId: number, asked: (setName: string) => boolean): boolean {
  // @raw-entity-enumeration-ok point lookup of one set already chosen from an element's on-demand map
  const ref = store.entityIndex.byId.get(setId) ?? store.deferredEntityIndex?.get(setId);
  if (!ref || !/^IFC(PROPERTYSET|ELEMENTQUANTITY)$/i.test(ref.type)) return false;
  let name: unknown;
  try {
    name = extractor.extractAttribute(ref, 2);
  } catch {
    // swallow-ok: a malformed escape leaves the name unknown, and the full read then reports the record and skips it
    return false;
  }
  return typeof name === 'string' && !asked(name);
}

/**
 * Reads an element's own property and quantity sets of one name, and may add
 * sets that it cannot tell apart without decoding them. The caller compares
 * the names again.
 */
export interface NamedSetReader {
  /** Absent when the store has no property sets to read on demand. */
  propertySets?: (expressId: number, setName: string) => PropertySet[];
  /** Absent when the store has no quantity sets to read on demand. */
  quantitySets?: (expressId: number, setName: string) => QuantitySet[];
}

/**
 * A reader for one query over many elements. It reads the name of a set
 * before its members and decodes each set once. It keeps what it decoded, so
 * use one per call and drop it.
 *
 * `undefined` when the sets have to come from `store.getProperties` and
 * `store.getQuantities`: other readers were put there, or the store does
 * not have the bytes of the file.
 */
export function createNamedSetReader(store: IfcDataStore): NamedSetReader | undefined {
  if (!store.source?.length) return undefined;
  if (!isParserReaderOf(store.getProperties, store.onDemandPropertyMap)) return undefined;
  if (!isParserReaderOf(store.getQuantities, store.onDemandQuantityMap)) return undefined;
  const extractor = new EntityExtractor(store.source);

  const reader = <T>(sets: Map<number, number[]> | undefined, decode: (setId: number) => T[]) => {
    if (!sets?.size) return undefined;
    const decoded = new Map<number, T[]>();
    /** Per asked name, the sets already found to have another. The names themselves are not kept: they can be long. */
    const others = new Map<string, Map<number, boolean>>();
    return (expressId: number, setName: string): T[] => {
      let other = others.get(setName);
      if (!other) others.set(setName, (other = new Map()));
      const out: T[] = [];
      for (const setId of new Set(sets.get(expressId))) {
        let skip = other.get(setId);
        if (skip === undefined) other.set(setId, (skip = hasOtherName(store, extractor, setId, name => name === setName)));
        if (skip) continue;
        let found = decoded.get(setId);
        if (found === undefined) decoded.set(setId, (found = decode(setId)));
        out.push(...found);
      }
      return out;
    };
  };

  const hasOnDemandProps = Boolean(store.onDemandPropertyMap?.size) || store.properties.count === 0;
  let propertySets: ((expressId: number, setName: string) => PropertySet[]) | undefined;
  if (hasOnDemandProps) {
    const decoded = new Map<number, PropertySet[]>();
    const others = new Map<string, Map<number, boolean>>();
    const typeSetIds = new Map<number, { own: number[]; related: number[] }>();
    const readOneSet = (setId: number, setName: string, other: Map<number, boolean>): PropertySet[] => {
      let skip = other.get(setId);
      if (skip === undefined) other.set(setId, (skip = hasOtherName(store, extractor, setId, name => name === setName)));
      if (skip) return [];
      let found = decoded.get(setId);
      if (found === undefined) decoded.set(setId, (found = extractPsetsFromIds(store, extractor, [setId]) as PropertySet[]));
      return found;
    };
    const resolveTypeSetIds = (typeId: number): { own: number[]; related: number[] } => {
      let entry = typeSetIds.get(typeId);
      if (entry) return entry;
      const ref = getEntityRefFromStore(store, typeId);
      const own = ref ? [...new Set(typeOwnPropertySetIds(extractor, ref))] : [];
      const ownSet = new Set(own);
      const related = typeRelatedPropertyIds(store, typeId).filter((id) => !ownSet.has(id));
      entry = { own, related };
      typeSetIds.set(typeId, entry);
      return entry;
    };
    propertySets = (expressId: number, setName: string): PropertySet[] => {
      let other = others.get(setName);
      if (!other) others.set(setName, (other = new Map()));
      if (isTypeObjectEntity(store, expressId)) {
        const { own, related } = resolveTypeSetIds(expressId);
        const out: PropertySet[] = [];
        const ownKeys = new Set<string>();
        for (const setId of own) {
          for (const pset of readOneSet(setId, setName, other)) {
            if (pset.name !== setName) continue;
            if (pset.name || pset.globalId) ownKeys.add(setIdentityKey(pset));
            out.push(pset);
          }
        }
        const relatedKeys = new Set<string>();
        for (const setId of related) {
          for (const pset of readOneSet(setId, setName, other)) {
            if (pset.name !== setName) continue;
            if (pset.name || pset.globalId) {
              const key = setIdentityKey(pset);
              if (ownKeys.has(key) || relatedKeys.has(key)) continue;
              relatedKeys.add(key);
            }
            out.push(pset);
          }
        }
        return out;
      }
      const out: PropertySet[] = [];
      for (const setId of new Set(store.onDemandPropertyMap?.get(expressId))) {
        out.push(...readOneSet(setId, setName, other));
      }
      return out;
    };
  }

  return {
    propertySets,
    quantitySets: reader(store.onDemandQuantityMap, (id) => readOccurrenceQuantities(store, [id]) as QuantitySet[]),
  };
}

/** What a full read gives. A set without a readable `GlobalId` has none here either. */
interface SourceSets {
  propertySets: ReturnType<typeof extractPropertiesOnDemand>;
  quantitySets: ReturnType<typeof extractQuantitiesOnDemand>;
}

/**
 * A reader of one kind of an element's own sets for a search over many
 * elements. `asked` is a set name or a test of set names, and the members of
 * a set it refuses are not decoded. The answer may hold sets that cannot be
 * told apart without decoding them, so the caller compares the names again.
 * A test must give the same answer each time for the same name: a regular
 * expression with the flag `g` or `y` does not, and it can be called more than
 * once for a set.
 *
 * It always reads the file, as `extractPropertiesOnDemand` and
 * `extractQuantitiesOnDemand` do without a view: readers put on the store and
 * unsaved edits do not count. It keeps no sets between elements.
 *
 * `undefined` when the store does not have the bytes of the file or no sets
 * of this kind to read on demand. The map of the other kind, which a model
 * from the cache builds when it is first read, is left alone.
 */
export function createSourceSetReader<K extends keyof SourceSets>(
  store: IfcDataStore, kind: K,
): ((expressId: number, asked: string | ((setName: string) => boolean)) => SourceSets[K]) | undefined {
  if (!store.source?.length) return undefined;
  const sets = kind === 'propertySets' ? store.onDemandPropertyMap : store.onDemandQuantityMap;
  if (!sets?.size) {
    // HasPropertySets has no occurrence-map entry. Leave the quantity map and lazy id buckets alone.
    if (kind !== 'propertySets') return undefined;
    // @raw-entity-enumeration-ok source-only reader checks class keys, never an overlay
    if (!Array.from(store.entityIndex.byType.keys())
      .some(type => getInheritanceChain(normalizeIfcTypeName(type)).includes('IfcTypeObject'))) return undefined;
  }
  const extractor = new EntityExtractor(store.source);
  const decode = (setIds: number[], asked: (setName: string) => boolean) => (kind === 'propertySets'
    ? extractPsetsFromIds(store, extractor, setIds, undefined, true, asked)
    : readOccurrenceQuantities(store, setIds, undefined, undefined, undefined, undefined, undefined, false, asked)) satisfies SourceSets[keyof SourceSets] as SourceSets[K];

  // A look at the name alone is cheaper than the whole record, but comes on top of it for a set
  // that is asked for. So look first only while most of the last sets were passed over.
  let passedOver = 0;
  const count = (asked: boolean) => { passedOver = asked ? Math.max(passedOver - 1, -8) : Math.min(passedOver + 1, 8); return asked; };
  return (expressId, asked) => {
    const matches = typeof asked === 'string' ? (name: string) => name === asked : asked;
    if (kind === 'propertySets' && isTypeObjectEntity(store, expressId)) {
      // Ordinary sets check the name before reading members. Predefined sets
      // derive their display name during extraction, so check those afterwards.
      return extractSourceTypeProperties(store, expressId, true, matches)
        .filter(pset => !pset.predefined || matches(pset.name)) as SourceSets[K];
    }
    let setIds = sets?.get(expressId) ?? [];
    if (passedOver >= 0) setIds = setIds.filter((setId) => !hasOtherName(store, extractor, setId, matches) || count(false));
    return decode(setIds, (name) => count(matches(name)));
  };
}
