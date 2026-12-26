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
import { roomSymbolicSource, type RoomSymbolicSource } from './room-symbolic-source';

/** A file without a unit assignment is read in SI, also by its owner. Naming the metre keeps it apart from one we know nothing about. */
const NONE_DECLARED: SlotUnits = { LENGTHUNIT: { symbol: 'm', siScale: 1 } };

/** `stated`: the units a shared room gave a model, where none means that they are not known. */
function unitTable(units: ProjectUnits, stated = false): SlotUnits {
  const table: SlotUnits = {};
  for (const type of measureUnitTypes()) {
    const unit = units.resolvedForUnitType(type);
    if (unit) table[type] = { ...unit };
    else if (units.isUnreadable(type)) table[type] = null;
  }
  if (Object.values(table).some(Boolean)) return table;
  // An assignment that is broken, or that names money only, is not a missing one: nothing is known then.
  return !stated && Object.keys(table).length === 0 && !units.monetary() ? NONE_DECLARED : {};
}

/**
 * A quantity's number in the unit of its file, as the room holds it: 3 m is 3000 in a millimetre file. `null` when it
 * has a unit of its own and one of the two is not known: the bare number would pass for the file's unit.
 */
export function inUnitOfFile(quantity: Quantity, units: SlotUnits | undefined): number | null {
  const { value, explicitUnitSiScale, explicitUnitUnresolved } = quantity, kind = QUANTITY_TYPE_UNIT[quantity.type];
  if (explicitUnitSiScale === undefined && !explicitUnitUnresolved) return value;
  // A count or a plain number has no unit in the file to be converted into.
  const target = kind && units?.[kind.unitType];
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
  if (declared) return unitTable(declared, true);
  if (store.schemaVersion === 'IFC5' || !store.source?.length) return undefined;
  // @raw-entity-enumeration-ok the units of the file as shared, whose edits are already written into its records
  const projects = store.entityIndex.byType.get('IFCPROJECT') ?? [];
  const tables = projects.map((id) => unitTable(extractProjectUnits(store.source, store.entityIndex, id)));
  const same = tables.every((table) => JSON.stringify(table) === JSON.stringify(tables[0]));
  return same ? tables[0] ?? {} : {};
}

const seededInFileUnits = new WeakSet<IfcDataStore>();

/** Whether this rebuilt model's room has every quantity in the unit of the file, and not in a unit of its own. */
export const holdsFileUnits = (roomStore: IfcDataStore): boolean => seededInFileUnits.has(roomStore);

/**
 * How a quantity of the file stands in this rebuilt model's room, `null` when it was left out there. A version that did
 * not name the units sent each number as it is in the file, whatever its own unit.
 */
export const quantityInRoom = (roomStore: IfcDataStore, quantity: Quantity, units: SlotUnits | undefined): number | null =>
  seededInFileUnits.has(roomStore) ? inUnitOfFile(quantity, units) : quantity.value;

const ownUnitTypes = new WeakMap<IfcDataStore, ReadonlySet<string>>();

/** The unit types of which some shared quantity has a unit of its own, so that its number is not in the unit of the file. */
function typesWithOwnUnit({ dataStore, structuredQuantities }: RoomSymbolicSource, units: SlotUnits): ReadonlySet<string> {
  const known = ownUnitTypes.get(dataStore);
  if (known) return known;
  const types = new Set<string>();
  for (const id of structuredQuantities.keys()) for (const { quantities } of dataStore.getQuantities(id)) for (const quantity of quantities) {
    const kind = QUANTITY_TYPE_UNIT[quantity.type];
    if (kind && inUnitOfFile(quantity, units) !== quantity.value) types.add(kind.unitType);
  }
  ownUnitTypes.set(dataStore, types);
  return types;
}

/**
 * What the file in the room says of the units of a room that does not name them. Such a room holds a quantity with a
 * unit of its own as the bare number, with nothing to tell it from the others: no unit is claimed for its type then.
 */
function unitsByFile(source: RoomSymbolicSource): SlotUnits | undefined {
  const units = roomUnitsOf(source.dataStore);
  return units && { ...units, ...Object.fromEntries([...typesWithOwnUnit(source, units)].map((type) => [type, null])) };
}

/**
 * Give a rebuilt model its file's units. A room that does not name them may still hold the file; otherwise they are
 * not known, and its numbers are shown without a unit. A model that was IFCX to begin with is SI and stays so.
 * Its length scale is stated too: the rebuilt records are IFCX, and would say metres (#14943). The unit the file names
 * counts over the scale that came with its georeference, which a room need not have.
 */
export function applyRoomUnits(store: IfcDataStore, slot: ModelSlot): void {
  const source = roomSymbolicSource(store);
  const units = slot.units ?? (source && unitsByFile(source));
  if (!units && slot.schemaVersion === 'IFC5') return;
  if (slot.units) seededInFileUnits.add(store);
  declareProjectUnits(store.entityIndex, new Map(Object.entries(units ?? {})));
  const length = units?.LENGTHUNIT;
  if (length) store.lengthUnitScale = length.siScale;
  if (store.lengthUnitScale) declareLengthUnitScale(store.entityIndex, store.lengthUnitScale, length ? 'declared' : 'default');
}
