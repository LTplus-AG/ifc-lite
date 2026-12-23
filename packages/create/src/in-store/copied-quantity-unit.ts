/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Property, Quantity } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { findFileUnit, getAttributeNamesAcrossSchemas, measureUnit, readFileUnits, standardUnit, unitNameStatesScale, type IfcDataStore } from '@ifc-lite/parser';
import { refId } from './host-geometry-frame.js';
import { readFileRecord } from './step-record-attrs.js';

const UNIT_RECORDS = ['IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT', 'IFCCONVERSIONBASEDUNITWITHOFFSET', 'IFCDERIVEDUNIT', 'IFCMONETARYUNIT'];

/** The `Unit` record of the member `name` of the file's set `setName`, as an edit names it (`#30`). */
function memberUnitRecord(
  store: IfcDataStore, view: MutablePropertyView, setIds: readonly number[] | undefined, setName: string, name: string,
): string | undefined {
  for (const setId of setIds ?? []) {
    const set = readFileRecord(store, view, setId);
    const members = set?.attributes[set.type.toUpperCase() === 'IFCELEMENTQUANTITY' ? 5 : 4];
    if (set?.attributes[2] !== setName || !Array.isArray(members)) continue;
    for (const member of members) {
      const id = refId(member);
      const record = id === null ? null : readFileRecord(store, view, id);
      if (record?.attributes[0] !== name) continue;
      const slot = getAttributeNamesAcrossSchemas(record.type).indexOf('Unit');
      const unit = slot < 0 ? null : refId(record.attributes[slot]);
      if (unit !== null) return `#${unit}`;
    }
  }
  return undefined;
}

/**
 * Whether the export finds the file's unit of `siScale` again by `name`. A file
 * can call another size `FOOT`, or two of its units by one name.
 */
function leadsBack(store: IfcDataStore, view: MutablePropertyView, name: string, siScale: number, measure?: string): boolean {
  const kind = measure ? measureUnit(measure) : undefined;
  const unitType = kind?.kind === 'typed' ? kind.unitType : kind?.kind === 'monetary' ? null : undefined;
  if (unitType !== null && standardUnit(name, unitType)) return unitNameStatesScale(name, siScale, unitType);
  // @raw-entity-enumeration-ok unit records of the file, less the deleted ones; `view` supplies their current attributes
  const ids = UNIT_RECORDS.flatMap(type => store.entityIndex.byType.get(type) ?? []).filter(id => !view.isDeleted(id));
  const found = findFileUnit(readFileUnits(store, ids, view), { name, unitType });
  return found !== null && found !== 'ambiguous';
}

/**
 * The unit a copy of `quantity` names (#14672). One the session wrote has it
 * in `unit`, one from the file in `explicitUnit`; left out, the copy would be
 * read in the project's unit. A unit the readers have no symbol for, or whose
 * symbol does not lead back to it, is named by its record. `null` when the
 * session removed the unit.
 */
export function copiedQuantityUnit(
  store: IfcDataStore, view: MutablePropertyView, owner: number, setName: string, quantity: Quantity,
): string | null | undefined {
  if (view.getQuantityMutation(owner, setName, quantity.name)?.unitRemoved) return null;
  const { explicitUnit, explicitUnitSiScale } = quantity;
  // An edit that repeats the symbol of the file's own unit means that unit, so the copy gets it too.
  if (quantity.unit !== undefined && quantity.unit !== explicitUnit) return quantity.unit;
  if (explicitUnit === undefined ? !quantity.explicitUnitUnresolved
    : explicitUnitSiScale === undefined || leadsBack(store, view, explicitUnit, explicitUnitSiScale)) return explicitUnit;
  return memberUnitRecord(store, view, store.onDemandQuantityMap?.get(view.resolveBaseEntityId(owner)), setName, quantity.name) ?? explicitUnit;
}

/** The unit a copy of `property` names, by the same rule: a unit read from the file states its size. */
export function copiedPropertyUnit(
  store: IfcDataStore, view: MutablePropertyView, owner: number, setName: string, property: Property,
): string | undefined {
  const { unit, unitSiScale } = property;
  if (unit === undefined || unitSiScale === undefined || leadsBack(store, view, unit, unitSiScale, property.dataType)) return unit;
  return memberUnitRecord(store, view, store.onDemandPropertyMap?.get(view.resolveBaseEntityId(owner)), setName, property.name) ?? unit;
}
