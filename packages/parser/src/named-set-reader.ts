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
 * How much a reader keeps before it forgets and starts again: characters of
 * decoded names and values, and sets passed over. A decoded character can take
 * 32 bytes, so the first is at most about 2 MB besides one set.
 */
const KEPT_CHARACTERS = 65_536;
const KEPT_DECISIONS = 16_384;

/** The size of a decoded set, in characters. A member and a number count as some. */
function sizeOf(members: ReadonlyArray<{ name: string; value: unknown; values?: readonly string[] }>): number {
  let size = 16;
  for (const { name, value, values } of members) {
    size += 16 + name.length + (typeof value === 'string' ? value.length : 0);
    if (values) for (const each of values) size += each.length;
  }
  return size;
}

/**
 * Reads an element's own property and quantity sets of one name, or of the
 * names a function accepts, and may add sets that it cannot tell apart
 * without decoding them. The caller compares the names again.
 */
export interface NamedSetReader {
  /** Absent when the store has no property sets to read on demand. */
  propertySets?: (expressId: number, setName: SetNameQuery) => PropertySet[];
  /** Absent when the store has no quantity sets to read on demand. */
  quantitySets?: (expressId: number, setName: SetNameQuery) => QuantitySet[];
}

/**
 * A reader for one query over many elements. It reads the name of a set
 * before its members, and keeps some of what it decoded for the elements that
 * share a set. Use one per call and drop it.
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

  const reader = <T>(sets: Map<number, number[]> | undefined, decode: (setId: number) => T[], size: (set: T) => number) => {
    if (!sets?.size) return undefined;
    const decoded = new Map<number, T[]>();
    let characters = 0;
    /** Per asked name or test, the sets already found to have another. The names themselves are not kept: they can be long. */
    const others = new Map<SetNameQuery, Map<number, boolean>>();
    let decisions = 0;

    const isOther = (setId: number, setName: SetNameQuery): boolean => {
      let other = others.get(setName);
      let skip = other?.get(setId);
      if (skip !== undefined) return skip;
      skip = hasOtherName(setId, setName);
      if (++decisions > KEPT_DECISIONS) {
        others.clear();
        decisions = 1;
        other = undefined;
      }
      if (!other) others.set(setName, (other = new Map()));
      other.set(setId, skip);
      return skip;
    };
    const rowsOf = (setId: number): T[] => {
      let found = decoded.get(setId);
      if (found === undefined) {
        found = decode(setId);
        const more = found.reduce((sum, set) => sum + size(set), 0);
        // The newest set stays whatever its size: the next elements may share it.
        if ((characters += more) > KEPT_CHARACTERS) {
          decoded.clear();
          characters = more;
        }
        decoded.set(setId, found);
      }
      return found;
    };
    return (expressId: number, setName: SetNameQuery): T[] => {
      const out: T[] = [];
      for (const setId of new Set(sets.get(expressId))) if (!isOther(setId, setName)) out.push(...rowsOf(setId));
      return out;
    };
  };

  // Made when first asked for: the maps of a model from the cache are built when they are first read.
  const lazily = <K extends keyof NamedSetReader>(kind: K, make: () => NamedSetReader[K]): void => {
    const set = (value: NamedSetReader[K]): void => {
      Object.defineProperty(named, kind, { value, writable: true, enumerable: true, configurable: true });
    };
    Object.defineProperty(named, kind, {
      get: () => { const made = make(); set(made); return made; }, set, enumerable: true, configurable: true,
    });
  };
  const named: NamedSetReader = {};
  lazily('propertySets', () => reader(
    store.onDemandPropertyMap, (id) => extractPsetsFromIds(store, extractor, [id]) as PropertySet[], (set) => sizeOf(set.properties)));
  lazily('quantitySets', () => reader(
    store.onDemandQuantityMap, (id) => readOccurrenceQuantities(store, [id]) as QuantitySet[], (set) => sizeOf(set.quantities)));
  return named;
}
