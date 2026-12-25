/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Call-local on-demand set-name filtering for `EntityQuery.whereProperty()`.
 *
 * Reads only the `Name` attribute (attribute #2) of `IFCPROPERTYSET` and
 * `IFCELEMENTQUANTITY` STEP records before decoding member records, and caches
 * decoded sets by set expressId for the lifetime of a single filter call.
 * Zero cross-call state is retained.
 */

import type { IfcStoreBase, PropertySet, QuantitySet } from '@ifc-lite/data';
import {
  EntityExtractor,
  extractPropertiesOnDemand,
  extractQuantitiesOnDemand,
  type EntityRef,
  type IfcDataStore,
} from '@ifc-lite/parser';

const ON_DEMAND_READER_MARKER = Symbol.for('ifc-lite.onDemandReader');
const UTF8_DECODER = new TextDecoder('utf-8');
const FAST_HEADER_SCAN_BYTES = 256;

type StepOnDemandStore = IfcDataStore;

function isMarkedOnDemandReader(fn: unknown): boolean {
  return typeof fn === 'function' && Reflect.get(fn, ON_DEMAND_READER_MARKER) === fn;
}

function asStepOnDemandStore(store: IfcStoreBase): StepOnDemandStore | null {
  const candidate = store as Partial<IfcDataStore>;
  if (!candidate.source || candidate.source.length === 0) return null;
  // @raw-entity-enumeration-ok capability check confirms parsed STEP index exists before point set-record lookups
  if (!candidate.entityIndex?.byId) return null;
  return candidate as StepOnDemandStore;
}

function fallbackSetName(
  extractor: EntityExtractor,
  ref: EntityRef,
  setId: number,
  nameCache: Map<number, string | null>,
): string | null {
  try {
    const raw = extractor.extractAttribute(ref, 2);
    const name = raw === undefined ? null : (typeof raw === 'string' ? raw : '');
    nameCache.set(setId, name);
    return name;
  } catch {
    // swallow-ok: undecodable set header falls back to null so full extraction handles it identically
    nameCache.set(setId, null);
    return null;
  }
}

/**
 * Decode attribute #2 (`Name`) of an `IFCPROPERTYSET` or `IFCELEMENTQUANTITY`
 * STEP record. Returns:
 * - the exact decoded string name (including `''` when unset `$` or empty)
 * - `null` when the record is not a plain pset/qset (e.g. a predefined lining/
 *   panel set) or cannot be decoded, signalling the caller to run full extraction.
 */
function readSetName(
  store: StepOnDemandStore,
  extractor: EntityExtractor,
  setId: number,
  nameCache: Map<number, string | null>,
): string | null {
  const cached = nameCache.get(setId);
  if (cached !== undefined) return cached;

  // @raw-entity-enumeration-ok point lookup of one set record already selected from onDemandPropertyMap/onDemandQuantityMap
  const ref = store.entityIndex.byId.get(setId) ?? store.deferredEntityIndex?.get(setId);
  if (!ref) {
    nameCache.set(setId, null);
    return null;
  }
  const upper = ref.type.toUpperCase();
  if (upper !== 'IFCPROPERTYSET' && upper !== 'IFCELEMENTQUANTITY') {
    nameCache.set(setId, null);
    return null;
  }

  const len = Math.min(ref.byteLength, FAST_HEADER_SCAN_BYTES);
  const bytes = store.source.slice(ref.byteOffset, ref.byteOffset + len);
  let i = 0;
  while (i < bytes.length && bytes[i] !== 0x28 /* '(' */) {
    if (bytes[i] === 0x2f && i + 1 < bytes.length && bytes[i + 1] === 0x2a /* '/*' */) {
      return fallbackSetName(extractor, ref, setId, nameCache);
    }
    i++;
  }
  if (i >= bytes.length) return fallbackSetName(extractor, ref, setId, nameCache);
  i++; // past '('

  let commas = 0;
  let inQuote = false;
  while (i < bytes.length && commas < 2) {
    const b = bytes[i];
    if (inQuote) {
      if (b === 0x27 /* "'" */) {
        if (i + 1 < bytes.length && bytes[i + 1] === 0x27) { i += 2; continue; }
        inQuote = false;
      }
    } else if (b === 0x27) {
      inQuote = true;
    } else if (b === 0x28 || (b === 0x2f && i + 1 < bytes.length && bytes[i + 1] === 0x2a)) {
      return fallbackSetName(extractor, ref, setId, nameCache);
    } else if (b === 0x2c /* ',' */) {
      commas++;
    }
    i++;
  }
  if (commas < 2) return fallbackSetName(extractor, ref, setId, nameCache);

  while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)) i++;
  if (i >= bytes.length) return fallbackSetName(extractor, ref, setId, nameCache);

  if (bytes[i] === 0x24 /* '$' */) {
    let j = i + 1;
    while (j < bytes.length && (bytes[j] === 0x20 || bytes[j] === 0x09 || bytes[j] === 0x0a || bytes[j] === 0x0d)) j++;
    if (j < bytes.length && bytes[j] === 0x2c) {
      nameCache.set(setId, '');
      return '';
    }
    return fallbackSetName(extractor, ref, setId, nameCache);
  }
  if (bytes[i] !== 0x27) return fallbackSetName(extractor, ref, setId, nameCache);

  const start = i + 1;
  i = start;
  while (i < bytes.length) {
    const b = bytes[i];
    if (b === 0x5c /* '\' */ || b < 0x20) return fallbackSetName(extractor, ref, setId, nameCache);
    if (b === 0x27) {
      if (i + 1 < bytes.length && bytes[i + 1] === 0x27) {
        return fallbackSetName(extractor, ref, setId, nameCache);
      }
      let j = i + 1;
      while (j < bytes.length && (bytes[j] === 0x20 || bytes[j] === 0x09 || bytes[j] === 0x0a || bytes[j] === 0x0d)) j++;
      if (j >= bytes.length || bytes[j] !== 0x2c) return fallbackSetName(extractor, ref, setId, nameCache);
      const name = UTF8_DECODER.decode(bytes.subarray(start, i));
      nameCache.set(setId, name);
      return name;
    }
    i++;
  }
  return fallbackSetName(extractor, ref, setId, nameCache);
}

