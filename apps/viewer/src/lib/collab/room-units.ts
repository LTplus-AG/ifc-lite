/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The file's units on their way through a shared room (#14923): read when sharing, declared for the rebuilt model. */
import type { ModelSlot, SlotUnits } from '@ifc-lite/collab';
import {
  declareProjectUnits, declaredProjectUnits, extractProjectUnits, measureUnitTypes, type IfcDataStore, type ProjectUnits,
} from '@ifc-lite/parser';
import { roomSymbolicSource } from './room-symbolic-source';

/** A file without any unit is read in SI, also by its owner. Naming the metre keeps it apart from one we know nothing about. */
const NONE_DECLARED: SlotUnits = { LENGTHUNIT: { symbol: 'm', siScale: 1 } };

function unitTable(units: ProjectUnits): SlotUnits {
  if (units.declaredCount === 0) return NONE_DECLARED;
  const table: SlotUnits = {};
  for (const type of measureUnitTypes()) {
    const unit = units.resolvedForUnitType(type);
    if (unit) table[type] = { ...unit };
  }
  return table;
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

/**
 * Give a rebuilt model its file's units. A room that does not name them may still hold the file; otherwise they are
 * not known, and its numbers are shown without a unit. A model that was IFCX to begin with is SI and stays so.
 */
export function applyRoomUnits(store: IfcDataStore, slot: ModelSlot): void {
  const file = roomSymbolicSource(store)?.dataStore;
  const units = slot.units ?? (file && roomUnitsOf(file));
  if (!units && slot.schemaVersion === 'IFC5') return;
  declareProjectUnits(store.entityIndex, new Map(Object.entries(units ?? {})));
}
