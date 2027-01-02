/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createNamedSetReader, EntityExtractor, extractTypeEntityOwnQuantities, isIfcTypeLikeEntity } from '@ifc-lite/parser';
import type { State } from '../core/opened-file.js';
import type { Details } from '../types/model.js';
import { typeKey } from './element.js';
import { unitsOf } from './units.js';
import { propertyCell, quantityCell, type Cell } from './values.js';

type SetRow = Details['sets'][number];
interface ReadSets { sets: SetRow[]; unread: Set<string> }

/** One reader per call. Group columns by set, and share the decoded type rows
 * across occurrences. Do not retain a million occurrence rows in the state. */
export function setReader(state: State, requested?: ReadonlySet<string>) {
  const { store } = state;
  const extractor = new EntityExtractor(store.source);
  const named = requested && createNamedSetReader(store);
  const types = new Map<number, ReadSets>();

  function own(key: number, from: SetRow['from']): ReadSets {
    const sets: SetRow[] = [];
    const unread = new Set<string>();
    const props = named?.propertySets;
    const quants = named?.quantitySets;
    const isType = from === 'type' || isIfcTypeLikeEntity(store.entities.getTypeName(key).toUpperCase());
    const properties = props && requested
      ? [...requested].flatMap((name) => props(key, name).filter((set) => set.name === name))
      : store.getProperties(key);
    const quantities = isType && store.source.length
      ? extractTypeEntityOwnQuantities(store, key)
      : quants && requested
        ? [...requested].flatMap((name) => quants(key, name).filter((set) => set.name === name))
        : store.getQuantities(key);
    if (!properties.length && !quantities.length) return { sets, unread };
    const units = unitsOf(state, key);
    for (const set of properties) {
      if (requested && !requested.has(set.name)) continue;
      const cells: [string, Cell][] = [];
      for (const row of set.properties) {
        cells.push([row.name, propertyCell(state, row, units, extractor, () => unread.add(set.name + '.' + row.name))]);
      }
      sets.push({ from, name: set.name, values: Object.fromEntries(cells) });
    }
    for (const set of quantities) {
      if (requested && !requested.has(set.name)) continue;
      const cells: [string, Cell][] = [];
      for (const row of set.quantities) {
        cells.push([row.name, quantityCell(row, units, () => unread.add(set.name + '.' + row.name))]);
      }
      sets.push({ from, name: set.name, values: Object.fromEntries(cells) });
    }
    return { sets, unread };
  }

  return (key: number): ReadSets => {
    const result = own(key, 'element');
    const type = typeKey(state, key);
    if (type !== undefined) {
      if (!state.ids.id(type)) result.unread.add('IfcRelDefinesByType');
      else {
        let inherited = types.get(type);
        if (!inherited) types.set(type, inherited = own(type, 'type'));
        for (const set of inherited.sets) result.sets.push(set);
        for (const name of inherited.unread) result.unread.add(name);
      }
    }
    return result;
  };
}
