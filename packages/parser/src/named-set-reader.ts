/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PropertySet, QuantitySet } from '@ifc-lite/data';
import {
  extractPropertiesOnDemand,
  extractQuantitiesOnDemand,
  isParserReaderOf,
  type IfcDataStore,
} from './columnar-parser.js';
import { EntityExtractor } from './entity-extractor.js';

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

  /** Whether the set can be passed over: its name is known without decoding it, and is another one. */
  const hasOtherName = (setId: number, setName: string): boolean => {
    // @raw-entity-enumeration-ok point lookup of one set already chosen from an element's on-demand map
    const ref = store.entityIndex.byId.get(setId) ?? store.deferredEntityIndex?.get(setId);
    if (!ref || !/^IFC(PROPERTYSET|ELEMENTQUANTITY)$/i.test(ref.type)) return false;
    const name = extractor.extractAttribute(ref, 2);
    return typeof name === 'string' && name !== setName;
  };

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
        if (skip === undefined) other.set(setId, (skip = hasOtherName(setId, setName)));
        if (skip) continue;
        let found = decoded.get(setId);
        if (found === undefined) decoded.set(setId, (found = decode(setId)));
        out.push(...found);
      }
      return out;
    };
  };

  // The extractors read all sets of one element, so each set is given to them as the only one of element 0.
  const one = new Map<number, number[]>();
  const single: IfcDataStore = Object.create(store, {
    onDemandPropertyMap: { value: one },
    onDemandQuantityMap: { value: one },
  });
  const only = (setId: number) => { one.set(0, [setId]); return single; };
  return {
    propertySets: reader(store.onDemandPropertyMap, (id) => extractPropertiesOnDemand(only(id), 0) as PropertySet[]),
    quantitySets: reader(store.onDemandQuantityMap, (id) => extractQuantitiesOnDemand(only(id), 0) as QuantitySet[]),
  };
}
