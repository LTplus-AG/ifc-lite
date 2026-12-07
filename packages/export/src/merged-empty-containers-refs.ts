/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * STEP reference reading for the empty-container analysis in
 * `merged-empty-containers.ts` (#3643): which `#N` a line names, and where.
 * Split out of that module when #5725 grew it past the module-size limit.
 *
 * Every reader here tolerates STEP trivia (whitespace and/or a `/* ... *​/`
 * comment, #3789) between tokens; a line whose arguments cannot be read comes
 * back `null`, which the analysis treats as "can't safely rewrite" and so blocks
 * the drop, never as "names nothing".
 */

import { stepStringLiteralEnd } from '@ifc-lite/encoding';
import { readStepSlots, splitTopLevelListItems } from './step-argument-parser.js';
import { BARE_REF_RE } from './reference-collector.js';
import { isStepSpaceCode, skipStepTrivia } from './step-slot-grammar.js';
import { stepBytesLiteralEnd } from './step-ref-scan.js';

export { readLeadingGuid as leadingGuid } from './merged-guid.js';

/** Top-level arguments of a `#id=TYPE(…);` line, or `null` when unparseable. */
export function topLevelAttrs(line: string): string[] | null {
  const record = readStepSlots(line);
  return record === null ? null : record.slots.map(arg => arg.trim());
}

/** `"#7"` → `7` via shared, trivia-tolerant {@link BARE_REF_RE} (#4227 — a narrower regex misclassified a comment-wrapped `RelatingObject`). */
export function singleRef(arg: string): number | null {
  const match = BARE_REF_RE.exec(arg);
  return match ? Number(match[1]) : null;
}

/**
 * Unwrap a single top-level STEP list argument `( ... )`, allowing surrounding
 * STEP trivia (whitespace and `/* ... *\/` comments). Returns `null` when `arg`
 * is not a single complete list value (e.g. `(#1)(#2)` or a non-list token).
 */
function unwrapListBody(arg: string): string | null {
  const start = skipStepTrivia(arg, 0);
  if (start === -1 || arg[start] !== '(') return null;
  let depth = 0;
  for (let i = start; i < arg.length; i++) {
    const ch = arg[i];
    if (ch === '/' && arg[i + 1] === '*') {
      const end = arg.indexOf('*/', i + 2);
      if (end === -1) return null;
      i = end + 1;
      continue;
    }
    if (ch === "'") {
      const end = stepStringLiteralEnd(arg, i);
      if (end === -1) return null;
      i = end - 1;
      continue;
    }
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) {
        return skipStepTrivia(arg, i + 1) === arg.length ? arg.slice(start + 1, i) : null;
      }
    }
  }
  return null;
}

/** Parse a `(#a,#b,…)` list argument into ids. */
export function refList(arg: string): number[] {
  const body = unwrapListBody(arg);
  if (body === null || skipStepTrivia(body, 0) === body.length) return [];
  const ids: number[] = [];
  for (const item of splitTopLevelListItems(body)) {
    const id = singleRef(item);
    if (id !== null) ids.push(id);
  }
  return ids;
}

/**
 * Every reference in a line's argument list, paired with whether it sits
 * somewhere neither `filterHiddenRefsFromRelationshipLine` can strip (a direct
 * list element) nor withhold the line for (a whole single-valued attribute) —
 * i.e. nested inside a list of lists or a typed value. `null` when the line's
 * argument list cannot be parsed at all: a line no rewrite can narrow, which the
 * analysis must treat as a blocker rather than as "names nothing".
 */
export function classifyRefs(line: string): Array<[number, boolean]> | null {
  const attrs = topLevelAttrs(line);
  if (attrs === null) return null;
  const out: Array<[number, boolean]> = [];
  for (const attr of attrs) {
    const direct = singleRef(attr);
    if (direct !== null) {
      out.push([direct, false]);
      continue;
    }
    const body = unwrapListBody(attr);
    if (body !== null) {
      if (skipStepTrivia(body, 0) === body.length) continue;
      for (const item of splitTopLevelListItems(body)) {
        const id = singleRef(item);
        if (id !== null) out.push([id, false]);
        else for (const nested of argRefs(item)) out.push([nested, true]);
      }
      continue;
    }
    for (const nested of argRefs(attr)) out.push([nested, true]);
  }
  return out;
}

/** Index past the `/* ... *\/` comment opening at `open`, or `bytes.length` when unterminated. */
function skipBytesComment(bytes: Uint8Array, open: number): number {
  for (let j = open + 2; j + 1 < bytes.length; j++) {
    if (bytes[j] === 0x2a && bytes[j + 1] === 0x2f) return j + 2;
  }
  return bytes.length;
}

/** Index past STEP whitespace and `/* ... *\/` comments starting at `start`. */
function skipBytesTrivia(bytes: Uint8Array, start: number): number {
  let i = start;
  while (i < bytes.length) {
    const b = bytes[i];
    if (isStepSpaceCode(b)) { i++; continue; }
    if (b === 0x2f && i + 1 < bytes.length && bytes[i + 1] === 0x2a) {
      i = skipBytesComment(bytes, i);
      continue;
    }
    break;
  }
  return i;
}

/**
 * Skip a leading `#id =` entity-record head (with optional STEP trivia) so the
 * record's own id is not returned as an outgoing reference, while leaving
 * attribute/item fragments containing `=` inside strings untouched.
 */
function skipLeadingRecordHead(bytes: Uint8Array): number {
  let i = skipBytesTrivia(bytes, 0);
  if (i >= bytes.length || bytes[i] !== 0x23 /* # */) return 0;
  const digitsStart = ++i;
  while (i < bytes.length && bytes[i] >= 0x30 && bytes[i] <= 0x39) i++;
  if (i === digitsStart) return 0;
  i = skipBytesTrivia(bytes, i);
  return i < bytes.length && bytes[i] === 0x3d /* = */ ? i + 1 : 0;
}

/**
 * Every `#N` reference in a chunk of STEP text, skipping `/* ... *\/` comments
 * (#12740, matching Rust `line_edit::arg_refs` / `step_text::ref_spans`),
 * quoted strings (where `#` is literal), and any leading `#id=` (the line's own
 * id). Reads bytes rather than decoded text so the reverse-reference scan never
 * decodes a whole model.
 */
export function argRefs(text: Uint8Array | string): number[] {
  const bytes = typeof text === 'string' ? new TextEncoder().encode(text) : text;
  const from = skipLeadingRecordHead(bytes);
  const out: number[] = [];
  for (let i = from; i < bytes.length; i++) {
    const byte = bytes[i];
    if (byte === 0x2f && i + 1 < bytes.length && bytes[i + 1] === 0x2a) {
      i = skipBytesComment(bytes, i) - 1;
      continue;
    }
    if (byte === 0x27 /* ' */) {
      // The shared rule for where a literal ends (#7589); unterminated: the rest.
      const end = stepBytesLiteralEnd(bytes, i, bytes.length);
      i = (end === -1 ? bytes.length : end) - 1;
      continue;
    }
    if (byte !== 0x23 /* # */) continue;
    let j = i + 1;
    let value = 0;
    while (j < bytes.length && bytes[j] >= 0x30 && bytes[j] <= 0x39) {
      value = value * 10 + (bytes[j] - 0x30);
      j++;
    }
    if (j > i + 1) {
      out.push(value);
      i = j - 1;
    }
  }
  return out;
}
