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
  /** The value in SI with its dimension, as in the fingerprint: decides whether the field changed. */
  compared: unknown;
  /** Whether it is compared as 0, as 1e-17 is. */
  zero: boolean;
  /** The measure of a property as the file writes it, such as IFCREAL. */
  dataType?: string;
  /** Set for a range, a list and the like, not for a single value. */
  structure?: string;
  /** The unit of `value`, its own or that of the project. */
  unit?: string;
}

/** The number as the file has it. One in a unit that cannot be read is compared together with that unit, so it is shown
 *  with it too: 3000 against 3000 would not say what changed (#14926). */
const shownNumber = (value: unknown, compared: unknown): unknown =>
  typeof value === 'number' && typeof compared === 'string' ? compared : value;

export function propertyField(
  group: string, property: ExtractedPropertySets[number]['properties'][number], units: ProjectUnits, store: IfcDataStore,
): ComparedField {
  const { name, value, dataType, unit, structure } = property;
  const scaled = (number: unknown): unknown => scaledPropertyValue(number, dataType, units, property, store);
  const compared = scaled(value);
  return {
    group, name, value: shownNumber(value, compared), compared, dataType, structure,
    zero: JSON.stringify(compared) === JSON.stringify(scaled(0)),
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
function unitBeside(field: ComparedField, other: ComparedField): string {
  return typeof field.value === 'number' && typeof other.value === 'number' && field.unit !== undefined && field.unit !== other.unit ? ` ${field.unit}` : '';
}

export function displayValue(value: unknown): string {
  if (value == null) return '∅';
  if (typeof value === 'number') {
    // Trim float noise so "3.5000001" vs "3.5" doesn't read as different. A small number keeps 4 digits, else it reads 0.
    if (Number.isInteger(value)) return String(value);
    return Math.abs(value) < 0.1 ? String(Number(value.toPrecision(4))) : value.toFixed(4).replace(/\.?0+$/, '');
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
}

/** As the fingerprint sees them: 2 and '2' are not the same, and neither are 1.2e-5 and 2.4e-5. */
export const sameCompared = (a: ComparedField, b: ComparedField): boolean =>
  Object.is(a.compared, b.compared) || JSON.stringify(a.compared ?? null) === JSON.stringify(b.compared ?? null);

const siText = ({ compared }: ComparedField): string =>
  String(typeof compared === 'object' && compared !== null && 'value' in compared ? compared.value : compared);

/**
 * The two sides of a changed field, never with the same text. The first way of writing them that tells them apart counts:
 * short, with all digits (1.00001 km against 1.00002 km), with the measure (IFCREAL against IFCMASSMEASURE), with the
 * kind (a range that became a single value), with the value in SI (one unit name with two sizes), and at last just as
 * they are compared.
 */
export function changedTexts(a: ComparedField, b: ComparedField, short: (field: ComparedField) => string): [string, string] {
  const all = (field: ComparedField) => (typeof field.value === 'number' ? String(field.value) : short(field));
  const ways: Array<(field: ComparedField, other: ComparedField) => string> = [
    (field, other) => short(field) + unitBeside(field, other),
    (field, other) => all(field) + unitBeside(field, other),
    (field) => (field.dataType ? `${all(field)} (${field.dataType})` : all(field)),
    (field) => (field.structure ? `${all(field)} (${field.structure === 'bounded' ? 'range' : field.structure})` : all(field)),
    (field) => `${all(field)} (SI: ${siText(field)})`,
    (field) => `${all(field)} (${JSON.stringify(field.compared ?? null)})`,
  ];
  let texts: [string, string] = ['', ''];
  for (const way of ways) {
    texts = [way(a, b), way(b, a)];
    if (texts[0] !== texts[1]) break;
  }
  return texts;
}
