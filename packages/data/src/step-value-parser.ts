/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Schema-agnostic STEP (ISO 10303-21) value parsing helpers.
 */

import { decodeStepStringLiteral, splitStepTopLevel } from '@ifc-lite/encoding';
import { isCompleteStepNumericLiteral } from './step-numeric-literal.js';
import type { StepValue } from './step-serializers.js';

/**
 * Parse a STEP value from string
 */
export function parseStepValue(str: string): StepValue {
  str = str.trim();

  // Null
  if (str === '$') {
    return null;
  }

  // Derived
  if (str === '*') {
    return '*';
  }

  // Boolean
  if (str === '.T.') {
    return true;
  }
  if (str === '.F.') {
    return false;
  }
  if (str === '.U.') {
    return null; // Unknown/indeterminate
  }

  // Entity reference
  if (str.startsWith('#')) {
    return { ref: parseInt(str.substring(1), 10) };
  }

  // Enum
  if (str.startsWith('.') && str.endsWith('.')) {
    return { enum: str.substring(1, str.length - 1) };
  }

  // String
  if (str.startsWith("'") && str.endsWith("'")) {
    return unescapeStepString(str.substring(1, str.length - 1));
  }

  // List
  if (str.startsWith('(') && str.endsWith(')')) {
    return parseStepList(str);
  }

  // Number: only a whole STEP literal. `parseFloat` reads a prefix, so `1.52.3`
  // (a dropped comma) became `1.52`; a malformed token stays raw (#5193).
  // An overflowing literal (`1.E400`) parses to `Infinity`; like the parser
  // and Rust's typed overflow token (D13) it stays RAW text, never a
  // non-finite number (#7785).
  if (isCompleteStepNumericLiteral(str)) {
    const num = parseFloat(str);
    if (Number.isFinite(num)) return num;
  }

  // Unknown
  return str;
}

/**
 * Parse a STEP list. Members split through `splitStepTopLevel` (@ifc-lite/encoding),
 * which respects paren/bracket nesting, string literals (`('a,b','c')`) and
 * `/* ... *\/` comments.
 */
function parseStepList(str: string): StepValue[] {
  // Remove outer parentheses
  const inner = str.substring(1, str.length - 1).trim();
  if (inner === '') {
    return [];
  }

  // The one shared splitter (#7785): quote-, nesting- and comment-aware. An
  // empty trailing member is dropped (STEP has no trailing comma); empty
  // interior members stay.
  const parts = splitStepTopLevel(inner);
  if (parts[parts.length - 1] === '') parts.pop();
  return parts.map(parseStepValue);
}

/**
 * Unescape a STEP string literal's inner text.
 *
 * Delegates to the shared {@link decodeStepStringLiteral}, which resolves the
 * `''` / `\\` doublings AND the backslash directives (`\X2\HHHH\X0\`, `\X\HH`,
 * `\S\x`, `\Px\`) in one left-to-right scan.
 *
 * The hand-rolled pair of regexes this replaced stopped after the doublings, so
 * a literal taken from a real IFC file came back with its directives intact —
 * `\X2\00FC\X0\` as nine characters rather than `ü` (#2490). That was invisible
 * from inside this module, because it is the exact inverse of
 * `escapeStepString`, which never emits a directive: for anything this module
 * wrote, the round trip was already exact. It is only wrong for a literal that
 * came from somewhere else — and `parseStepValue` is a public export, so that
 * is a supported way to reach it.
 *
 * `escapeStepString` does NOT move with it. Emitting non-ASCII raw (UTF-8) stays
 * valid against the new reader — there are no backslashes to double and nothing
 * to decode — and the directive-precedence rule in the shared scan is what
 * keeps a value that merely LOOKS like a directive (`\X2\00FC\X0\` as literal
 * text, written out as `\\X2\\00FC\\X0\\`) reading back as those characters
 * rather than decoding to `ü`.
 */
function unescapeStepString(str: string): string {
  return decodeStepStringLiteral(str);
}
