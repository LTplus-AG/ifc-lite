/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Whether the overlay still changes a set that an undone edit names (#15105). The effective changes leave out a change
 * of only the type or the unit, and every quantity as long as the view cannot look one up.
 */

import type { Quantity } from '@ifc-lite/data';
import type { MutablePropertyView, Mutation } from '@ifc-lite/mutations';
import { extractQuantitiesOnDemand, extractTypeEntityOwnQuantities, type IfcDataStore } from '@ifc-lite/parser';

type QuantityRow = NonNullable<ReturnType<MutablePropertyView['getQuantityMutation']>>;
/** The quantities of one entity in the file, by set and name. */
type SavedQuantities = Map<string, Map<string, Quantity[]>>;

/** Looks at every member, not only at the undone one, and at each set and entity once: a long journal names them again and again. */
export function liveSetReader(
  store: IfcDataStore, view: MutablePropertyView, mutations: readonly Mutation[],
): (isQuantity: boolean, entityId: number, setName: string) => boolean {
  const undoneNames = new Map<string, Set<string>>();
  for (const { undone, entityId, psetName, propName } of mutations) {
    if (undone && psetName && propName) entry(undoneNames, `${entityId}:${psetName}`, () => new Set()).add(propName);
  }
  const saved = new Map<number, SavedQuantities>();
  const answers = new Map<string, boolean>();
  return (isQuantity, entityId, setName) => entry(answers, `${isQuantity}:${entityId}:${setName}`, () => {
    const names = new Set(undoneNames.get(`${entityId}:${setName}`));
    if (!isQuantity) {
      for (const set of view.getForEntity(entityId)) if (set.name === setName) for (const { name } of set.properties) names.add(name);
      return [...names].some((name) => view.getPropertyMutation?.(entityId, setName, name) !== undefined);
    }
    const inFile = entry(saved, entityId, () => savedQuantities(store, entityId)).get(setName);
    for (const name of inFile?.keys() ?? []) names.add(name);
    return [...names].some((name) => {
      const row = view.getQuantityMutation?.(entityId, setName, name, { includeReplaced: true });
      return row !== undefined && differs(row, inFile?.get(name) ?? []);
    });
  });
}

function savedQuantities(store: IfcDataStore, entityId: number): SavedQuantities {
  const saved: SavedQuantities = new Map();
  for (const { name: setName, quantities } of [...extractQuantitiesOnDemand(store, entityId), ...extractTypeEntityOwnQuantities(store, entityId)]) {
    const members = entry(saved, setName, () => new Map<string, Quantity[]>());
    for (const quantity of quantities) entry(members, quantity.name, () => []).push(quantity);
  }
  return saved;
}

/** An undone quantity edit leaves a row that repeats the file. */
function differs(row: QuantityRow, saved: readonly Quantity[]): boolean {
  return saved.length === 0 || row.operation !== 'SET' || row.pendingUnit !== undefined
    || saved.some(({ value, type, unit, explicitUnit = unit, explicitUnitSiScale, explicitUnitUnresolved }) => row.value !== value || row.quantityType !== type
      || (row.unitRemoved === true && (explicitUnit !== undefined || explicitUnitUnresolved === true))
      || (row.unit !== undefined && (row.unit !== explicitUnit || (row.unitSiScale !== undefined && row.unitSiScale !== explicitUnitSiScale))));
}

function entry<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  let value = map.get(key);
  if (value === undefined) map.set(key, value = make());
  return value;
}