export interface CallLocalOnDemandFilter {
  getMatchingPropertySets?: (entityId: number, targetSetName: string) => PropertySet[];
  getMatchingQuantitySets?: (entityId: number, targetSetName: string) => QuantitySet[];
}

/**
 * Create call-local filtered property/quantity set readers for a STEP store
 * whose `getProperties`/`getQuantities` are the unmodified on-demand readers.
 */
export function createCallLocalOnDemandFilter(store: IfcStoreBase): CallLocalOnDemandFilter {
  const stepStore = asStepOnDemandStore(store);
  if (!stepStore) return {};

  const canFilterProps = Boolean(
    stepStore.onDemandPropertyMap
    && stepStore.onDemandPropertyMap.size > 0
    && isMarkedOnDemandReader(store.getProperties),
  );
  const canFilterQtos = Boolean(
    stepStore.onDemandQuantityMap
    && stepStore.onDemandQuantityMap.size > 0
    && isMarkedOnDemandReader(store.getQuantities),
  );
  if (!canFilterProps && !canFilterQtos) return {};

  const extractor = new EntityExtractor(stepStore.source);
  const nameCache = new Map<number, string | null>();
  const out: CallLocalOnDemandFilter = {};

  if (canFilterProps) {
    const propMap = stepStore.onDemandPropertyMap!;
    const decodedPsets = new Map<number, PropertySet[]>();
    const singlePropMap = new Map<number, number[]>();
    const singlePropStore: IfcDataStore = Object.create(stepStore, {
      onDemandPropertyMap: { value: singlePropMap },
    });

    out.getMatchingPropertySets = (entityId: number, targetSetName: string): PropertySet[] => {
      const pids = propMap.get(entityId);
      if (!pids || pids.length === 0) return [];
      const matched: PropertySet[] = [];
      for (let i = 0; i < pids.length; i++) {
        const pid = pids[i];
        const name = readSetName(stepStore, extractor, pid, nameCache);
        if (name !== null && name !== targetSetName) continue;
        let decoded = decodedPsets.get(pid);
        if (decoded === undefined) {
          singlePropMap.set(0, [pid]);
          decoded = extractPropertiesOnDemand(singlePropStore, 0) as PropertySet[];
          decodedPsets.set(pid, decoded);
        }
        for (let j = 0; j < decoded.length; j++) matched.push(decoded[j]);
      }
      return matched;
    };
  }

  if (canFilterQtos) {
    const qtoMap = stepStore.onDemandQuantityMap!;
    const decodedQsets = new Map<number, QuantitySet[]>();
    const singleQtoMap = new Map<number, number[]>();
    const singleQtoStore: IfcDataStore = Object.create(stepStore, {
      onDemandQuantityMap: { value: singleQtoMap },
    });

    out.getMatchingQuantitySets = (entityId: number, targetSetName: string): QuantitySet[] => {
      const qids = qtoMap.get(entityId);
      if (!qids || qids.length === 0) return [];
      const matched: QuantitySet[] = [];
      const seen = qids.length > 1 ? new Set<number>() : null;
      for (let i = 0; i < qids.length; i++) {
        const qid = qids[i];
        if (seen) {
          if (seen.has(qid)) continue;
          seen.add(qid);
        }
        const name = readSetName(stepStore, extractor, qid, nameCache);
        if (name !== null && name !== targetSetName) continue;
        let decoded = decodedQsets.get(qid);
        if (decoded === undefined) {
          singleQtoMap.set(0, [qid]);
          decoded = extractQuantitiesOnDemand(singleQtoStore, 0) as QuantitySet[];
          decodedQsets.set(qid, decoded);
        }
        for (let j = 0; j < decoded.length; j++) matched.push(decoded[j]);
      }
      return matched;
    };
  }

  return out;
}
