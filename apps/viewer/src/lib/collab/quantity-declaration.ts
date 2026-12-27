/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What a quantity measures, on its way into a shared room and back (#14866). */
import type { QuantityDeclaration } from '@ifc-lite/collab';
import { QuantityType, type Quantity } from '@ifc-lite/data';
import { guessQuantityType } from '@ifc-lite/ifcx';
import { findFileUnit, readFileUnits, standardUnit, type FileUnit, type IfcDataStore } from '@ifc-lite/parser';
import { QUANTITY_TYPE_UNIT } from '@/lib/units/display.js';

const CLASSES: Record<QuantityType, string> = {
  [QuantityType.Length]: 'IfcQuantityLength',
  [QuantityType.Area]: 'IfcQuantityArea',
  [QuantityType.Volume]: 'IfcQuantityVolume',
  [QuantityType.Count]: 'IfcQuantityCount',
  [QuantityType.Weight]: 'IfcQuantityWeight',
  [QuantityType.Time]: 'IfcQuantityTime',
  [QuantityType.Number]: 'IfcQuantityNumber',
};
const TYPES = new Map(Object.entries(CLASSES).map(([type, name]) => [name, Number(type) as QuantityType]));

/** What to note for a quantity of the model. No `unit`: it is in the unit of its file. */
export function declarationOf({ type, explicitUnit, explicitUnitSiScale, explicitUnitUnresolved }: Quantity): QuantityDeclaration {
  const declaration = { type: CLASSES[type] ?? null };
  if (explicitUnitUnresolved) return { ...declaration, unit: null };
  return explicitUnitSiScale === undefined ? declaration
    : { ...declaration, unit: explicitUnit === undefined ? null : { symbol: explicitUnit, siScale: explicitUnitSiScale } };
}

/**
 * What to note beside the number when a file is shared, or nothing: most quantities are in the unit of their file and
 * of the type that a rebuild takes from the name. `converted`: the number is given in the unit of the file.
 */
export function declarationForSeed(set: string, quantity: Quantity, converted: boolean): QuantityDeclaration | undefined {
  const { name, type, value } = quantity;
  if (!converted) return declarationOf(quantity);
  return guessQuantityType(name, set) === type ? undefined : declarationOf({ name, type, value });
}

/** The quantity as the room declares it, or null when its type cannot be read. */
export function declaredAs(quantity: Pick<Quantity, 'name' | 'value'>, { type: name, unit }: QuantityDeclaration): Quantity | null {
  const type = TYPES.get(name ?? ''), bare = { name: quantity.name, value: quantity.value };
  if (type === undefined) return null;
  if (unit === undefined) return { ...bare, type };
  return unit ? { ...bare, type, explicitUnit: unit.symbol, explicitUnitSiScale: unit.siScale } : { ...bare, type, explicitUnitUnresolved: true };
}

const NAMED_UNITS = ['IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT', 'IFCCONVERSIONBASEDUNITWITHOFFSET'];

/** The units of a file that the name of a unit can stand for. */
export function namedUnitsOf(file: IfcDataStore): FileUnit[] {
  // @raw-entity-enumeration-ok the units of the file as shared, which the room does not edit
  return readFileUnits(file, NAMED_UNITS.flatMap((type) => file.entityIndex.byType.get(type) ?? []));
}

/** The SI factor of the unit a name stands for, by the rule of the STEP export (#14672): a standard unit, or one of the file. */
export function scaleOfNamedUnit(name: string, type: QuantityType, fileUnits: readonly FileUnit[]): number | undefined {
  const unitType = QUANTITY_TYPE_UNIT[type]?.unitType;
  if (!unitType) return undefined;
  const found = findFileUnit(fileUnits, { name, unitType });
  return found === 'ambiguous' ? undefined : (found ?? standardUnit(name, unitType))?.siScale;
}

/** An edit may give its unit by name only. `siScale`: the size recorded with the name, if any. A name we do not know has no scale. */
export function withNamedUnit(quantity: Quantity, fileUnits: readonly FileUnit[], siScale?: number): Quantity {
  const { unit, ...bare } = quantity;
  // A count has no unit in IFC, whatever name an edit gave it.
  if (!unit || !QUANTITY_TYPE_UNIT[quantity.type]?.unitType || bare.explicitUnit === unit) return bare;
  const scale = siScale ?? scaleOfNamedUnit(unit, quantity.type, fileUnits);
  return scale === undefined ? { ...bare, explicitUnitUnresolved: true } : { ...bare, explicitUnit: unit.trim(), explicitUnitSiScale: scale };
}
