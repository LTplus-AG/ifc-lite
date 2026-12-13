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
 *
 * Numbers a cell lists one by one (`listed`) are an enumeration, never a range that admits others. Exact values
 * (`exact`: prohibited, or no row gives a single example) are an enumeration of just those, however many, never a
 * range or pattern.
 */

import { isValidLexicalForXsType } from '@ifc-lite/ids';
import { NUMERIC_BASES, XSD_DOUBLE } from '../gate/values.js';
import type { ConstraintDraft, XsdBase } from '../ops/types.js';
import { BOOLEAN } from './ids-light-schema.js';

const MAX_ENUM = 10;

/** A finite xs:double (`1e400`, `INF` are not). */
const isNumber = (v: string): boolean => XSD_DOUBLE.test(v) && Number.isFinite(Number(v));
/**
 * Whether a number literal's number writes it without loss: no exponent in the output, no integer past 2^53, and
 * at most 15 significant digits, and no underflow to 0 (`1.50`, `1e3`, `-0` do; `1e21`, `1e-400`,
 * `0.10000000000000000001` do not).
 */
function printsBack(v: string): boolean {
  const n = Number(v);
  if (/e/i.test(String(n)) || (Number.isInteger(n) && !Number.isSafeInteger(n))) return false;
  const digits = v.replace(/^[+-]/, '').replace(/e.*$/i, '').replace('.', '').replace(/^0+/, '').replace(/0+$/, '');
  // `1e-400` reads as 0: a literal with a non-zero digit must not.
  return digits.length <= 15 && (n !== 0 || digits === '');
}

/** A number as a person writes a quantity: no leading zero before another digit. */
const isPlainNumber = (v: string): boolean => isNumber(v) && !/^[+-]?0\d/.test(v);

const COMMA_NUMBER = /^[+-]?\d+,\d+$/;
/** A comma that must be a decimal: three digits after it may be a thousands group (`1,000`), unless before it is 0 (`0,180`). */
const DECIMAL_COMMA = /^[+-]?(0,\d+|\d+,(\d{1,2}|\d{4,}))$/;

/** `bad`: a value the type cannot hold, as opposed to values with no constraint to write. */
type InferredValue = { value: ConstraintDraft } | { value?: undefined; reason: string; bad?: true };

/**
 * Values under a boolean type: `TRUE` and `1` are true. One value is a simple value; XSD allows no
 * enumeration on xs:boolean, so both values restrict only a facet that keeps no data type (`kept` false:
 * an attribute or a prohibited property).
 */
export function booleanValues(values: readonly string[], kept: boolean): InferredValue {
  const words = distinct(values.map((v) => BOOLEAN.get(v.trim().toLowerCase()) ?? v.trim()));
  const odd = words.filter((v) => v !== 'true' && v !== 'false');
  if (odd.length > 0) return { reason: `${odd.map((v) => `"${v}"`).join(', ')} ${odd.length === 1 ? 'is' : 'are'} not a boolean`, bad: true };
  if (words.length === 0) return { reason: 'no values' };
  if (words.length === 1) return { value: { kind: 'equals', value: words[0] } };
  return kept ? { reason: 'a boolean allows any of its values' } : { value: { kind: 'oneOf', values: words } };
}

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
 * `base`: the data type's XSD base; unknown when absent. Under a base every literal must read as the
 * IDS audit reads it (`1.5` is no xs:integer); a numeric base also reads a decimal comma (`0,25`).
 * Under `xs:string` (names and codes) numbers are never a range. `listed`: a cell listed the values one by one,
 * so numbers are those values, not the ends of a range. `exact`: these values and no others are meant.
 */
export function inferValue(values: readonly string[], base?: string, listed = false, exact = false): InferredValue {
  const numeric = base !== undefined && NUMERIC_BASES.has(base);
  const typed = base !== undefined && base !== 'xs:string' ? (base as XsdBase) : undefined;
  const withBase = typed ? { base: typed } : {};
  const trimmed = values.map((v) => v.trim());
  // One unambiguous decimal comma decides for all the values (`0,180` and `1,180`); an integer has none.
  const commaDecimal = numeric && base !== 'xs:integer' && trimmed.some((v) => DECIMAL_COMMA.test(v));
  const decimal = (v: string): string => (commaDecimal && COMMA_NUMBER.test(v) ? v.replace(',', '.') : v);
  const unique = distinct(trimmed.map(decimal).filter((v) => v !== ''));
  if (unique.length === 0) return { reason: 'no values' };
  if (typed) {
    const odd = unique.find((v) => (numeric && !isNumber(v)) || !isValidLexicalForXsType(v, typed));
    if (odd !== undefined) {
      return { reason: numeric && !isNumber(odd) ? `"${odd}" is not a number, as the data type needs` : `"${odd}" is not a valid ${typed} literal`, bad: true };
    }
  }
  if (unique.length === 1) {
    return { value: { kind: 'equals', value: unique[0] } };
  }
  if ((numeric || base === undefined) && unique.every((v) => isNumber(v) && (numeric || isPlainNumber(v)))) {
    const nums = unique.map(Number);
    // Under a written type listed numbers keep their literals (`Number` would write `1e+21`, which xs:integer and
    // xs:decimal refuse); without one they are numbers, read as xs:double, unless that would change them.
    if (listed || exact) return { value: { kind: 'oneOf', values: typed || !unique.every(printsBack) ? unique : nums, ...withBase } };
    // A loop, not Math.min(...nums): a spread of very many numbers overflows the call stack.
    const min = nums.reduce((a, b) => Math.min(a, b));
    const max = nums.reduce((a, b) => Math.max(a, b));
    // A range writes its ends as numbers, so only ends whose literals a number prints back.
    const literal = (n: number): string => unique[nums.indexOf(n)];
    if (printsBack(literal(min)) && printsBack(literal(max))) return { value: { kind: 'range', min, max, ...withBase } };
  }
  if (exact || unique.length <= MAX_ENUM) return { value: { kind: 'oneOf', values: unique, ...withBase } };
  const shapes = distinct(unique.map(shape));
  if (shapes.length === 1 && shapes[0].includes('N')) return { value: { kind: 'pattern', pattern: shapeRegex(shapes[0]), ...withBase } };
  return { reason: `${unique.length} distinct values with no common shape` };
}
