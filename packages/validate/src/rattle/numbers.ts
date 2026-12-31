/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Numbers that ISO 10303-21 does not allow, but the verified programs of ifc-rattle v0.1.0 and v0.2.0 accept.
 *
 * Table 2 of the standard: REAL = [SIGN] DIGIT {DIGIT} "." {DIGIT} ["E" [SIGN] DIGIT {DIGIT}]. The programs also read
 * `5E-05`, `.5` and `1.e2`. This scan is ordinary TypeScript and not proved, so it never reports a violation. It only
 * keeps a file from passing. It can go when the programs read the grammar of the standard.
 */

import type { RecordRow, SourceSpan } from './protocol.js';
import type { SourceIndex } from './source-index.js';

export type NumberFault = 'no-point' | 'no-digit-before-point' | 'lower-case-e' | 'no-exponent-digit';

export interface OddNumber extends SourceSpan { id: number; fault: NumberFault }

const QUOTE = 39, DOUBLE_QUOTE = 34, HASH = 35, STAR = 42, PLUS = 43, MINUS = 45, POINT = 46, SLASH = 47, BACKSLASH = 92, UNDERSCORE = 95, UPPER_E = 69, UPPER_S = 83, LOWER_E = 101;
const isDigit = (b: number): boolean => b >= 48 && b <= 57;
const isLetter = (b: number): boolean => (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || b === UNDERSCORE;

/** The end of the digits from `from`, or `from` itself when there are none. */
function skipDigits(source: Uint8Array, from: number, end: number): number {
  let i = from;
  while (i < end && isDigit(source[i])) i++;
  return i;
}

/**
 * Whether the byte at `at`, inside a text, is the operand of `\S\`. An apostrophe there belongs to the text: `'\S\' 5'` reads "§ 5".
 * No other valid text has `\S\` right before an apostrophe. This is the byte form of `isStepPageQuoteOperand` in `@ifc-lite/encoding`.
 */
const isPageOperand = (source: Uint8Array, at: number): boolean =>
  source[at - 1] === BACKSLASH && source[at - 2] === UPPER_S && source[at - 3] === BACKSLASH;

/** The verified parser accepted these records, so every literal and comment in them is closed. No byte past the end of a record is read. */
export function oddNumbers(source: Uint8Array, rows: readonly RecordRow[]): { total: number; first?: OddNumber } {
  let total = 0;
  let first: OddNumber | undefined;
  for (const { id, keyword, record } of rows) {
    const { end } = record;
    let i = keyword.end;
    while (i < end) {
      const b = source[i], start = i;
      if (b === QUOTE || b === DOUBLE_QUOTE) {
        // A doubled apostrophe closes one literal and opens the next. A binary holds no backslash, so it has no operand to skip.
        i++;
        while (i < end && (source[i] !== b || isPageOperand(source, i))) i++;
        i++;
      } else if (b === SLASH && i + 1 < end && source[i + 1] === STAR) {
        i += 2;
        while (i + 1 < end && !(source[i] === STAR && source[i + 1] === SLASH)) i++;
        i += 2;
      } else if (b === HASH) {
        i = skipDigits(source, i + 1, end);
      } else if (isLetter(b) || (b === POINT && i + 1 < end && isLetter(source[i + 1]))) {
        // A keyword of a typed value, or an enumeration item with its opening point.
        i++;
        while (i < end && (isLetter(source[i]) || isDigit(source[i]))) i++;
        if (b === POINT) i++;
      } else if (isDigit(b) || b === PLUS || b === MINUS || b === POINT) {
        if (b === PLUS || b === MINUS) i++;
        const whole = skipDigits(source, i, end), noWhole = whole === i;
        i = whole;
        const point = i < end && source[i] === POINT;
        if (point) i = skipDigits(source, i + 1, end);
        const e = i < end ? source[i] : 0, exponent = e === UPPER_E || e === LOWER_E;
        let noPower = false;
        if (exponent) {
          i++;
          if (i < end && (source[i] === PLUS || source[i] === MINUS)) i++;
          const power = skipDigits(source, i, end);
          noPower = power === i;
          i = power;
        }
        const fault: NumberFault | undefined = noWhole ? 'no-digit-before-point' : exponent && !point ? 'no-point'
          : exponent && e === LOWER_E ? 'lower-case-e' : noPower ? 'no-exponent-digit' : undefined;
        if (fault) {
          total++;
          first ??= { id, start, end: i, fault };
        }
      } else i++;
    }
  }
  return { total, ...(first ? { first } : {}) };
}

const NUMBER_FAULT: Record<NumberFault, string> = {
  'no-point': 'has an exponent but no decimal point',
  'no-digit-before-point': 'has no digit before the decimal point',
  'lower-case-e': 'has a lower-case e',
  'no-exponent-digit': 'has no digit in the exponent',
};

/** The programs read these numbers, but ISO 10303-21 does not allow them. Without this, such a file would pass. */
export function openNumbers({ source, rows }: SourceIndex): string | undefined {
  const { total, first } = oddNumbers(source, rows);
  if (!first) return undefined;
  const shown = source.toString('latin1', first.start, Math.min(first.end, first.start + 40));
  return `${total} malformed number${total === 1 ? '' : 's'}, the first in #${first.id} at bytes ${first.start} to ${first.end}: ${shown} ${NUMBER_FAULT[first.fault]}`;
}
