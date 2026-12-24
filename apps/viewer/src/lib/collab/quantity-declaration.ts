/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What a quantity measures, on its way into a shared room and back (#14866). */
import type { QuantityDeclaration } from '@ifc-lite/collab';
import { QuantityType, type Quantity } from '@ifc-lite/data';
import { guessQuantityType } from '@ifc-lite/ifcx';
import { alternativesForUnitType } from '@/lib/units/alternatives.js';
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

/** An edit may give its unit by name only. bSDD writes `m2` for `m²`. A name we do not know has no scale. */
export function withNamedUnit(quantity: Quantity): Quantity {
  const { unit, ...bare } = quantity, unitType = QUANTITY_TYPE_UNIT[quantity.type]?.unitType;
  // A count has no unit in IFC, whatever name an edit gave it.
  if (!unit || !unitType || bare.explicitUnit === unit) return bare;
  const symbol = unit.trim().replace(/2$/, '²').replace(/3$/, '³');
  const named = alternativesForUnitType(unitType).find((each) => each.symbol === symbol);
  return named ? { ...bare, explicitUnit: symbol, explicitUnitSiScale: named.scale } : { ...bare, explicitUnitUnresolved: true };
}
