/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Property and quantity filters of headless SDK queries. Where nothing was
 * edited, only the sets with the asked name are decoded, and quantities only
 * when no property decides. Nothing is kept between calls.
 */

import { RelationshipType } from '@ifc-lite/data';
import {
  createNamedSetReader,
  mergeInheritedPropertySets,
  mergeInheritedQuantitySets,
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

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

/** All sets of an element, read once, where they cannot be read by name. */
function oncePerElement<T>(readAll: (expressId: number) => T[]): (expressId: number) => T[] {
  const read = new Map<number, T[]>();
  return (expressId) => {
    let sets = read.get(expressId);
    if (!sets) read.set(expressId, (sets = readAll(expressId)));
    return sets;
  };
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

  const named = pending ? undefined : createNamedSetReader(store);
  // With unsaved edits, or a store that has other readers than the parser's,
  // read all sets of every candidate as `bim.properties` and `bim.quantities`
  // do. Quantities are read even where a property decides, so an error in
  // reading them is still raised.
  if (!named) {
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

  // Read quantities only when property sets do not match, and check set names
  // before decoding sets.
  const { propertySets } = named;
  const ownPropertySets = propertySets
    ? (id: number, setName: string): PropertySetData[] => propertySets(id, setName).map((set) => ({
        ...set,
        properties: set.properties.map((p) => ({ ...p, value: p.value as string | number | boolean | null })),
      }))
    : oncePerElement((id) => properties({ modelId, expressId: id }, null));
  const ownQuantitySets = named.quantitySets ?? oncePerElement((id) => quantities({ modelId, expressId: id }));

  const readType = (ref: EntityRef): TypePropertiesData | null => {
    const tids = store.relationships?.getRelated(ref.expressId, RelationshipType.DefinesByType, 'inverse');
    if (!tids || tids.length === 0) return null;
    return readTypeProperties(ref);
  };

  let surviving = candidates.slice();
  for (const filter of filters) {
    const targetSet = filter.psetName;
    surviving = surviving.filter((item) => {
      const ref = { modelId, expressId: item.expressId };
      const ownProps = ownPropertySets(ref.expressId, targetSet);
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
      const ownQtos = ownQuantitySets(ref.expressId, targetSet);
      const typeQtos = typeInfo?.quantities?.filter((q) => q.name === targetSet) ?? [];
      if (ownQtos.length === 0 && typeQtos.length === 0) return false;
      const mergedQtos = typeQtos.length > 0
        ? mergeInheritedQuantitySets(ownQtos, typeQtos)
        : ownQtos;
      const matchingQtys = findAllQuantitiesInSets(mergedQtos, targetSet, filter.propName)
        .filter((qty) => Reflect.get(qty, MISSING_MEASUREMENT_SYMBOL) !== true);
      if (matchingQtys.length === 0) return false;
      if (filter.operator === 'exists') return true;
      return matchingQtys.some((qty) => compareFilterValue(qty.value, filter.operator, filter.value));
    });
  }
  return surviving;
}
