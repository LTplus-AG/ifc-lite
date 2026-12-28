/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Low-level UTF-8 decoding and single-line AGS 4 CSV field tokenization.
 */

import { Ags4Error, type Ags4Limits } from './types.js';

/** Decode UTF-8 text/bytes, strip optional BOM, and enforce `maxBytes`. */
export function decodeAgs4Input(
  input: string | Uint8Array,
  limits: Ags4Limits,
): { text: string; byteLength: number } {
  if (typeof input === 'string') {
    const byteLength = new TextEncoder().encode(input).byteLength;
    if (byteLength > limits.maxBytes) {
      throw new Ags4Error(
        'LIMIT_EXCEEDED',
        `AGS 4 input size (${byteLength} bytes) exceeds limit of ${limits.maxBytes} bytes`,
      );
    }
    const text = input.startsWith('\uFEFF') ? input.slice(1) : input;
    return { text, byteLength };
  }

  const byteLength = input.byteLength;
  if (byteLength > limits.maxBytes) {
    throw new Ags4Error(
      'LIMIT_EXCEEDED',
      `AGS 4 input size (${byteLength} bytes) exceeds limit of ${limits.maxBytes} bytes`,
    );
  }
  const view = typeof SharedArrayBuffer !== 'undefined' && input.buffer instanceof SharedArrayBuffer
    ? new Uint8Array(input)
    : input;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(view);
  } catch (err) {
    throw new Ags4Error(
      'INVALID_ENCODING',
      `AGS 4 input is not valid UTF-8: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (text.startsWith('\uFEFF')) text = text.slice(1);
  return { text, byteLength };
}

/**
 * Parse a single non-empty AGS 4 CSV line of double-quoted fields separated by commas.
 */
export function parseAgs4Line(line: string, lineNumber: number, limits: Ags4Limits): string[] {
  const fields: string[] = [];
  const len = line.length;
  let pos = 0;

  while (pos < len) {
    if (line[pos] !== '"') {
      throw new Ags4Error(
        'INVALID_SYNTAX',
        `Line ${lineNumber}: expected '"' to start field ${fields.length + 1}`,
        { line: lineNumber },
      );
    }
    pos += 1;
    let value = '';
    let closed = false;

    while (pos < len) {
      const ch = line[pos];
      if (ch === '"') {
        if (pos + 1 < len && line[pos + 1] === '"') {
          value += '"';
          pos += 2;
        } else {
          closed = true;
          pos += 1;
          break;
        }
      } else {
        value += ch;
        pos += 1;
      }
      if (value.length > limits.maxFieldLength) {
        throw new Ags4Error(
          'LIMIT_EXCEEDED',
          `Line ${lineNumber}: field ${fields.length + 1} exceeds maximum length of ${limits.maxFieldLength} characters`,
          { line: lineNumber },
        );
      }
    }

    if (!closed) {
      throw new Ags4Error(
        'INVALID_SYNTAX',
        `Line ${lineNumber}: unclosed double quote in field ${fields.length + 1}`,
        { line: lineNumber },
      );
    }

    fields.push(value);
    if (fields.length > limits.maxColumnsPerGroup + 1) {
      throw new Ags4Error(
        'LIMIT_EXCEEDED',
        `Line ${lineNumber}: column count exceeds limit of ${limits.maxColumnsPerGroup} columns per group`,
        { line: lineNumber },
      );
    }

    if (pos < len) {
      if (line[pos] !== ',') {
        throw new Ags4Error(
          'INVALID_SYNTAX',
          `Line ${lineNumber}: expected ',' after field ${fields.length} (got '${line[pos]}')`,
          { line: lineNumber },
        );
      }
      pos += 1;
      if (pos === len) {
        throw new Ags4Error(
          'INVALID_SYNTAX',
          `Line ${lineNumber}: trailing comma with missing field`,
          { line: lineNumber },
        );
      }
    }
  }

  return fields;
}
