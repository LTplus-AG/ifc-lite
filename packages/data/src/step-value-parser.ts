/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Schema-agnostic STEP (ISO 10303-21) value parsing helpers.
 */

import { decodeStepStringLiteral, splitStepTopLevel, stepStringLiteralEnd } from '@ifc-lite/encoding';
import { isCompleteStepNumericLiteral } from './step-numeric-literal.js';
import type { StepValue } from './step-serializers.js';

/** Hard bound on nested STEP list parsing so hostile `((...))` inputs stay O(N) and never overflow the stack. */
const MAX_STEP_LIST_DEPTH = 256;

/** Whether `str` (already starting with `(` and ending with `)`) is one parenthesized list rather than `(1),(2)`. */
function isSingleParenthesizedList(str: string): boolean {
  let depth = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "'") {
      const close = stepStringLiteralEnd(str, i);
      if (close < 0) return false;
      i = close - 1;
    } else if (ch === '/' && str[i + 1] === '*') {
      const close = str.indexOf('*/', i + 2);
      if (close < 0) return false;
      i = close + 1;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) return i === str.length - 1;
    }
  }
  return false;
}

/** Split the members of a verified `(...)` STEP list. */
function splitStepListMembers(str: string): string[] {
  const inner = str.substring(1, str.length - 1).trim();
  if (inner === '') return [];
  const parts = splitStepTopLevel(inner);
  if (parts[parts.length - 1] === '') parts.pop();
  return parts;
}

/** Parse a non-list STEP token (or return `undefined` when it is a valid `(...)` list to expand). */
function parseStepAtom(str: string): StepValue | undefined {
  if (str === '$') return null;
  if (str === '*') return '*';
  if (str === '.T.') return true;
  if (str === '.F.') return false;
  if (str === '.U.') return null;

  // Entity reference: `#<digits>` only (reject `#`, `#abc`, `#12abc`, `#-5`).
  if (str.startsWith('#')) {
    if (/^#[0-9]+$/.test(str)) {
      const id = Number(str.substring(1));
      if (Number.isSafeInteger(id)) return { ref: id };
    }
    return str;
  }

  // Enum: `.NAME.` with at least one character and no interior dots.
  if (str.length >= 3 && str.startsWith('.') && str.endsWith('.') && str.indexOf('.', 1) === str.length - 1) {
    return { enum: str.substring(1, str.length - 1) };
  }

  // String: outer quotes must belong to one complete STEP string literal (`'a','b'` stays raw).
  if (str.length >= 2 && str.startsWith("'") && str.endsWith("'") && stepStringLiteralEnd(str, 0) === str.length) {
    return unescapeStepString(str.substring(1, str.length - 1));
  }

  // List: defer to the iterative expander when the opening `(` matches the final `)`.
  if (str.length >= 2 && str.startsWith('(') && str.endsWith(')') && isSingleParenthesizedList(str)) {
    return undefined;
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

  return str;
}

/**
 * Parse a STEP value from string. Lists expand iteratively up to
 * {@link MAX_STEP_LIST_DEPTH} so deeply nested parentheses cannot overflow the
 * call stack.
 */
export function parseStepValue(raw: string): StepValue {
  const trimmed = raw.trim();
  const atom = parseStepAtom(trimmed);
  if (atom !== undefined) return atom;

  const root: StepValue[] = [];
  const stack: Array<{ target: StepValue[]; raw: string; depth: number }> = [
    { target: root, raw: trimmed, depth: 0 },
  ];

  while (stack.length > 0) {
    const frame = stack.pop()!;
    const members = splitStepListMembers(frame.raw);
    frame.target.length = members.length;
    for (let i = members.length - 1; i >= 0; i--) {
      const part = members[i].trim();
      if (frame.depth + 1 >= MAX_STEP_LIST_DEPTH) {
        frame.target[i] = parseStepAtom(part) ?? part;
        continue;
      }
      const parsed = parseStepAtom(part);
      if (parsed !== undefined) {
        frame.target[i] = parsed;
      } else {
        const child: StepValue[] = [];
        frame.target[i] = child;
        stack.push({ target: child, raw: part, depth: frame.depth + 1 });
      }
    }
  }

  return root;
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
