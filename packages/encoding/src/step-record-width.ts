/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { stepStringLiteralEnd } from './step-string-end.js';

/**
 * The two bounds on one STEP record, equal to `MAX_STEP_RECORD_ATTRIBUTES` and
 * `MAX_STEP_RECORD_TOKENS` in `ifc_lite_core::limits`, which says why each has
 * the value it has. Change them together: a record one reader builds and the
 * other refuses is an entity with geometry and no properties, or the reverse.
 *
 * Every reader that builds a whole record applies both bounds. A reader that
 * takes single attributes from the bytes and builds no value per token does not:
 * the Rust fast paths for point lists, points, loops and faces, and the STEP
 * rewriters in `@ifc-lite/export`, which carry a record over as text (#14546).
 */
const MAX_STEP_RECORD_ATTRIBUTES = 256;
const MAX_STEP_RECORD_TOKENS = 2 ** 24;

/**
 * Why a STEP record is too wide to build (#13610), or `undefined` when it is
 * not. `text` holds the record and `open` is the index just past the `(` that
 * opens its attributes.
 *
 * Call this before splitting the record. The count is the Rust tokenizer's:
 * every attribute, list member and typed argument is one, and so is every list
 * or typed value that holds others.
 */
export function stepRecordWidthRefusal(text: string, open: number): string | undefined {
  // N values need N - 1 separators, so a shorter record is inside both bounds
  // without a look. That is nearly every record in a file.
  if (text.length - open < MAX_STEP_RECORD_ATTRIBUTES) return undefined;

  let depth = 0;
  let attributes = 0;
  let tokens = 0;
  // Whether the next character that is not trivia starts a value.
  let expectValue = true;
  // Whether we are immediately after an identifier (e.g. `IFCLABEL`) whose
  // opening `(` belongs to that typed value rather than starting a new token.
  let afterTypeName = false;
  for (let i = open; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch <= 0x20) continue;
    if (ch === 0x2f /* / */ && text.charCodeAt(i + 1) === 0x2a /* * */) {
      const close = text.indexOf('*/', i + 2);
      if (close < 0) return undefined;
      i = close + 1;
      continue;
    }
    if (ch === 0x29 /* ) */) {
      if (depth === 0) {
        // Count a trailing empty slot after a top-level comma (e.g. `(1,2,)`).
        if (expectValue && attributes > 0) {
          if (++tokens > MAX_STEP_RECORD_TOKENS) return refusal(MAX_STEP_RECORD_TOKENS, 'values');
          if (++attributes > MAX_STEP_RECORD_ATTRIBUTES) {
            return refusal(MAX_STEP_RECORD_ATTRIBUTES, 'attributes');
          }
        }
        return undefined;
      }
      depth--;
      expectValue = false;
      afterTypeName = false;
      continue;
    }
    if (ch === 0x2c /* , */) {
      afterTypeName = false;
      // An empty slot (`,,`) is still a slot the splitter would build.
      if (!expectValue) { expectValue = true; continue; }
    } else if (!expectValue) {
      // `(` after a type name opens its arguments; the name was counted.
      // Adjacent `()()...` after `)` is NOT a type name and must be counted.
      if (ch === 0x28 /* ( */) {
        if (afterTypeName) { depth++; expectValue = true; afterTypeName = false; continue; }
      } else {
        continue;
      }
    }
    if (++tokens > MAX_STEP_RECORD_TOKENS) return refusal(MAX_STEP_RECORD_TOKENS, 'values');
    if (depth === 0 && ++attributes > MAX_STEP_RECORD_ATTRIBUTES) {
      return refusal(MAX_STEP_RECORD_ATTRIBUTES, 'attributes');
    }
    if (ch === 0x2c) continue;
    if (ch === 0x28) { depth++; expectValue = true; afterTypeName = false; continue; }
    expectValue = false;
    if (ch === 0x27 /* ' */) {
      afterTypeName = false;
      const close = stepStringLiteralEnd(text, i);
      if (close < 0) return undefined;
      i = close - 1;
    } else {
      afterTypeName = true;
    }
  }
  return undefined;
}

function refusal(limit: number, unit: string): string {
  return `record holds more than ${limit} ${unit}, the most one STEP record may hold; refused`;
}
