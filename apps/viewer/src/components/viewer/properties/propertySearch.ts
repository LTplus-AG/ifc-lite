/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PropertySet, QuantitySet } from './encodingUtils';
import type { MaterialPsetGroup, ProjectUnits } from '@ifc-lite/parser';
import { propertyDisplayValue, quantityDisplayValue } from './propertyDisplayValue';

export function foldPropertySearchText(value: string): string {
  // Fast path for pure ASCII (all 1-unit BMP characters, no combining marks or
  // surrogate pairs): a single native toLocaleLowerCase() matches per-codepoint
  // folding in every locale without spreading into character arrays.
  let ascii = true;
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) >= 128) {
      ascii = false;
      break;
    }
  }
  if (ascii) return value.toLocaleLowerCase();
  let folded = '';
  for (let offset = 0; offset < value.length;) {
    const codePoint = value.codePointAt(offset)!;
    const charLen = codePoint > 0xffff ? 2 : 1;
    folded += value.slice(offset, offset + charLen).toLocaleLowerCase();
    offset += charLen;
  }
  return folded;
}

function matchesFoldedPropertySearch(value: unknown, foldedQuery: string): boolean {
  return foldPropertySearchText(String(value ?? '')).includes(foldedQuery);
}

export function matchesPropertySearch(value: unknown, query: string): boolean {
  if (!query) return true;
  return matchesFoldedPropertySearch(value, foldPropertySearchText(query));
}

/** Preserve set metadata and only remove rows that the user cannot find (#5899). */
export function filterPropertySets<T extends PropertySet>(sets: readonly T[], query: string, units: ProjectUnits, overrides: Record<string, string>, projectUnitsAvailable = true, locale = 'en'): T[] {
  if (!query) return [...sets];
  const foldedQuery = foldPropertySearchText(query);
  const result: T[] = [];
  for (let i = 0; i < sets.length; i++) {
    const set = sets[i];
    if (matchesFoldedPropertySearch(set.name, foldedQuery)) {
      result.push(set);
      continue;
    }
    const properties = set.properties.filter((property) => {
      if (matchesFoldedPropertySearch(property.name, foldedQuery)) return true;
      const display = propertyDisplayValue(property, units, overrides, projectUnitsAvailable, locale);
      return matchesFoldedPropertySearch(display.full, foldedQuery);
    });
    if (properties.length > 0) result.push({ ...set, properties } as T);
  }
  return result;
}

export function filterQuantitySets(sets: readonly QuantitySet[], query: string, units: ProjectUnits, overrides: Record<string, string>, locale: string, projectUnitsAvailable = true): QuantitySet[] {
  if (!query) return [...sets];
  const foldedQuery = foldPropertySearchText(query);
  const result: QuantitySet[] = [];
  for (let i = 0; i < sets.length; i++) {
    const set = sets[i];
    if (matchesFoldedPropertySearch(set.name, foldedQuery)) {
      result.push(set);
      continue;
    }
    const quantities = set.quantities.filter((quantity) =>
      matchesFoldedPropertySearch(quantity.name, foldedQuery)
      || matchesFoldedPropertySearch(quantityDisplayValue(quantity, units, overrides, locale, projectUnitsAvailable), foldedQuery),
    );
    if (quantities.length > 0) result.push({ ...set, quantities });
  }
  return result;
}

/** Material properties live on the associated material, outside occurrence and type sets. */
export function filterMaterialPropertyGroups(groups: readonly MaterialPsetGroup[], query: string, units: ProjectUnits, overrides: Record<string, string>, projectUnitsAvailable = true, locale = 'en') {
  return groups.flatMap((group) => {
    const psets = filterPropertySets(group.psets.map((pset) => ({
      name: pset.name,
      properties: pset.properties.map((property) => ({
        name: property.name, value: property.value, dataType: property.dataType,
      })),
    })), query, units, overrides, projectUnitsAvailable, locale);
    return psets.length > 0 ? [{ ...group, psets }] : [];
  });
}

/** Keep a search hit visible when it lives on the other Properties tab. */
export function searchTabForHits(tab: string, hasQuantities: boolean, hasProperties: boolean): 'properties' | 'quantities' | null {
  if (tab === 'quantities' && !hasQuantities && hasProperties) return 'properties';
  if (tab !== 'quantities' && hasQuantities && !hasProperties) return 'quantities';
  if (tab !== 'properties' && tab !== 'quantities' && hasProperties) return 'properties';
  return null;
}
