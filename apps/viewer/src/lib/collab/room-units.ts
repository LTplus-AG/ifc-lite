/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The file's units on their way through a shared room (#14923): read when sharing, declared for the rebuilt model. */
import type { ModelSlot, SlotUnits } from '@ifc-lite/collab';
import {
  declareLengthUnitScale, declareProjectUnits, declaredProjectUnits, extractProjectUnits, measureUnitTypes, type IfcDataStore, type ProjectUnits,
} from '@ifc-lite/parser';
import type { Quantity } from '@ifc-lite/data';
import { QUANTITY_TYPE_UNIT } from '@/lib/units/display';
import { roomSymbolicSource } from './room-symbolic-source';

/** A file without a unit assignment is read in SI, also by its owner. Naming the metre keeps it apart from one we know nothing about. */
const NONE_DECLARED: SlotUnits = { LENGTHUNIT: { symbol: 'm', siScale: 1 } };

function unitTable(units: ProjectUnits): SlotUnits {
  const table: SlotUnits = {};
  for (const type of measureUnitTypes()) {
    const unit = units.resolvedForUnitType(type);
    if (unit) table[type] = { ...unit };
    else if (units.isUnreadable(type)) table[type] = null;
  }
  if (Object.values(table).some(Boolean)) return table;
  // An assignment that is broken, or that names money only, is not a missing one: nothing is known then.
  return Object.keys(table).length === 0 && !units.monetary() ? NONE_DECLARED : {};
}

/**
 * A quantity's number in the unit of its file, as the room holds it: 3 m is 3000 in a millimetre file. `null` when it
 * has a unit of its own and one of the two is not known. The bare number would then pass for the file's unit.
 */
export function inUnitOfFile(quantity: Quantity, units: SlotUnits | undefined): number | null {
  const { value, explicitUnitSiScale, explicitUnitUnresolved } = quantity, kind = QUANTITY_TYPE_UNIT[quantity.type];
  if (!kind || (explicitUnitSiScale === undefined && !explicitUnitUnresolved)) return value;
  const target = units?.[kind.unitType];
  if (explicitUnitUnresolved || !target) return null;
  const factor = explicitUnitSiScale! / target.siScale;
  // Twelve significant figures: converting must not turn 3 into 3.0000000000000004.
  return Math.abs(factor - 1) < 1e-12 ? value : Number((value * factor).toPrecision(12));
}

/**
 * The units a model's file declares. None at all when it has several projects that differ: with one kind left out,
 * its areas would still be worked out from the length unit. Undefined when the model has no STEP records to say.
 */
export function roomUnitsOf(store: IfcDataStore): SlotUnits | undefined {
  const declared = declaredProjectUnits(store.entityIndex);
  if (declared) return unitTable(declared);
  if (store.schemaVersion === 'IFC5' || !store.source?.length) return undefined;
  // @raw-entity-enumeration-ok the units of the file as shared, whose edits are already written into its records
  const projects = store.entityIndex.byType.get('IFCPROJECT') ?? [];
  const tables = projects.map((id) => unitTable(extractProjectUnits(store.source, store.entityIndex, id)));
  const same = tables.every((table) => JSON.stringify(table) === JSON.stringify(tables[0]));
  return same ? tables[0] ?? {} : {};
}

const seededInFileUnits = new WeakSet<IfcDataStore>();

/**
 * How a quantity of the file stands in this rebuilt model's room, `null` when it was left out there. A version that did
 * not name the units sent each number as it is in the file, whatever its own unit.
 */
export const quantityInRoom = (roomStore: IfcDataStore, quantity: Quantity, units: SlotUnits | undefined): number | null =>
  seededInFileUnits.has(roomStore) ? inUnitOfFile(quantity, units) : quantity.value;

/**
 * Give a rebuilt model its file's units. A room that does not name them may still hold the file; otherwise they are
 * not known, and its numbers are shown without a unit. A model that was IFCX to begin with is SI and stays so.
 * Its length scale is stated too: the rebuilt records are IFCX, and would say metres (#14943). The unit the file names
 * counts over the scale that came with its georeference, which a room need not have.
 */
export function applyRoomUnits(store: IfcDataStore, slot: ModelSlot): void {
  const file = roomSymbolicSource(store)?.dataStore;
  const units = slot.units ?? (file && roomUnitsOf(file));
  if (!units && slot.schemaVersion === 'IFC5') return;
  if (slot.units) seededInFileUnits.add(store);
  declareProjectUnits(store.entityIndex, new Map(Object.entries(units ?? {})));
  const length = units?.LENGTHUNIT;
  if (length) store.lengthUnitScale = length.siScale;
  if (store.lengthUnitScale) declareLengthUnitScale(store.entityIndex, store.lengthUnitScale, length ? 'declared' : 'default');
}
