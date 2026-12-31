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

export type NumberFault = 'no-point' | 'no-digit-before-point' | 'lower-case-e';

export interface OddNumber extends SourceSpan { id: number; fault: NumberFault }

const QUOTE = 39, DOUBLE_QUOTE = 34, HASH = 35, STAR = 42, PLUS = 43, MINUS = 45, POINT = 46, SLASH = 47, UNDERSCORE = 95, UPPER_E = 69, LOWER_E = 101;
const isDigit = (b: number): boolean => b >= 48 && b <= 57;
const isLetter = (b: number): boolean => (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || b === UNDERSCORE;

/** The verified parser accepted these records, so every literal, comment and number in them is closed and complete. */
export function oddNumbers(source: Uint8Array, rows: readonly RecordRow[]): { total: number; first?: OddNumber } {
  let total = 0;
  let first: OddNumber | undefined;
  for (const { id, keyword, record } of rows) {
    const { end } = record;
    let i = keyword.end;
    const digits = () => { const from = i; while (i < end && isDigit(source[i])) i++; return i > from; };
    while (i < end) {
      const b = source[i], start = i;
      if (b === QUOTE || b === DOUBLE_QUOTE) {
        // A doubled apostrophe closes one literal and opens the next.
        i++;
        while (i < end && source[i] !== b) i++;
        i++;
      } else if (b === SLASH && source[i + 1] === STAR) {
        i += 2;
        while (i < end && !(source[i] === STAR && source[i + 1] === SLASH)) i++;
        i += 2;
      } else if (b === HASH) {
        i++;
        digits();
      } else if (isLetter(b) || (b === POINT && isLetter(source[i + 1]))) {
        // A keyword of a typed value, or an enumeration item with its opening point.
        i++;
        while (i < end && (isLetter(source[i]) || isDigit(source[i]))) i++;
        if (b === POINT) i++;
      } else if (isDigit(b) || b === PLUS || b === MINUS || b === POINT) {
        if (b === PLUS || b === MINUS) i++;
        const whole = digits(), point = source[i] === POINT;
        if (point) { i++; digits(); }
        const e = source[i], exponent = i < end && (e === UPPER_E || e === LOWER_E);
        if (exponent) {
          i++;
          if (source[i] === PLUS || source[i] === MINUS) i++;
          digits();
        }
        const fault: NumberFault | undefined = !whole ? 'no-digit-before-point' : exponent && !point ? 'no-point' : exponent && e === LOWER_E ? 'lower-case-e' : undefined;
        if (fault) {
          total++;
          first ??= { id, start, end: i, fault };
        }
      } else i++;
    }
  }
  return { total, ...(first ? { first } : {}) };
}
