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

interface NamedSetReaderOptions {
  /** Read the file even where other readers were put on the store, as `extractPropertiesOnDemand` and `extractQuantitiesOnDemand` do. */
  fromSource?: boolean;
  /** The one kind of set that is wanted. A model from the cache builds the map of a kind when it is first read, so the other one is left alone. */
  only?: 'propertySets' | 'quantitySets';
  /** `false`: keep nothing between elements, for a search that must not hold the sets of a large model. A set that elements share is then decoded for each. */
  keep?: boolean;
}

/**
 * Reads an element's own property and quantity sets of one name, or of the
 * names a function accepts, and may add sets that it cannot tell apart
 * without decoding them. The caller compares the names again.
 */
export interface NamedSetReader {
  /** Absent when the store has no property sets to read on demand, or `only` asks for the others. */
  propertySets?: (expressId: number, setName: SetNameQuery) => PropertySet[];
  /** Absent when the store has no quantity sets to read on demand, or `only` asks for the others. */
  quantitySets?: (expressId: number, setName: SetNameQuery) => QuantitySet[];
}

/**
 * A reader for one query over many elements. It reads the name of a set
 * before its members and decodes each set once. It keeps what it decoded, so
 * use one per call and drop it, or pass `keep: false`.
 *
 * `undefined` when the sets have to come from `store.getProperties` and
 * `store.getQuantities`: other readers were put there, or the store does
 * not have the bytes of the file. With `fromSource` other readers do not count.
 */
export function createNamedSetReader(store: IfcDataStore, options: NamedSetReaderOptions = {}): NamedSetReader | undefined {
  const { fromSource = false, only, keep = true } = options;
  if (!store.source?.length) return undefined;
  if (!fromSource) {
    if (only !== 'quantitySets' && !isParserReaderOf(store.getProperties, store.onDemandPropertyMap)) return undefined;
    if (only !== 'propertySets' && !isParserReaderOf(store.getQuantities, store.onDemandQuantityMap)) return undefined;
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

  /** Reads each set for itself and remembers it. */
  const remembering = <T>(sets: Map<number, number[]>, decode: (setId: number) => T[]) => {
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

  const reader = <T>(sets: Map<number, number[]> | undefined, decode: (setIds: number[], asked?: (setName: string) => boolean) => T[]) => {
    if (!sets?.size) return undefined;
    if (keep) return remembering(sets, (setId) => decode([setId]));
    // A look at the name alone is cheaper than the whole record, but comes on top of it for a set
    // that is asked for. So look first only while most of the last sets were passed over.
    let passedOver = 0;
    const count = (asked: boolean) => { passedOver = asked ? Math.max(passedOver - 1, -8) : Math.min(passedOver + 1, 8); return asked; };
    return (expressId: number, setName: SetNameQuery): T[] => {
      let setIds = sets.get(expressId) ?? [];
      if (passedOver >= 0) setIds = setIds.filter((setId) => !hasOtherName(setId, setName) || count(false));
      return setIds.length ? decode(setIds, (name) => count(typeof setName === 'string' ? name === setName : setName(name))) : [];
    };
  };

  return {
    propertySets: only === 'quantitySets' ? undefined
      : reader(store.onDemandPropertyMap, (ids, asked) => extractPsetsFromIds(store, extractor, ids, undefined, true, asked) as PropertySet[]),
    quantitySets: only === 'propertySets' ? undefined
      : reader(store.onDemandQuantityMap, (ids, asked) => readOccurrenceQuantities(store, ids, undefined, undefined, undefined, undefined, undefined, false, asked) as QuantitySet[]),
  };
}
