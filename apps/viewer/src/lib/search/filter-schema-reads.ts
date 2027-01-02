/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What ONE element gives to the filter option lists, and how the lists are
 * sorted. Shared by the whole-model scan (`filter-schema.ts`) and by the
 * recount after an edit (`filter-schema-counts.ts`), so they cannot differ.
 */

import { extractClassificationsOnDemand, extractAllMaterialsOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import {
  propertyCandidates, materialMatchCandidates, ownPropertySetsFor, quantitySetsFor, attributesFor,
  mutatedAttributeValue, pickPredefinedType, resolveEntityPredefinedType, isTypeObjectClass,
  ownTypeObjectPropertySetsFor, ownTypeObjectQuantitySetsFor,
} from '@ifc-lite/rules';
import type { PsetQtoSchema } from './filter-schema.js';

type View = MutablePropertyView | null | undefined;

/** Entities scanned per dimension. Bounded so the pass stays cheap on huge
 *  models — value suggestions don't need to be exhaustive to be useful. */
export const VALUE_SAMPLE_CAP = 5000;
/** Distinct values kept per property key / dimension. */
export const MAX_VALUES_PER_KEY = 200;
/** Entities read for the set and member names of a whole model. */
export const NAME_SAMPLE_CAP = 100_000;

/** Stable key for a (pset, property) pair in `FilterValueSchema.propertyValues`. */
export function propValueKey(setName: string, propertyName: string): string {
  return `${setName}\u0000${propertyName}`;
}

// Same candidate set the `material=` selector matcher uses (`matNamesFor`
// in filter-evaluate.ts): every association (extractAllMaterialsOnDemand),
// not just the primary one, each expanded to Name + Category
// (materialMatchCandidates) — so a value this dropdown offers is always
// one the matcher actually matches, and vice versa. An entity whose
// second IfcRelAssociatesMaterial carries the value would otherwise be
// invisible here even though `material=` already matched it (#4780 gap,
// one level deeper).
export function addMaterials(store: IfcDataStore, id: number, materials: Set<string>): void {
  for (const info of extractAllMaterialsOnDemand(store, id)) {
    for (const name of materialMatchCandidates(info)) materials.add(name);
  }
}

export function addPredefinedType(store: IfcDataStore, id: number, view: View, predefinedTypes: Set<string>): void {
  // A retype can invalidate the old enum. An absent effective slot stays absent.
  const pt = view && (view.getNewEntity(id) || view.getEntityTypeMutation?.(id))
    ? pickPredefinedType(attributesFor(store, id, view))
    : mutatedAttributeValue(view ?? undefined, id, 'PredefinedType') ?? resolveEntityPredefinedType(store, id);
  // USERDEFINED/NOTDEFINED carry no discriminating value - skip the noise.
  if (pt && pt !== 'USERDEFINED' && pt !== 'NOTDEFINED') predefinedTypes.add(pt);
}

export function addClassifications(
  store: IfcDataStore, id: number, view: View, systems: Set<string>, classifications: Set<string>,
): void {
  for (const ref of extractClassificationsOnDemand(store, id, view ?? undefined)) {
    if (ref.system) systems.add(ref.system);
    if (ref.identification) classifications.add(ref.identification);
    if (ref.name) classifications.add(ref.name);
  }
}

/** A property or quantity set as the name lists see it. */
export interface NamedSet { name: string; members: ReadonlyArray<{ name: string }> }

const occurrenceSets = { properties: ownPropertySetsFor, quantities: quantitySetsFor };
const typeSets = { properties: ownTypeObjectPropertySetsFor, quantities: ownTypeObjectQuantitySetsFor };

// Decide after sampling so a type object still occupies its place in the sample (#15341).
function setReaders(store: IfcDataStore, id: number, view: View, allowTypeObject: boolean) {
  const type = view?.getEntityTypeMutation(id)?.newType
    ?? view?.getNewEntity(id)?.type
    ?? store.entities.getTypeName(id);
  if (!isTypeObjectClass(type)) return occurrenceSets;
  return allowTypeObject ? typeSets : undefined;
}

export function propertySetNames(store: IfcDataStore, id: number, view: View, allowTypeObject = false): NamedSet[] {
  const sets = setReaders(store, id, view, allowTypeObject)?.properties(store, id, view ?? undefined);
  return sets?.map((set) => ({ name: set.name, members: set.properties })) ?? [];
}

export function quantitySetNames(store: IfcDataStore, id: number, view: View, allowTypeObject = false): NamedSet[] {
  const sets = setReaders(store, id, view, allowTypeObject)?.quantities(store, id, view ?? undefined);
  return sets?.map((set) => ({ name: set.name, members: set.quantities })) ?? [];
}

/** Every suggested value of the element's own properties, in reading order. */
export function eachPropertyValue(
  store: IfcDataStore, id: number, view: View, visit: (key: string, value: string) => void,
): void {
  const readers = setReaders(store, id, view, false);
  if (!readers) return;
  for (const set of readers.properties(store, id, view ?? undefined)) {
    for (const p of set.properties) {
      // Suggest what a rule compares: each list / table member (#5475).
      for (const candidate of propertyCandidates(p)) {
        const v = candidate.trim();
        if (v) visit(propValueKey(set.name, p.name), v);
      }
    }
  }
}

export const sortStrings = (s: Iterable<string>) => Array.from(s).sort((a, b) => a.localeCompare(b));

/** Sort the accumulated pset/qto maps into the stable schema shape. */
export function finalizePsetQto(
  psetMap: ReadonlyMap<string, Set<string>>,
  qtoMap: ReadonlyMap<string, Map<string, string>>,
): PsetQtoSchema {
  const psets: Array<[string, string[]]> = Array.from(psetMap, ([set, props]) => [
    set,
    Array.from(props).sort(),
  ]);
  psets.sort((a, b) => a[0].localeCompare(b[0]));

  const qtos: Array<[string, Array<[string, string]>]> = Array.from(qtoMap, ([set, qtys]) => [
    set,
    Array.from(qtys, ([name, unit]) => [name, unit] as [string, string]).sort((a, b) =>
      a[0].localeCompare(b[0]),
    ),
  ]);
  qtos.sort((a, b) => a[0].localeCompare(b[0]));

  return { psets, qtos };
}
