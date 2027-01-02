/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reusable per-run property/quantity set readers and precompiled name matchers
 * for `executeList`, avoiding per-entity Map/closure allocations and repeated
 * regex matcher lookups across large models.
 */

import type { Property, Quantity, QuantitySet } from '@ifc-lite/data';
import { compileNameMatcher } from './name-pattern.js';
import type { ColumnDefinition, ListDataProvider, ListPropertySet } from './types.js';

export type NamePredicate = (name: string) => boolean;

export interface LoadedRowSets<T> {
  load(entityId: number): void;
  get(name: string): readonly T[];
}

export const EMPTY_SETS: readonly never[] = [];

/** At wider selections, reading the entity's sets once costs less than probing each name. */
export const MAX_NAMED_SET_READ_NAMES = 4;

// Let the existing matcher handle all slash-prefixed selectors, including
// malformed patterns whose warning is emitted when first evaluated.
export const canReadNamedSet = (name: string) => !name.startsWith('/');

function columnSetReader<T>(
  columns: ColumnDefinition[],
  source: 'property' | 'quantity',
  readAll: (id: number) => T[],
  readNamed: ((id: number, name: string) => T[] | undefined) | undefined,
): LoadedRowSets<T> | undefined {
  const namesSet = new Set<string>();
  for (let i = 0; i < columns.length; i++) {
    if (columns[i].source === source) namesSet.add(columns[i].psetName ?? '');
  }
  if (namesSet.size === 0) return undefined;
  // Once many names are requested, visiting each candidate for each name can
  // cost more than decoding the entity's sets in a single pass.
  if (!readNamed || namesSet.size > MAX_NAMED_SET_READ_NAMES) {
    let current: readonly T[] = EMPTY_SETS;
    return {
      load(id: number) { current = readAll(id); },
      get() { return current; },
    };
  }
  const uniqueNames = Array.from(namesSet);
  if (uniqueNames.length === 1) {
    const onlyName = uniqueNames[0];
    let current: readonly T[] = EMPTY_SETS;
    return {
      load(id: number) {
        const found = readNamed(id, onlyName);
        current = found === undefined ? readAll(id) : found;
      },
      get(name: string) { return name === onlyName ? current : EMPTY_SETS; },
    };
  }
  const cached = new Map<string, readonly T[]>();
  let fallbackAll: readonly T[] | undefined;
  return {
    load(id: number) {
      fallbackAll = undefined;
      cached.clear();
      for (let i = 0; i < uniqueNames.length; i++) {
        const name = uniqueNames[i];
        const found = readNamed(id, name);
        if (found === undefined) {
          fallbackAll = readAll(id);
          return;
        }
        cached.set(name, found);
      }
    },
    get(name: string) {
      return fallbackAll !== undefined ? fallbackAll : (cached.get(name) ?? EMPTY_SETS);
    },
  };
}

export function columnSetReaders(columns: ColumnDefinition[], provider: ListDataProvider, materialLayers: boolean) {
  const plain = (provider.getPropertySetsByName || provider.getQuantitySetsByName)
    && columns.every(column => (column.source !== 'property' && column.source !== 'quantity') || canReadNamedSet(column.psetName ?? ''));
  return {
    properties: columnSetReader<ListPropertySet>(columns, 'property', id => provider.getPropertySets(id),
      plain && provider.getPropertySetsByName ? (id, name) => provider.getPropertySetsByName!(id, name) : undefined),
    quantities: materialLayers ? undefined : columnSetReader(columns, 'quantity', id => provider.getQuantitySets(id),
      plain && provider.getQuantitySetsByName ? (id, name) => provider.getQuantitySetsByName!(id, name) : undefined),
    // Lazy per-column compiled regex matchers (undefined = not yet compiled, null = plain exact match).
    setMatchers: new Array<NamePredicate | null | undefined>(columns.length),
    propMatchers: new Array<NamePredicate | null | undefined>(columns.length),
  };
}

export function getColumnMatcher(cache: Array<NamePredicate | null | undefined>, index: number, pattern: string): NamePredicate | null {
  let matcher = cache[index];
  if (matcher === undefined) {
    matcher = pattern.startsWith('/') ? compileNameMatcher(pattern) : null;
    cache[index] = matcher;
  }
  return matcher;
}

/** Find the raw matching property entry using precompiled matchers (null = exact string match). */
export function findPropertyEntryMatched(
  psets: readonly ListPropertySet[],
  psetName: string,
  propName: string,
  matchSet: NamePredicate | null,
  matchProp: NamePredicate | null,
): Property | undefined {
  for (let i = 0; i < psets.length; i++) {
    const pset = psets[i];
    if (matchSet ? matchSet(pset.name) : pset.name === psetName) {
      const props = pset.properties;
      for (let j = 0; j < props.length; j++) {
        const prop = props[j];
        if (matchProp ? matchProp(prop.name) : prop.name === propName) return prop;
      }
    }
  }
  return undefined;
}

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

/** Find the raw matching quantity entry using precompiled matchers (null = exact string match). */
export function findQuantityEntryMatched(
  qsets: readonly QuantitySet[],
  qsetName: string,
  quantName: string,
  matchSet: NamePredicate | null,
  matchQuant: NamePredicate | null,
): Quantity | undefined {
  for (let i = 0; i < qsets.length; i++) {
    const qset = qsets[i];
    if (matchSet ? matchSet(qset.name) : qset.name === qsetName) {
      const quants = qset.quantities;
      for (let j = 0; j < quants.length; j++) {
        const quant = quants[j];
        if ((matchQuant ? matchQuant(quant.name) : quant.name === quantName)
          && Reflect.get(quant, MISSING_MEASUREMENT_SYMBOL) !== true) return quant;
      }
    }
  }
  return undefined;
}
