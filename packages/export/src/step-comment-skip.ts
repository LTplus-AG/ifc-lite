/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { stepStringLiteralEnd } from '@ifc-lite/encoding';
import { skipStepTrivia } from './step-slot-grammar.js';

/**
 * Skip a comment-delimiter-bounded region atomically, starting at the index
 * of its opening `/` marker (caller has already checked `text[i] === '/' &&
 * text[i + 1] === '*'`). Returns the index one past the region's end — the
 * matching close marker, or end-of-text when unterminated — so its content
 * (a comma, an unbalanced paren, an odd number of `'`) is skipped as one
 * unit rather than read as argument-list structure. Shared by both
 * `step-argument-parser.ts` splitters so the skip rule can't drift between
 * them again (#4227: `splitTopLevelListItems` shipped with no comment handling
 * at all while `splitTopLevelStepArguments` had this same logic inline).
 */
export function skipStepComment(text: string, i: number): number {
  const end = text.indexOf('*/', i + 2);
  return end === -1 ? text.length : end + 2;
}

/** `value` with each `/* ... *\/` comment read as a space, trimmed. Literals and comments
 *  end by the shared rules; an unclosed one runs to the end. Twin of Rust
 *  `step_slot::without_comments` (rust/export/src/step_slot.rs). */
export function withoutComments(value: string): string {
  if (!value.includes('/*')) return value.trim();
  let out = '';
  let kept = 0;
  for (let i = 0; i < value.length;) {
    if (value[i] === "'") {
      const end = stepStringLiteralEnd(value, i);
      i = end === -1 ? value.length : end;
    } else if (value.startsWith('/*', i)) {
      out += `${value.slice(kept, i)} `; // a space keeps the tokens the comment parted apart
      i = kept = skipStepComment(value, i);
    } else i++;
  }
  return (out + value.slice(kept)).trim();
}

/** A slot that carries information: not `$`, `*` or empty once comments go
 *  (#10779). Twin of Rust `schema_convert::holds_value`
 *  (rust/export/src/schema_convert.rs). */
export function holdsValue(slot: string): boolean {
  const v = withoutComments(slot);
  return v !== '' && v !== '$' && v !== '*';
}

/**
 * Locate the outer `(` and `)` of a STEP list attribute slot using STEP trivia
 * rules (whitespace and `/* ... *\/` comments). Returns `{ leading, inner,
 * trailing }` when the whole slot is a single parenthesised list, or `null`
 * otherwise (e.g. a non-list value, unclosed list/comment, or trailing tokens).
 */
export function unwrapStepListSlot(
  slot: string,
): { leading: string; inner: string; trailing: string } | null {
  const open = skipStepTrivia(slot, 0);
  if (open === -1 || slot.charCodeAt(open) !== 0x28 /* '(' */) return null;
  let depth = 0;
  let close = -1;
  for (let i = open; i < slot.length;) {
    const code = slot.charCodeAt(i);
    if (code === 0x27 /* "'" */) {
      const end = stepStringLiteralEnd(slot, i);
      if (end === -1) return null;
      i = end;
    } else if (code === 0x2f /* '/' */ && slot.charCodeAt(i + 1) === 0x2a /* '*' */) {
      const end = slot.indexOf('*/', i + 2);
      if (end === -1) return null;
      i = end + 2;
    } else if (code === 0x28 /* '(' */) {
      depth++;
      i++;
    } else if (code === 0x29 /* ')' */) {
      depth--;
      if (depth === 0) { close = i; break; }
      i++;
    } else {
      i++;
    }
  }
  if (close === -1 || skipStepTrivia(slot, close + 1) !== slot.length) return null;
  return {
    leading: slot.slice(0, open),
    inner: slot.slice(open + 1, close),
    trailing: slot.slice(close + 1),
  };
}
