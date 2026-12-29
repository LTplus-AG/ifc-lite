/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { PropertyValueType } from './types.js';
import type { StringTable } from './string-table.js';
import type { PropertySet, PropertyValue } from './property-table.js';
import { isSiUnitOf, readLiteralUnit } from './literal-unit.js';

type NamedSet = { name: string; globalId: string };
type SetIndex<T> = Map<string, T | Map<string, T>>;

// A key with embedded NULs cannot collide with an ordinary pair (one NUL).
// Only reconstruct the old key in that case. String() preserves the old
// coercion of undefined from truncated columns without changing the output.
function matches(set: NamedSet, name: string, globalId: string, embeddedKey?: string): boolean {
  if (embeddedKey !== undefined) return set.name + '\0' + set.globalId === embeddedKey;
  return String(set.name) === String(name) && String(set.globalId) === String(globalId);
}

// Most names have one instance. Allocate a second map only on a collision.
function indexedSet<T extends NamedSet>(
  index: SetIndex<T>,
  sets: T[],
  name: string,
  globalId: string,
  create: (name: string, globalId: string) => T,
  embeddedKey?: string,
): T {
  const key = embeddedKey ?? String(name);
  const entry = index.get(key);
  if (entry instanceof Map) {
    const existing = entry.get(String(globalId));
    if (existing) return existing;
  } else if (entry && (embeddedKey !== undefined || String(entry.globalId) === String(globalId))) {
    return entry;
  }

  const set = create(name, globalId);
  sets.push(set);
  if (!entry) {
    index.set(key, set);
  } else if (entry instanceof Map) {
    entry.set(String(globalId), set);
  } else {
    index.set(key, new Map([[String(entry.globalId), entry], [String(globalId), set]]));
  }
  return set;
}

/** Internal to the two column readers. The result array owns first-seen order. */
export function groupSetRows<T extends NamedSet>(
  rowIndices: readonly number[],
  names: Uint32Array,
  globalIds: Uint32Array,
  strings: StringTable,
  create: (name: string, globalId: string) => T,
  append: (set: T, idx: number) => void,
): T[] {
  const sets: T[] = [];
  let lastName = -1, lastGlobalId = -1;
  let current: T | undefined;
  let extra: SetIndex<T> | undefined;
  for (const idx of rowIndices) {
    const nameId = names[idx], globalIdIndex = globalIds[idx];
    if (!current || nameId !== lastName || globalIdIndex !== lastGlobalId) {
      // Only cache stable slots. A property value callback can intern a
      // previously out-of-range index while reading a malformed table.
      const count = strings.count;
      lastName = nameId < count ? nameId : -1;
      lastGlobalId = globalIdIndex < count ? globalIdIndex : -1;
      const name = strings.get(nameId), id = strings.get(globalIdIndex);
      // Restored tables can have aliases, and missing slots read as ''.
      // Compare text on a run change, without a map for the first two sets.
      const embeddedKey = sets.length > 0 && (name?.includes('\0') || id?.includes('\0'))
        ? name + '\0' + id : undefined;
      if (sets.length > 0 && matches(sets[0], name, id, embeddedKey)) {
        current = sets[0];
      } else if (sets.length > 1 && matches(sets[1], name, id, embeddedKey)) {
        current = sets[1];
      } else if (sets.length < 2) {
        current = create(name, id);
        sets.push(current);
      } else {
        extra ??= new Map();
        current = indexedSet(extra, sets, name, id, create, embeddedKey);
      }
    }
    append(current, idx);
  }
  return sets;
}

function createPropertySet(name: string, globalId: string): PropertySet {
  return { name, globalId, properties: [] };
}

/**
 * Group a row-index list into `PropertySet`s keyed on `(psetName, psetGlobalId)`,
 * not name alone -- two `IfcPropertySet` instances that share a literal name
 * (a federated merge, or an exporter emitting the same Pset_ twice on one
 * element) must stay distinct, or the second instance's properties come back
 * attributed to the first instance's GlobalId. Shared by the live
 * `PropertyTable.getForEntity` (in `property-table.ts`) and by
 * `@ifc-lite/cache`'s cache-rehydrated `readProperties`, which reads the same
 * columnar arrays back from the binary cache -- a single grouping algorithm
 * keeps the two paths from re-diverging.
 */
export function groupPropertySetsByInstance(
  rowIndices: readonly number[],
  psetName: Uint32Array,
  psetGlobalId: Uint32Array,
  propName: Uint32Array,
  propType: Uint8Array,
  strings: StringTable,
  getValue: (idx: number) => PropertyValue,
  dataType?: Uint32Array,
  unitId?: Int32Array,
  valueReal?: Float64Array,
): PropertySet[] {
  return groupSetRows(rowIndices, psetName, psetGlobalId, strings, createPropertySet, (pset, idx) => {
    const propNameStr = strings.get(propName[idx]);
    const unit = readLiteralUnit(unitId?.[idx], strings);
    const measure = dataType?.[idx] ? strings.get(dataType[idx]) : undefined;
    const value = getValue(idx);
    const bounded = propType[idx] === PropertyValueType.Real && typeof value === 'string' && Number.isNaN(valueReal?.[idx]);
    pset.properties.push({
      // Without a size the unit would count as one that cannot be read (#14990).
      ...(unit ? { unit, ...(isSiUnitOf(measure, unit) ? { unitSiScale: 1 } : {}) } : {}),
      name: propNameStr,
      type: propType[idx],
      value,
      ...(bounded ? { structure: 'bounded' as const } : {}),
      ...(measure ? { dataType: measure } : {}),
    });
  });
}
