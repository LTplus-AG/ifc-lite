/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A property or quantity in the details of a change. It is compared in SI, as the fingerprint compares it
 * (`buildDataInput.ts`), and shown as the file has it. So 20 °C against 293.15 K is no row, and 2.5 m against 2.5 mm is one.
 */

import { scaledPropertyValue, scaledQuantityValue, type IfcDataStore, type ProjectUnits } from '@ifc-lite/parser';
import { formatQuantityUnit } from '../units/display.js';
import type { compareQuantities, ExtractedPropertySets } from './comparePropertySets.js';

export interface ComparedField {
  group: string;
  name: string;
  /** What is shown: the value as the file has it. */
  value: unknown;
  /** The value in SI with its dimension: decides whether the field changed. */
  compared: unknown;
  /** Whether it is compared as 0, as 1e-17 is. */
  zero: boolean;
  /** The unit of `value`, its own or that of the project. */
  unit?: string;
}

/** The number as the file has it. One in a unit that cannot be read is compared together with that unit, so it is shown
 *  with it too: 3000 against 3000 would not say what changed (#14926). */
const shownNumber = (value: unknown, compared: unknown): unknown =>
  typeof value === 'number' && typeof compared === 'string' ? compared : value;

/** A number with a unit is compared as an object with its dimension. */
const inText = (compared: unknown): unknown => (typeof compared === 'object' && compared !== null ? JSON.stringify(compared) : compared);

export function propertyField(
  group: string, property: ExtractedPropertySets[number]['properties'][number], units: ProjectUnits, store: IfcDataStore,
): ComparedField {
  const { name, value, dataType, unit } = property;
  const scaled = (number: unknown): unknown => scaledPropertyValue(number, dataType, units, property, store);
  const compared = scaled(value);
  return {
    group, name, value: shownNumber(value, compared),
    compared: inText(compared), zero: inText(compared) === inText(scaled(0)),
    unit: unit ?? (dataType ? units.unitForMeasure(dataType)?.symbol : undefined),
  };
}

export function quantityField(group: string, quantity: ReturnType<typeof compareQuantities>[number]['quantities'][number], units: ProjectUnits): ComparedField {
  const compared = scaledQuantityValue(quantity, units);
  return {
    group, name: quantity.name, value: shownNumber(quantity.value, compared), compared,
    zero: compared === scaledQuantityValue({ ...quantity, value: 0 }, units),
    unit: quantity.explicitUnit ?? formatQuantityUnit(quantity.type, units) ?? undefined,
  };
}

/** The unit to show after the value of `field`, where the other side has another one. */
export function unitBeside(field: ComparedField, other: ComparedField): string {
  return typeof field.value === 'number' && typeof other.value === 'number' && field.unit !== undefined && field.unit !== other.unit ? ` ${field.unit}` : '';
}
