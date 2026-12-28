/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A list quantity cell is one number in the project's unit for that measure:
 * the export conversion and the Sum aggregate both assume it. An
 * `IfcPhysicalSimpleQuantity` that declares its own `Unit` (5,000,000 mm2 in a
 * square-metre project) is stored raw, so without this step it is summed as if
 * it were 5,000,000 m2. Re-express such a quantity in the project's unit.
 *
 * Where the member's `Unit` or the project's cannot be read there is no such
 * number. The quantity then keeps the one it has, marked `explicitUnitUnresolved`,
 * and the list engine shows it as text that no sum counts (#14926).
 *
 * In a file with several projects "the project's unit" is the first project's,
 * for every row: a column of one model is summed and exported in one unit. What
 * an element of another project states, in properties too, is re-expressed from
 * the units of its own project (#14634). The text of a list or bounded value
 * stays as written.
 *
 * The conversion lives in `createProjectUnitListDataProvider`, used where list
 * and schedule values are produced. The plain `createListDataProvider` keeps
 * `explicitUnitSiScale` on every quantity because the chart reader, the zone
 * volume basis and the unit display read the base scale from it.
 */

import { quantitySiScale, type IfcDataStore, type ProjectUnits } from '@ifc-lite/parser';
import { exactTypeName, type PropertySet, type Quantity, type QuantitySet } from '@ifc-lite/data';
import type { ListDataProvider } from '@ifc-lite/lists';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { isTypeObjectClass } from '@ifc-lite/rules';
import { createNamedSourceSetReader } from '../named-source-sets.js';
import { entityProjectUnits, type EntityUnits } from '../units/entity-project-units.js';
import { convertBetweenProjects } from '../units/list-column-units.js';
import { createListDataProvider, type ZoneListContext } from './adapter.js';
import { effectiveListTypeName } from './effective-provider-entities.js';

/** The entity units of a store, read again when the view was edited, since a provider outlives an edit. */
function currentEntityUnits(store: IfcDataStore, view: MutablePropertyView | undefined): () => EntityUnits<ProjectUnits> {
  let units: EntityUnits<ProjectUnits> | undefined;
  let revision: number | undefined;
  return () => {
    const now = view?.getMutationRevision();
    if (!units || now !== revision) {
      units = entityProjectUnits(store, view);
      revision = now;
    }
    return units;
  };
}

function ownScaleOf(quantity: Quantity): number | undefined {
  if (quantity.explicitUnitUnresolved === true) return Number.NaN;
  return quantity.explicitUnitSiScale;
}

const declaresOwnUnit = (quantity: Quantity): boolean => ownScaleOf(quantity) !== undefined;

function quantitySetsInFileUnits(units: EntityUnits<ProjectUnits>, id: number, sets: QuantitySet[]): QuantitySet[] {
  const { file } = units;
  const owner = units.of(id);
  if (owner === file && !sets.some(set => set.quantities.some(declaresOwnUnit))) return sets;
  return sets.map(set => ({
    ...set,
    quantities: set.quantities.map(quantity => {
      const ownScale = ownScaleOf(quantity);
      if (ownScale === undefined && owner === file) return quantity;
      const { explicitUnitSiScale: _scale, explicitUnitUnresolved: _unresolved, explicitUnit: _symbol, ...own } = quantity;
      // `own` carries no explicit unit, so these are the projects' scales for the quantity's type.
      const from = ownScale ?? quantitySiScale(own, owner);
      const to = quantitySiScale(own, file);
      if (Number.isNaN(from) || Number.isNaN(to)) return { ...quantity, explicitUnitUnresolved: true };
      // Keep the precision of the numeric cell used by sums and exports.
      return { ...own, value: from === to ? quantity.value : quantity.value * (from / to) };
    }),
  }));
}

function propertySetsInFileUnits<Sets extends Pick<PropertySet, 'name' | 'properties'>>(
  units: EntityUnits<ProjectUnits>, id: number, sets: Sets[],
): Sets[] {
  const owner = units.of(id);
  if (sets.length === 0 || owner === units.file) return sets;
  return sets.map(set => ({
    ...set,
    properties: set.properties.map(property => {
      const { value, dataType, unit } = property;
      if (typeof value !== 'number' || !dataType || unit !== undefined) return property;
      const converted = convertBetweenProjects(value, dataType, owner, units.file);
      // Text, so that no sum counts a number whose unit is not known.
      return converted === value ? property : { ...property, value: converted ?? `${value} ?` };
    }),
  }));
}

/**
 * The list/schedule data provider: `createListDataProvider` plus each quantity
 * that declares its own `Unit`, and each number of another project of the file,
 * re-expressed in the first project's unit. Charts read the unconverted
 * `createListDataProvider`.
 */
export function createProjectUnitListDataProvider(
  store: IfcDataStore,
  modelName = '',
  zoneContext?: ZoneListContext,
  view?: MutablePropertyView,
): ListDataProvider {
  const provider = createListDataProvider(store, modelName, zoneContext, view);
  const { getTypeQuantitySets, getTypePropertySets, getEntityNumericAttribute } = provider;
  const units = currentEntityUnits(store, view);
  return {
    ...provider,
    getPropertySets: (id) => propertySetsInFileUnits(units(), id, provider.getPropertySets(id)),
    getTypePropertySets: getTypePropertySets && ((id) => propertySetsInFileUnits(units(), id, getTypePropertySets(id))),
    getQuantitySets: (id) => quantitySetsInFileUnits(units(), id, provider.getQuantitySets(id)),
    getTypeQuantitySets: getTypeQuantitySets && ((id) => quantitySetsInFileUnits(units(), id, getTypeQuantitySets(id))),
    // The width and height of a door or window, both lengths.
    getEntityNumericAttribute: getEntityNumericAttribute && ((id, name) => {
      const value = getEntityNumericAttribute(id, name);
      return value === null ? null : convertBetweenProjects(value, 'IFCLENGTHMEASURE', units().of(id), units().file) ?? null;
    }),
  };
}

export type NamedListSetReads = Pick<ListDataProvider, 'getPropertySetsByName' | 'getQuantitySetsByName'>;

/**
 * Named reads for one list run, or undefined when the provider's own set
 * methods do not read this store. A host can replace those methods while the
 * run waits, so every read asks `isNative` and otherwise leaves the answer to
 * the provider.
 */
export function namedListSetReads(
  provider: ListDataProvider,
  isNative: () => boolean,
  store: IfcDataStore,
  view?: MutablePropertyView,
): NamedListSetReads | undefined {
  const named = isNative() ? createNamedSourceSetReader(store, view) : undefined;
  if (!named) return undefined;
  // The provider reads the sets a type owns in its own way (#15341).
  const isTypeObject = (id: number) => isTypeObjectClass(view ? effectiveListTypeName(store, view, id) : exactTypeName(store.entities, id));
  const units = currentEntityUnits(store, view);
  const reads: NamedListSetReads = {
    getPropertySetsByName: (id, name) => {
      if (!isNative()) return provider.getPropertySetsByName?.(id, name);
      // A deleted parent can still be reached by an inherited condition, and the view keeps its added sets.
      if (view?.isDeleted(id)) return [];
      if (isTypeObject(id)) return undefined;
      named.forElement(id);
      const sets = named.propertySets?.(id, name);
      return sets && propertySetsInFileUnits(units(), id, sets);
    },
  };
  if (!view) reads.getQuantitySetsByName = (id, name) => {
    if (!isNative()) return provider.getQuantitySetsByName?.(id, name);
    if (isTypeObject(id)) return undefined;
    named.forElement(id);
    const sets = named.quantitySets?.(id, name);
    return sets && quantitySetsInFileUnits(units(), id, sets);
  };
  return reads;
}
