/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PropertySet, QuantitySet } from '@ifc-lite/data';
import { isParserReaderOf, type IfcDataStore } from './columnar-parser.js';
import { readOccurrenceQuantities } from './current-occurrence-quantities.js';
import { EntityExtractor } from './entity-extractor.js';
import { extractPsetsFromIds } from './on-demand-extractors.js';

/** A set name, or a test of set names. What the reader learned is kept per value: pass the same function for a whole search. */
type SetNameQuery = string | ((setName: string) => boolean);

/**
 * Reads an element's own property and quantity sets of one name, or of the
 * names a function accepts, and may add sets that it cannot tell apart
 * without decoding them. The caller compares the names again.
 */
export interface NamedSetReader {
  /** Absent when the store has no property sets to read on demand. */
  readonly propertySets?: (expressId: number, setName: SetNameQuery) => PropertySet[];
  /** Absent when the store has no quantity sets to read on demand. */
  readonly quantitySets?: (expressId: number, setName: SetNameQuery) => QuantitySet[];
}

/**
 * A reader for one query over many elements. It reads the name of a set
 * before its members and decodes each set once. It keeps what it decoded, so
 * use one per call and drop it.
 *
 * `undefined` when the sets have to come from `store.getProperties` and
 * `store.getQuantities`: other readers were put there, or the store does
 * not have the bytes of the file. With `fromSource` the other readers do not
 * count: the sets are those of `extractPropertiesOnDemand` and
 * `extractQuantitiesOnDemand`, which read the file whatever is on the store.
 */
export function createNamedSetReader(store: IfcDataStore, options?: { fromSource?: boolean }): NamedSetReader | undefined {
  if (!store.source?.length) return undefined;
  if (!options?.fromSource) {
    if (!isParserReaderOf(store.getProperties, store.onDemandPropertyMap)) return undefined;
    if (!isParserReaderOf(store.getQuantities, store.onDemandQuantityMap)) return undefined;
  }
  const extractor = new EntityExtractor(store.source);

  /** Whether the set can be passed over: its name is known without decoding it, and is not asked for. */
  const hasOtherName = (setId: number, asked: SetNameQuery): boolean => {
    // @raw-entity-enumeration-ok point lookup of one set already chosen from an element's on-demand map
    const ref = store.entityIndex.byId.get(setId) ?? store.deferredEntityIndex?.get(setId);
    if (!ref || !/^IFC(PROPERTYSET|ELEMENTQUANTITY)$/i.test(ref.type)) return false;
    const name = extractor.extractAttribute(ref, 2);
    return typeof name === 'string' && !(typeof asked === 'string' ? name === asked : asked(name));
  };

  const reader = <T>(sets: Map<number, number[]> | undefined, decode: (setId: number) => T[]) => {
    if (!sets?.size) return undefined;
    const decoded = new Map<number, T[]>();
    /** Per asked name or test, the sets already found to have another. The names themselves are not kept: they can be long. */
    const others = new Map<SetNameQuery, Map<number, boolean>>();
    return (expressId: number, setName: SetNameQuery): T[] => {
      let other = others.get(setName);
      if (!other) others.set(setName, (other = new Map()));
      const out: T[] = [];
      for (const setId of new Set(sets.get(expressId))) {
        let skip = other.get(setId);
        if (skip === undefined) other.set(setId, (skip = hasOtherName(setId, setName)));
        if (skip) continue;
        let found = decoded.get(setId);
        if (found === undefined) decoded.set(setId, (found = decode(setId)));
        out.push(...found);
      }
      return out;
    };
  };

  // Made when first asked for: the maps of a model from the cache are built when they are first read.
  let properties: Pick<NamedSetReader, 'propertySets'> | undefined;
  let quantities: Pick<NamedSetReader, 'quantitySets'> | undefined;
  return {
    get propertySets() {
      properties ??= { propertySets: reader(store.onDemandPropertyMap, (id) => extractPsetsFromIds(store, extractor, [id]) as PropertySet[]) };
      return properties.propertySets;
    },
    get quantitySets() {
      quantities ??= { quantitySets: reader(store.onDemandQuantityMap, (id) => readOccurrenceQuantities(store, [id]) as QuantitySet[]) };
      return quantities.quantitySets;
    },
  };
}
