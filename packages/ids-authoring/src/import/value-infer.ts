/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The value constraint a column of example values implies (ported from the
 * IDS Composer's value analyzer). Rows naming the same property collapse
 * into one requirement; their values decide its constraint:
 *
 * - one distinct value: that value, as written (`007` stays `007`);
 * - all numbers, for a numeric data type: the range they span (with no data
 *   type, only plain numbers count: `01`, `02` are codes, not a range);
 * - up to `MAX_ENUM` distinct texts: an enumeration;
 * - more texts sharing one shape of letter and digit runs (`EI30`, `EI120`, …): a pattern;
 * - otherwise none, with a note.
 */

import type { ConstraintDraft } from '../ops/types.js';

export const MAX_ENUM = 10;

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
/** A number as a person writes a quantity: no leading zero before another digit. */
export const isPlainNumber = (v: string): boolean => NUMBER.test(v) && !/^[+-]?0\d/.test(v);

/** A number that is a finite double (`1e400` is not). */
const isNumber = (v: string): boolean => NUMBER.test(v) && Number.isFinite(Number(v));

const COMMA_NUMBER = /^[+-]?\d+,\d+$/;
/** A comma that must be a decimal: three digits after it may be a thousands group (`1,000`), unless before it is 0 (`0,180`). */
const DECIMAL_COMMA = /^[+-]?(0,\d+|\d+,(\d{1,2}|\d{4,}))$/;

export type InferredValue = { value: ConstraintDraft } | { value?: undefined; reason: string };

/** Distinct values in first-seen order. */
function distinct(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/** `EI30` and `EI120` → `AN`: letter and digit runs, the shape all values must share for a pattern. */
function shape(v: string): string {
  return v.replace(/[A-Za-z]+/g, 'A').replace(/[0-9]+/g, 'N');
}

/** XSD regex: escape only its metacharacters (`\$` is not a legal XSD escape). */
function shapeRegex(s: string): string {
  return s.replace(/[.\\?*+(){}|[\]^-]/g, '\\$&').replace(/N/g, '[0-9]+').replace(/A/g, '[A-Za-z]+');
}

/**
 * `numeric`: whether the data type is numeric; unknown when absent. A numeric type
 * also reads a decimal comma (`0,25`). `listed`: the values were listed one by one,
 * so numbers are those values, not the ends of a range.
 */
export function inferValue(values: readonly string[], numeric?: boolean, listed = false): InferredValue {
  const trimmed = values.map((v) => v.trim());
  // One unambiguous decimal comma decides for all the values (`0,180` and `1,180`).
  const commaDecimal = numeric === true && trimmed.some((v) => DECIMAL_COMMA.test(v));
  const decimal = (v: string): string => (commaDecimal && COMMA_NUMBER.test(v) ? v.replace(',', '.') : v);
  const unique = distinct(trimmed.map(decimal).filter((v) => v !== ''));
  if (unique.length === 0) return { reason: 'no values' };
  const odd = numeric ? unique.find((v) => !isNumber(v)) : undefined;
  if (odd !== undefined) return { reason: `"${odd}" is not a number, as the data type needs` };
  if (unique.length === 1) {
    return { value: { kind: 'equals', value: unique[0] } };
  }
  if (numeric !== false && unique.every((v) => isNumber(v) && (numeric || isPlainNumber(v)))) {
    const nums = unique.map(Number);
    if (listed && nums.length <= MAX_ENUM) return { value: { kind: 'oneOf', values: nums } };
    return { value: { kind: 'range', min: Math.min(...nums), max: Math.max(...nums) } };
  }
  if (unique.length <= MAX_ENUM) return { value: { kind: 'oneOf', values: unique } };
  const shapes = distinct(unique.map(shape));
  if (shapes.length === 1 && shapes[0].includes('N')) return { value: { kind: 'pattern', pattern: shapeRegex(shapes[0]) } };
  return { reason: `${unique.length} distinct values with no common shape` };
}
