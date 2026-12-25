/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Call-local property/quantity filter evaluation for headless SDK queries.
 *
 * Avoids building EntityData for non-matching candidates, reads quantities
 * lazily (only when property sets do not decide the filter on an unedited
 * store), and checks STEP set names before decoding set members. Zero
 * cross-call caches are kept here.
 */

import { RelationshipType } from '@ifc-lite/data';
import {
  EntityExtractor,
  extractPropertiesOnDemand,
  extractQuantitiesOnDemand,
  mergeInheritedPropertySets,
  mergeInheritedQuantitySets,
  type EntityRef as ParserEntityRef,
  type IfcDataStore,
} from '@ifc-lite/parser';
import {
  compareFilterValue,
  findAllPropertiesInSets,
  findAllQuantitiesInSets,
  matchesPropertyFilter,
} from '@ifc-lite/query';
import type { EffectiveEntityId } from '@ifc-lite/mutations';
import type {
  EntityRef,
  PropertySetData,
  QuantitySetData,
  QueryFilter,
  TypePropertiesData,
} from '../index.js';
import type { PendingOverlay } from './overlay.js';
import { quantityData } from './backend-query-type-properties.js';

const UTF8_DECODER = new TextDecoder('utf-8');
const FAST_HEADER_SCAN_BYTES = 256;

