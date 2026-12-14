/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcSourceBytes } from '@ifc-lite/parser';
import { asSourceBytes } from '@ifc-lite/parser';
import { stepBytesLiteralEnd } from './step-ref-scan.js';

/** ASCII code points for byte-level scanning. */
const HASH = 0x23;  // '#'
const ZERO = 0x30;  // '0'
const NINE = 0x39;  // '9'
const QUOTE = 0x27; // "'"

// ---------------------------------------------------------------------------
// Byte-level #ID reference extraction
// ---------------------------------------------------------------------------

/**
 * Extract all #ID references from a raw STEP entity byte range.
 *
 * Scans the Uint8Array directly for '#' (0x23) followed by ASCII digits,
 * avoiding TextDecoder string allocation and regex overhead. Each entity
 * is visited at most once, and IDs are parsed inline from bytes.
 *
 * String-literal aware: `#N` inside a STEP `'...'` string (a Name like
 * `'detail #999'`) is TEXT, not a reference. Treating it as an edge would
 * pull unrelated entities into export closures — and, in the demesher's
 * reverse-reference prune, could tombstone a referrer-less entity that a
 * string merely mentions. The `''` escape and a `\S\'` PAGE operand stay
 * inside the literal (#7589), so `'it''s #7'` contributes no reference either.
 *
 * ~4-15x faster than TextDecoder + regex for large closures.
 */
export function extractRefsFromBytes(
  source: Uint8Array,
  byteOffset: number,
  byteLength: number,
  out: number[],
): void {
  const end = byteOffset + byteLength;
  let i = byteOffset;
  while (i < end) {
    const b = source[i];
    if (b === QUOTE) {
      // Skip the string literal by the shared rule (#7589): `''` and a `\S\'`
      // PAGE operand stay inside it. Unterminated: the rest is text.
      const close = stepBytesLiteralEnd(source, i, end);
      i = close === -1 ? end : close;
    } else if (b === 0x2f && source[i + 1] === 0x2a && i + 1 < end) {
      // A `/* ... */` comment is trivia (F4 M-export-b, CORE-8): an apostrophe
      // in one opens no string and a `#` in one is no reference. Unterminated:
      // the rest is comment. The Rust twin is `step_text::ref_spans`.
      i += 2;
      while (i < end && !(source[i] === 0x2a && source[i + 1] === 0x2f)) i++;
      i = Math.min(end, i + 2);
    } else if (b === HASH) {
      i++;
      // Check if followed by at least one digit
      if (i < end && source[i] >= ZERO && source[i] <= NINE) {
        let id = source[i] - ZERO;
        i++;
        while (i < end && source[i] >= ZERO && source[i] <= NINE) {
          id = id * 10 + (source[i] - ZERO);
          i++;
        }
        out.push(id);
      }
    } else {
      i++;
    }
  }
}

/**
 * Collect the `#ID` references inside one entity's byte range (fresh array
 * per call). Exported for consumers that need per-entity edges — e.g. the
 * demesher's reverse-reference prune — rather than a transitive closure.
 */
export function collectRefsInByteRange(
  source: Uint8Array | IfcSourceBytes,
  byteOffset: number,
  byteLength: number,
): number[] {
  const out: number[] = [];
  const span = asSourceBytes(source).slice(byteOffset, byteOffset + byteLength);
  extractRefsFromBytes(span, 0, span.length, out);
  return out;
}
