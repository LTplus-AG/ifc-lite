/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Match keys for numbers. A key is the decimal text of the exact value: a double
 * cannot tell integers beyond 2^53 apart, and the wrong element would match
 * with full confidence (#15627).
 */

import { largeIntegerDigits, PropertyValueType } from '@ifc-lite/data';
import { PARSE_INVALID, parseValue } from './csv-parse-value.js';
import type { PropertyValue } from './types.js';

const INTEGER = /^[+-]?\d+$/;
const DECIMAL = /^([+-]?)(\d*)\.?(\d*)(?:[eE]([+-]?\d+))?$/;

type NumberType = PropertyValueType.Real | PropertyValueType.Integer;

export function isNumberType(type: PropertyValueType): type is NumberType {
  return type === PropertyValueType.Real || type === PropertyValueType.Integer;
}

/** The integer that a finite decimal text names, or null if it has a fraction. */
function exactInteger(text: string): bigint | null {
  const match = DECIMAL.exec(text);
  if (!match) return null;
  const [, sign, whole, fraction, exponent] = match;
  const digits = whole + fraction;
  let end = digits.length;
  while (end > 0 && digits[end - 1] === '0') end--;
  if (end === 0) return 0n;
  const zeros = Number(exponent ?? 0) - fraction.length + (digits.length - end);
  if (zeros < 0) return null;
  const value = BigInt(digits.slice(0, end)) * 10n ** BigInt(zeros);
  return sign === '-' ? -value : value;
}

/**
 * The keys of a number the model holds. A double beyond 2^53 has two: its exact
 * value, and the shorter text it is printed as, which a sheet written from the
 * model carries (2^60 prints as 1152921504606847000).
 */
export function storedNumberKeys(value: PropertyValue): string[] {
  const digits = largeIntegerDigits(value);
  if (digits !== null) return [BigInt(digits).toString()];
  const number = Number(value);
  if (!Number.isInteger(number) || Number.isSafeInteger(number)) return [String(number)];
  const exact = BigInt(number).toString();
  const printed = exactInteger(String(number))?.toString() ?? exact;
  return printed === exact ? [exact] : [exact, printed];
}

/**
 * The key of a CSV cell read as a Real or Integer, `PARSE_INVALID` if it is not
 * one, or null if it is a number too large to hold its fraction, which no stored
 * number equals.
 */
export function cellNumberKey(cell: string, type: NumberType): string | null | typeof PARSE_INVALID {
  const text = cell.trim();
  if (INTEGER.test(text)) return BigInt(text).toString();
  const parsed = parseValue(text, type);
  if (parsed === PARSE_INVALID) return PARSE_INVALID;
  const number = Number(parsed);
  if (Math.abs(number) <= Number.MAX_SAFE_INTEGER) return String(number);
  return exactInteger(text)?.toString() ?? null;
}
