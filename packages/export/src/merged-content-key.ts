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
 *   ({@link keyedKind}), a reference inside a list (`HasProperties`,
 *   `Quantities`) is replaced by its member's own key, one level deep, in
 *   list order. A set's own record does not change when a property value is
 *   edited; its members do. The member keys of each list are sorted, as
 *   `HasProperties` and `Quantities` are SETs; a property set definition's
 *   rare LIST attribute is therefore compared as a set too;
 * - a type object's own property sets (`HasPropertySets`) are part of its
 *   content: each is replaced by the set's key, members included, and sorted.
 *   An edited type property set so keeps its type apart too, and the
 *   re-stamped type points at it rather than leaving it orphaned. The set's
 *   own GlobalId is left out, as some exporters mint a new one on every
 *   export; anything in that list but a property set definition is a
 *   position, so a type naming itself there cannot recurse.
 *
 * Known limitation: beyond those levels, references are positions only, so
 * an edit inside any other referenced record (a placement's point, a
 * representation's items) does not change the referencing record's key.
 *
 * The key is read from SOURCE bytes on both sides. The earlier record's written
 * text has been remapped, rescaled or converted, so it is never compared.
 */

import { getInheritanceChainAcrossSchemas } from '@ifc-lite/parser';
import { decodeStepStringLiteral, stepStringLiteralEnd } from '@ifc-lite/encoding';
import { isStepSpaceCode, numberEnd, skipStepTrivia } from './step-slot-grammar.js';
import { stepRecordHead } from './step-record-frame.js';

/** What a reference and an unset value both become. */
const PLACEHOLDER = '#';
/** What a member reference with no record becomes. */
const MISSING_MEMBER = '#?';

const isDigit = (code: number) => code >= 0x30 && code <= 0x39;
const isWordCode = (code: number) => isDigit(code) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code === 0x5f;

/**
 * Which references a record keys by content: none, every list member of a
 * property set definition, or a type object's `HasPropertySets`.
 */
type Keyed = 'none' | 'members' | 'typeSets';
const keyedKinds = new Map<string, Keyed>();
/** `HasPropertySets`, IfcTypeObject's sixth attribute in every schema. */
export const HAS_PROPERTY_SETS = 5;

/** Rust: `keyed_kind`. */
function keyedKind(typeUpper: string): Keyed {
  let known = keyedKinds.get(typeUpper);
  if (known === undefined) {
    const chain = getInheritanceChainAcrossSchemas(typeUpper);
    known = chain.includes('IfcPropertySetDefinition') ? 'members' : chain.includes('IfcTypeObject') ? 'typeSets' : 'none';
    keyedKinds.set(typeUpper, known);
  }
  return known;
}

/** IfcPropertySetDefinition and its subtypes. Rust: `IfcType::is_subtype_of(IfcPropertySetDefinition)`. */
export const isPropertySetDefinition = (typeUpper: string): boolean => keyedKind(typeUpper) === 'members';
/** IfcTypeObject and its subtypes. Rust: `IfcType::is_subtype_of(IfcTypeObject)`. */
export const isTypeObject = (typeUpper: string): boolean => keyedKind(typeUpper) === 'typeSets';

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

/** Keep integer digits exact; REAL tokens retain the STEP reader's binary64 semantics. */
function numberKey(token: string): string {
  if (!/[.Ee]/.test(token)) {
    const digits = token.replace(/^[+-]?0*/, '');
    if (!digits) return '0';
    return token.startsWith('-') ? '-' + digits : digits;
  }
  const value = Number(token);
  // Shortest float formatting can differ from the integer represented (e.g. 2^60).
  if (Number.isInteger(value) && !Number.isSafeInteger(value)) return BigInt(value).toString();
  return String(value);
}

/**
 * The content key of one STEP record (`#n=TYPE(...);`), normalised as the
 * module header says. `member` returns the source text of a record of the
 * same model, for the members a property set definition or a type keys.
 */
export function stepContentKey(record: string, member: (id: number) => string | undefined): string {
  const head = stepRecordHead(record);
  return normalise(record, member, head === null ? 'none' : keyedKind(record.slice(head.typeStart, head.typeEnd).toUpperCase()));
}

/** A type's property set as its key, GlobalId left out, members included; undefined for anything else. */
function typeSetKey(text: string, member: (id: number) => string | undefined): string | undefined {
  const head = stepRecordHead(text);
  return head !== null && keyedKind(text.slice(head.typeStart, head.typeEnd).toUpperCase()) === 'members' ? normalise(text, member, 'members', true) : undefined;
}

function normalise(record: string, member: (id: number) => string | undefined, keyed: Keyed, withoutGlobalId = false): string {
  let out = '';
  let depth = 0;
  let set: string[] | undefined; // a keyed member list, sorted when it closes
  let setStart = 0;
  let attribute = 0;
  const keyedHere = () => keyed === 'members' ? depth >= 2 : keyed === 'typeSets' && depth >= 2 && attribute === HAS_PROPERTY_SETS;
  for (let i = 0; i < record.length;) {
    const code = record.charCodeAt(i);
    const past = skipStepTrivia(record, i);
    if (past !== i) { // whitespace and comments; an unclosed comment runs to the end
      i = past === -1 ? record.length : past;
    } else if (code === 0x27) { // a string literal, by its decoded text
      const end = stepStringLiteralEnd(record, i);
      if (withoutGlobalId && depth === 1 && attribute === 0) out += PLACEHOLDER;
      else out += end === -1 ? record.slice(i) : `'${decodeStepStringLiteral(record.slice(i + 1, end - 1)).replaceAll("'", "''")}'`;
      i = end === -1 ? record.length : end;
    } else if (code === 0x24) { // `$`
      out += PLACEHOLDER;
      i++;
    } else if (code === 0x23 && isDigit(record.charCodeAt(i + 1))) { // `#n`
      const start = ++i;
      while (isDigit(record.charCodeAt(i))) i++;
      if (!keyedHere()) {
        out += PLACEHOLDER;
      } else {
        const text = member(Number(record.slice(start, i)));
        // A set's member is keyed positions only; a type's set with its members, anything else a type names there a position.
        const key = text === undefined ? undefined : keyed === 'members' ? normalise(text, member, 'none') : typeSetKey(text, member);
        out += text === undefined ? MISSING_MEMBER : key === undefined ? PLACEHOLDER : `#{${key}}`;
      }
    } else {
      const end = numberAt(record, i);
      if (end !== -1) {
        out += numberKey(record.slice(i, end));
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
        if (code === 0x28 && ++depth === 2 && keyedHere()) {
          set = [];
          setStart = out.length + 1;
        } else if (code === 0x29) depth--;
        else if (code === 0x2c && depth === 1) attribute++;
        out += code >= 0x61 && code <= 0x7a ? String.fromCharCode(code - 0x20) : record[i];
        i++;
      }
    }
  }
  return out;
}