function fallbackSetName(
  extractor: EntityExtractor,
  ref: ParserEntityRef,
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
 * STEP record, falling back to `EntityExtractor.extractAttribute` on comments,
 * escapes, doubled quotes, control chars, or non-standard syntax. Returns
 * `null` for predefined sets or undecodable records so callers decode them
 * through the full extractor.
 */
function readSetName(
  store: IfcDataStore,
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
  i++;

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

export interface FilterExecutionDeps {
  store: IfcDataStore;
  modelId: string;
  pending: PendingOverlay | null;
  properties: (ref: EntityRef, captured?: PendingOverlay | null) => PropertySetData[];
  quantities: (ref: EntityRef) => QuantitySetData[];
  readTypeProperties: (ref: EntityRef) => TypePropertiesData | null;
}

/**
 * Filter candidate entities by `filters`, preserving candidate order and all
 * inheritance, any-match, quantity-fallback, and error semantics.
 */
export function filterQueryCandidates(
  candidates: readonly EffectiveEntityId[],
  filters: readonly QueryFilter[],
  deps: FilterExecutionDeps,
): EffectiveEntityId[] {
  const { store, modelId, pending, properties, quantities, readTypeProperties } = deps;

  // With an active mutation overlay, keep the full overlay evaluation (including
  // eager quantity reads so any OccurrenceQuantityReadError raised on main is
  // still raised identically).
  if (pending) {
    const propsCache = new Map<number, PropertySetData[]>();
    const cachedProps = (ref: EntityRef): PropertySetData[] => {
      let cached = propsCache.get(ref.expressId);
      if (!cached) {
        cached = mergeInheritedPropertySets(properties(ref, pending), readTypeProperties(ref)?.properties ?? []);
        propsCache.set(ref.expressId, cached);
      }
      return cached;
    };
    const qsetsCache = new Map<number, QuantitySetData[]>();
    const cachedQuantities = (ref: EntityRef): QuantitySetData[] => {
      let cached = qsetsCache.get(ref.expressId);
      if (!cached) {
        cached = mergeInheritedQuantitySets(quantities(ref), readTypeProperties(ref)?.quantities ?? []);
        qsetsCache.set(ref.expressId, cached);
      }
      return cached;
    };
    let surviving = candidates.slice();
    for (const filter of filters) {
      surviving = surviving.filter((item) => {
        const ref = { modelId, expressId: item.expressId };
        return matchesPropertyFilter(cachedProps(ref), filter, cachedQuantities(ref));
      });
    }
    return surviving;
  }

  // Unedited store: read quantities lazily (only when property sets do not
  // match) and, on STEP on-demand stores, check set names before decoding sets.
  const hasSource = store.source?.length > 0;
  const propMap = hasSource && store.onDemandPropertyMap && store.onDemandPropertyMap.size > 0
    ? store.onDemandPropertyMap
    : null;
  const qtoMap = hasSource && store.onDemandQuantityMap && store.onDemandQuantityMap.size > 0
    ? store.onDemandQuantityMap
    : null;
  const extractor = (propMap || qtoMap) ? new EntityExtractor(store.source) : null;
  const nameCache = extractor ? new Map<number, string | null>() : null;

  const decodedPsets = propMap ? new Map<number, PropertySetData[]>() : null;
  const singlePropMap = propMap ? new Map<number, number[]>() : null;
  const singlePropStore: IfcDataStore | null = propMap
    ? Object.create(store, { onDemandPropertyMap: { value: singlePropMap } })
    : null;

  const decodedQsets = qtoMap ? new Map<number, QuantitySetData[]>() : null;
  const singleQtoMap = qtoMap ? new Map<number, number[]>() : null;
  const singleQtoStore: IfcDataStore | null = qtoMap
    ? Object.create(store, { onDemandQuantityMap: { value: singleQtoMap } })
    : null;

  const fullPropsCache = propMap ? null : new Map<number, PropertySetData[]>();
  const fullQsetsCache = qtoMap ? null : new Map<number, QuantitySetData[]>();

  const readType = (ref: EntityRef): TypePropertiesData | null => {
    const tids = store.relationships?.getRelated(ref.expressId, RelationshipType.DefinesByType, 'inverse');
    if (!tids || tids.length === 0) return null;
    return readTypeProperties(ref);
  };

  const getOwnMatchingProps = (ref: EntityRef, targetSetName: string): PropertySetData[] => {
    if (!propMap) {
      let cached = fullPropsCache!.get(ref.expressId);
      if (!cached) {
        cached = properties(ref, null);
        fullPropsCache!.set(ref.expressId, cached);
      }
      return cached;
    }
    const pids = propMap.get(ref.expressId);
    if (!pids || pids.length === 0) return [];
    const matched: PropertySetData[] = [];
    for (let i = 0; i < pids.length; i++) {
      const pid = pids[i];
      const name = readSetName(store, extractor!, pid, nameCache!);
      if (name !== null && name !== targetSetName) continue;
      let decoded = decodedPsets!.get(pid);
      if (decoded === undefined) {
        singlePropMap!.set(0, [pid]);
        decoded = extractPropertiesOnDemand(singlePropStore!, 0).map((pset) => ({
          name: pset.name,
          globalId: pset.globalId,
          properties: pset.properties.map((p) => ({
            name: p.name,
            type: p.type,
            value: p.value as string | number | boolean | null,
          })),
        }));
        decodedPsets!.set(pid, decoded);
      }
      for (let j = 0; j < decoded.length; j++) matched.push(decoded[j]);
    }
    return matched;
  };

  const getOwnMatchingQtos = (ref: EntityRef, targetSetName: string): QuantitySetData[] => {
    if (!qtoMap) {
      let cached = fullQsetsCache!.get(ref.expressId);
      if (!cached) {
        cached = quantities(ref);
        fullQsetsCache!.set(ref.expressId, cached);
      }
      return cached;
    }
    const qids = qtoMap.get(ref.expressId);
    if (!qids || qids.length === 0) return [];
    const matched: QuantitySetData[] = [];
    const seen = qids.length > 1 ? new Set<number>() : null;
    for (let i = 0; i < qids.length; i++) {
      const qid = qids[i];
      if (seen) {
        if (seen.has(qid)) continue;
        seen.add(qid);
      }
      const name = readSetName(store, extractor!, qid, nameCache!);
      if (name !== null && name !== targetSetName) continue;
      let decoded = decodedQsets!.get(qid);
      if (decoded === undefined) {
        singleQtoMap!.set(0, [qid]);
        decoded = extractQuantitiesOnDemand(singleQtoStore!, 0).map((qset) => ({
          name: qset.name,
          quantities: qset.quantities.map(quantityData),
        }));
        decodedQsets!.set(qid, decoded);
      }
      for (let j = 0; j < decoded.length; j++) matched.push(decoded[j]);
    }
    return matched;
  };

  let surviving = candidates.slice();
  for (const filter of filters) {
    const targetSet = filter.psetName;
    surviving = surviving.filter((item) => {
      const ref = { modelId, expressId: item.expressId };
      const ownProps = getOwnMatchingProps(ref, targetSet);
      const typeInfo = readType(ref);
      const typeProps = typeInfo?.properties.filter((p) => p.name === targetSet) ?? [];
      if (ownProps.length > 0 || typeProps.length > 0) {
        const mergedProps = typeProps.length > 0
          ? mergeInheritedPropertySets(ownProps, typeProps)
          : ownProps;
        const matchingProps = findAllPropertiesInSets(mergedProps, targetSet, filter.propName);
        if (matchingProps.length > 0) {
          if (filter.operator === 'exists') return true;
          return matchingProps.some((prop) => compareFilterValue(prop.value, filter.operator, filter.value));
        }
      }
      const ownQtos = getOwnMatchingQtos(ref, targetSet);
      const typeQtos = typeInfo?.quantities?.filter((q) => q.name === targetSet) ?? [];
      if (ownQtos.length === 0 && typeQtos.length === 0) return false;
      const mergedQtos = typeQtos.length > 0
        ? mergeInheritedQuantitySets(ownQtos, typeQtos)
        : ownQtos;
      const matchingQtys = findAllQuantitiesInSets(mergedQtos, targetSet, filter.propName);
      if (matchingQtys.length === 0) return false;
      if (filter.operator === 'exists') return true;
      return matchingQtys.some((qty) => compareFilterValue(qty.value, filter.operator, filter.value));
    });
  }
  return surviving;
}
