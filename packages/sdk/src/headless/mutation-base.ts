/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { configureAuthoredQuantityReader } from '@ifc-lite/create';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import {
  effectiveMetadataRecord,
  extractPredefinedPropertySetRefs,
  extractPropertiesOnDemand,
  extractQuantitiesOnDemand,
  extractTypeEntityOwnQuantities,
  getInheritanceChainAcrossSchemas,
  OccurrenceQuantityReadError,
  type IfcDataStore,
} from '@ifc-lite/parser';

/** `IfcTypeObject.HasPropertySets`. */
const HAS_PROPERTY_SETS = 5;

/** The quantity sets a type names itself, then those a relationship gives it, with the edits of their records (#15039). */
function typeQuantities(store: IfcDataStore, typeId: number, view: MutablePropertyView): ReturnType<typeof extractQuantitiesOnDemand> {
  // Only a STEP file has records to edit.
  if (!store.onDemandQuantityMap) return extractTypeEntityOwnQuantities(store, typeId);
  const named = effectiveMetadataRecord(store, typeId, view)?.attributes[HAS_PROPERTY_SETS] ?? [];
  if (!Array.isArray(named)) throw new OccurrenceQuantityReadError('Type quantity set references are unreadable');
  const own = named.map((ref: unknown) => Number(typeof ref === 'string' ? ref.replace('#', '') : ref));
  const ids = [...new Set([...own, ...(store.onDemandQuantityMap.get(typeId) ?? [])])]
    .filter(id => Number.isSafeInteger(id) && effectiveMetadataRecord(store, id, view)?.type.toUpperCase() === 'IFCELEMENTQUANTITY');
  // The reader of occurrences asks the store which sets an element has.
  const typed: IfcDataStore = Object.create(store, { onDemandQuantityMap: { value: new Map([[typeId, ids]]) } });
  const seen = new Set<string>();
  return extractQuantitiesOnDemand(typed, typeId, view).filter(({ name, globalId }) => {
    const identity = JSON.stringify([name, globalId]);
    return !seen.has(identity) && seen.add(identity);
  });
}

/** Mutation overlays must include the full source set before rewriting it (#8056). */
export function configureSourceMutationView(store: IfcDataStore, view: MutablePropertyView): void {
  if (!store.source?.length) return;
  const typeClasses = new Map<string, boolean>();
  const isTypeObject = (id: number): boolean => {
    // @raw-entity-enumeration-ok this callback supplies the immutable source baseline; MutablePropertyView applies live edits and creations above it
    const name = store.entityIndex.byId.get(id)?.type;
    if (!name) return false;
    let result = typeClasses.get(name);
    if (result === undefined) {
      // IFC2X3 IfcWindowStyle carries HasPropertySets too; a Type suffix
      // test misses it and incorrectly includes IfcRelDefinesByType.
      result = getInheritanceChainAcrossSchemas(name).includes('IfcTypeObject');
      typeClasses.set(name, result);
    }
    return result;
  };
  view.setOnDemandExtractor((id, current = view, occurrenceId = id, options) => extractPropertiesOnDemand(store, id, current, occurrenceId, options), { readsByName: true });
  view.setPredefinedSetNames((id, occurrenceId, current = view) => extractPredefinedPropertySetRefs(store, id, current, occurrenceId));
  // With the view: a script can edit the record of a quantity itself (#15039).
  configureAuthoredQuantityReader(store, view, (id, current) => isTypeObject(id)
    ? typeQuantities(store, id, current)
    : extractQuantitiesOnDemand(store, id, current));
}
