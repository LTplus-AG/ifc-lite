/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { QuantitySet } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { extractQuantitiesOnDemand, extractTypeEntityOwnQuantities, getInheritanceChainAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';

/**
 * The quantity sets a type object has in the file, its own (`HasPropertySets`)
 * before the related ones; `null` for any other entity. An edit records from
 * them what it replaces, so that its undo finds the value and the unit again
 * (#15006). The headless sessions of the SDK read types the same way.
 */
export function typeQuantityReader(store: IfcDataStore): (id: number, view: MutablePropertyView) => QuantitySet[] | null {
  const typeClasses = new Map<string, boolean>();
  const isTypeObject = (id: number): boolean => {
    // @raw-entity-enumeration-ok the class in the file; the view applies the session's edits above this base
    const name = store.entityIndex.byId.get(id)?.type;
    if (!name) return false;
    let result = typeClasses.get(name);
    if (result === undefined) typeClasses.set(name, result = getInheritanceChainAcrossSchemas(name).includes('IfcTypeObject'));
    return result;
  };
  const ownSets = (id: number, view: MutablePropertyView): QuantitySet[] => {
    try {
      return extractTypeEntityOwnQuantities(store, id, view);
    } catch (error) {
      // The current records are read strictly. The file's are not, so one bad member does not hide the rest.
      console.warn(`[quantities] The quantity sets of type #${id} are read from the file, without edits of their records`, error);
      return extractTypeEntityOwnQuantities(store, id);
    }
  };
  return (id, view) => {
    if (!isTypeObject(id)) return null;
    const own = ownSets(id, view), key = (set: QuantitySet) => set.globalId ?? set.name, known = new Set(own.map(key));
    return [...own, ...extractQuantitiesOnDemand(store, id, view).filter(set => !known.has(key(set)))];
  };
}
