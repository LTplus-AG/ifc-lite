/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A STEP record's content as a key, so the merge can tell whether a later
 * record that repeats an earlier model's GlobalId is the same record (#12648).
 * The twin of `rust/export/src/merged/content_key.rs`; both normalise the same way:
 *
 * - outside string literals, comments and whitespace are dropped and ASCII
 *   letters upper-cased (the type name, enumerations, typed-value names);
 * - string literals are compared by their decoded text (the shared
 *   `decodeStepStringLiteral`), so `\X2\00FC\X0\`, `\X\FC` and a raw `ü`
 *   match; the text itself is kept exactly, case included;
 * - every reference `#n` and every unset `$` become one placeholder, so
 *   references count as positions only. A `$` against a `#n` placement or
 *   representation still matches, which the shape adoption of #12265
 *   (`merged-shared-shape.ts`) depends on;
 * - numbers are read by the shared STEP literal reader (`numberEnd`) and
 *   compared by value, so `1.`, `1.0` and `1.E0` match, as do `.5` and `0.5`;
 * - one exception to positions only: in a property set definition
 *   ({@link hasKeyedMembers}), a reference inside a list (`HasProperties`,
 *   `Quantities`) is replaced by its member's own key, one level deep, in
 *   list order. A set's own record does not change when a property value is
 *   edited; its members do. The member keys of each list are sorted, as
 *   `HasProperties` and `Quantities` are SETs; a property set definition's
 *   rare LIST attribute is therefore compared as a set too.
 *
 * Known limitation: beyond that one level, references are positions only, so
 * an edit inside any other referenced record (a placement's point, a
 * representation's items) does not change the referencing record's key.
 *
 * The key is read from SOURCE bytes on both sides. The earlier record's written
 * text has been remapped, rescaled or converted, so it is never compared.
 */

import { getInheritanceChainAcrossSchemas } from '@ifc-lite/parser';
import { decodeStepStringLiteral, stepStringLiteralEnd } from '@ifc-lite/encoding';
import { isStepSpaceCode, numberEnd, skipStepTrivia } from './step-slot-grammar.js';

/** What a reference and an unset value both become. */
const PLACEHOLDER = '#';
/** What a member reference with no record becomes. */
const MISSING_MEMBER = '#?';

const isDigit = (code: number) => code >= 0x30 && code <= 0x39;
const isWordCode = (code: number) => isDigit(code) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code === 0x5f;

const keyedMembers = new Map<string, boolean>();

/** Property set definitions (IfcPropertySet, IfcElementQuantity, ...): their list members are keyed by content. Rust: `has_keyed_members`. */
function hasKeyedMembers(typeUpper: string): boolean {
  let known = keyedMembers.get(typeUpper);
  if (known === undefined) keyedMembers.set(typeUpper, known = getInheritanceChainAcrossSchemas(typeUpper).includes('IfcPropertySetDefinition'));
  return known;
}

/**
 * The end of the number at `i`, or -1. The shared literal reader, followed by
 * what may follow a list item, as core's `read_step_number` requires; never
 * inside a name (`IFCCARTESIANPOINTLIST2D`).
 */
function numberAt(record: string, i: number): number {
  if (i > 0 && isWordCode(record.charCodeAt(i - 1))) return -1;
  const end = numberEnd(record, i);
  if (end === -1 || end === record.length) return end;
  const next = record.charCodeAt(end);
  return next === 0x2c || next === 0x29 || isStepSpaceCode(next) || (next === 0x2f && record.charCodeAt(end + 1) === 0x2a) ? end : -1;
}

/**
 * The content key of one STEP record (`#n=TYPE(...);`) of type `typeUpper`,
 * normalised as the module header says. `member` returns the source text of a
 * record of the same model, for the list members of a property set definition.
 */
export function stepContentKey(typeUpper: string, record: string, member: (id: number) => string | undefined): string {
  return normalise(record, hasKeyedMembers(typeUpper) ? member : undefined);
}

function normalise(record: string, member: ((id: number) => string | undefined) | undefined): string {
  let out = '';
  let depth = 0;
  let set: string[] | undefined; // a property set definition's member list, sorted when it closes
  let setStart = 0;
  for (let i = 0; i < record.length;) {
    const code = record.charCodeAt(i);
    const past = skipStepTrivia(record, i);
    if (past !== i) { // whitespace and comments; an unclosed comment runs to the end
      i = past === -1 ? record.length : past;
    } else if (code === 0x27) { // a string literal, by its decoded text
      const end = stepStringLiteralEnd(record, i);
      out += end === -1 ? record.slice(i) : `'${decodeStepStringLiteral(record.slice(i + 1, end - 1)).replaceAll("'", "''")}'`;
      i = end === -1 ? record.length : end;
    } else if (code === 0x24) { // `$`
      out += PLACEHOLDER;
      i++;
    } else if (code === 0x23 && isDigit(record.charCodeAt(i + 1))) { // `#n`
      const start = ++i;
      while (isDigit(record.charCodeAt(i))) i++;
      if (member === undefined || depth < 2) {
        out += PLACEHOLDER;
      } else {
        const text = member(Number(record.slice(start, i)));
        out += text === undefined ? MISSING_MEMBER : `#{${normalise(text, undefined)}}`;
      }
    } else {
      const end = numberAt(record, i);
      if (end !== -1) {
        const value = Number(record.slice(i, end));
        out += String(value === 0 ? 0 : value); // `-0.` is `0.`
        i = end;
      } else if (set !== undefined && depth === 2 && (code === 0x2c || code === 0x29)) { // a SET member ends
        set.push(out.slice(setStart));
        out = out.slice(0, setStart);
        if (code === 0x29) {
          out += `${set.sort().join(',')})`;
          set = undefined;
          depth--;
        }
        i++;
      } else {
        if (code === 0x28 && ++depth === 2 && member !== undefined) {
          set = [];
          setStart = out.length + 1;
        } else if (code === 0x29) depth--;
        out += code >= 0x61 && code <= 0x7a ? String.fromCharCode(code - 0x20) : record[i];
        i++;
      }
    }
  }
  return out;
}
