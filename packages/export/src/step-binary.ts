/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcAttributeValue } from '@ifc-lite/parser';

/**
 * ISO 10303-21 STEP BINARY literal formatting.
 *
 * A STEP BINARY literal is double-quoted uppercase hex whose first digit is
 * the unused-bit count (`0`–`3`), e.g. `"0FF"` or `"0"`. Accept either raw
 * hex (`0FF`) or a balanced double-quoted literal (`"0FF"`), never unbalanced
 * quotes (`"0FF`, `0FF"`), and emit the canonical uppercase `"<HEX>"` token.
 */
const STEP_BINARY_RE = /^\s*(?:"([0-3][0-9A-F]*)"|([0-3][0-9A-F]*))\s*$/i;

/** True when the leading unused-bit digit matches zero padding in the payload. */
function hasZeroPadding(digits: string): boolean {
  const unused = Number.parseInt(digits[0], 16);
  const payload = digits.slice(1);
  if (payload.length === 0) return unused === 0;
  const mask = (0xf << (4 - unused)) & 0xf;
  return (Number.parseInt(payload[0], 16) & mask) === 0;
}

/** Format a valid STEP BINARY value (`0FF` or `"0FF"`) as `"0FF"`, or `null` when invalid. */
export function formatStepBinary(value: string): string | null {
  const match = STEP_BINARY_RE.exec(value);
  if (!match) return null;
  const upper = (match[1] ?? match[2]).toUpperCase();
  return hasZeroPadding(upper) ? `"${upper}"` : null;
}

/** Format the inner literal of a typed `BINARY` marker, throwing on malformed input. */
export function serializeBinaryInner(value: string | number | boolean): string {
  const token = typeof value === 'string' ? formatStepBinary(value) : null;
  if (token === null) throw new Error(`Cannot write ${JSON.stringify(value)} as a STEP BINARY literal`);
  return token;
}

/**
 * Serialize one value in a schema-known BINARY slot of exact nesting `depth`
 * (`0` = scalar BINARY, `1` = 1D list of BINARY, …).
 */
export function serializeBinarySlotValue(
  value: IfcAttributeValue,
  depth: number,
  reject: ((value: unknown) => void) | undefined,
  inList: boolean,
): string {
  if (value === null || value === undefined) {
    if (inList) reject?.(null);
    return '$';
  }
  if (!inList && typeof value === 'string' && value.trim() === '$') {
    return '$';
  }
  if (depth > 0) {
    if (!Array.isArray(value)) {
      reject?.(value);
      return '$';
    }
    const parts: string[] = [];
    for (const v of value) {
      let bad = false;
      const part = serializeBinarySlotValue(v, depth - 1, (x) => { bad = true; reject?.(x); }, true);
      if (bad) return '$';
      parts.push(part);
    }
    return `(${parts.join(',')})`;
  }
  if (typeof value === 'string') {
    const binary = formatStepBinary(value);
    if (binary !== null) return binary;
    reject?.(value);
    return '$';
  }
  if (typeof value === 'object' && !Array.isArray(value) && 'literal' in value) {
    reject?.(value.literal);
    return '$';
  }
  if (typeof value === 'object' && !Array.isArray(value) && 'real' in value) {
    reject?.(value.real);
    return '$';
  }
  reject?.(value);
  return '$';
}
