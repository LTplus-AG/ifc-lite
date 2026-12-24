/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PropertyValue } from './property-table.js';
import { PropertyValueType } from './types.js';

/**
 * INTEGER digits a double cannot hold (`'1234567890123456789'`). A property
 * value or copied record carries such an integer as text, and every writer
 * writes the text as it stands. `null` for anything else.
 */
export function largeIntegerDigits(value: unknown): string | null {
  return typeof value === 'string' && /^[+-]?\d+$/.test(value) && !Number.isSafeInteger(Number(value)) ? value : null;
}

const INTEGER_VALUE_TYPES = new Set(['IFCINTEGER', 'IFCPOSITIVEINTEGER', 'IFCTIMESTAMP', 'IFCCOUNTMEASURE', 'IFCNUMERICMEASURE']);

/** Whether `type` is an `IfcValue` member based on INTEGER or NUMBER. The others hold a REAL, which is a double. */
export function holdsInteger(type: string): boolean {
  return INTEGER_VALUE_TYPES.has(type.toUpperCase());
}

/**
 * A property's value for a sum, a sort or a chart: an integer held as its
 * digits becomes the nearest number, as every total is a number. Any other
 * value stays as it is, also a label that holds only digits.
 */
export function roundedPropertyValue({ type, value }: { type: PropertyValueType; value: PropertyValue }): PropertyValue {
  // An IfcNumericMeasure reads as Real, and may hold such digits too.
  const numeric = type === PropertyValueType.Integer || type === PropertyValueType.Real;
  return numeric && largeIntegerDigits(value) !== null ? Number(value) : value;
}
