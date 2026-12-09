/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A STEP record's content as a key, so the merge can tell whether a later
 * record that repeats an earlier model's GlobalId is the same record (#12648).
 * Twin of `rust/export/src/merged/content_key.rs`:
 *
 * - outside string literals, comments and whitespace are dropped and ASCII
 *   letters upper-cased; string literals compare by decoded text;
 * - numbers compare by value; non-finite or underflowing non-zero REALs mark
 *   the key unverified (`null`);
 * - product/generic refs and `$` become `#` (positions only, preserving #12265
 *   shape adoption; a product's placement and representation are compared
 *   beside the key, `merged-content-shape.ts`, #13040); inside leaf properties/quantities (`IfcSimpleProperty`,
 *   `IfcPhysicalSimpleQuantity`), `$` stays distinct from `#` and unit/enum
 *   refs expand by content (cycle/missing/non-unit — including non-`$`
 *   `IfcPropertyReferenceValue` targets — marks unverified);
 * - property/quantity sets, compound members, and `IfcTypeObject.HasPropertySets`
 *   expand members (SETs sorted, LISTs ordered, compound DAGs height-memoized),
 *   bounded by depth, visit, and total expanded-byte budgets (`MAX_KEY_BYTES`).
 * - top-level `GlobalId` (and a type's sets' `GlobalId`s) are excluded.
 */

import { deterministicGlobalId, getInheritanceChainAcrossSchemas } from '@ifc-lite/parser';
import { decodeStepStringLiteral, stepStringLiteralEnd } from '@ifc-lite/encoding';
import { isRootedType } from './merged-guid.js';
import { isStepSpaceCode, numberEnd, skipStepTrivia } from './step-slot-grammar.js';
import { stepRecordHead } from './step-record-frame.js';

/** What a reference and an unset value both become. */
const PLACEHOLDER = '#';
/** What a member reference with no record becomes. */
const MISSING_MEMBER = '#?';
/** Maximum nesting depth for recursive compound properties/quantities and unit graphs. */
const MAX_COMPOUND_DEPTH = 32;
/** Maximum total recursive member/unit expansions per record key before keeping unverified records separate. */
const MAX_COMPOUND_VISITS = 512;
/** Maximum total expanded UTF-8 bytes across leaf, set, and type-set key construction (#12648). */
const MAX_KEY_BYTES = 1024 * 1024;

interface CompoundWalk {
  ancestors: number[];
  memo: Map<number, { digest: string; height: number }>;
  visits: number;
  bytes: number;
  unverified: boolean;
  /** No `MAX_KEY_BYTES`: a shape-graph record's own key (#13040). */
  unbounded?: boolean;
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { bytes += 4; i++; }
    else bytes += 3;
  }
  return bytes;
}

function chargeBytes(walk: CompoundWalk, bytes: number): boolean {
  walk.bytes += bytes;
  if (walk.bytes > MAX_KEY_BYTES && !walk.unbounded) {
    walk.unverified = true;
    return false;
  }
  return true;
}

const isDigit = (code: number) => code >= 0x30 && code <= 0x39;
const isWordCode = (code: number) => isDigit(code) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code === 0x5f;

/**
 * Which references a record keys by content: none, leaf property/quantity (expands
 * explicit unit/enumeration refs and keeps `$` distinct from `#`), derived unit
 * (`Elements` SET sorted), unordered SET members of `IfcPropertySet`/`IfcQuantitySet`,
 * ordered LIST members of other property set definitions, a nested compound
 * property/quantity's SET members, or a type object's `HasPropertySets`.
 */
type Keyed = 'none' | 'leaf' | 'derivedUnit' | 'members' | 'orderedMembers' | 'compound' | 'typeSets';
const keyedKinds = new Map<string, Keyed>();
const unitTypes = new Map<string, boolean>();
/** `HasPropertySets`, IfcTypeObject's sixth attribute in every schema. */
export const HAS_PROPERTY_SETS = 5;

/** Rust: `keyed_kind`. */
function keyedKind(typeUpper: string): Keyed {
  let known = keyedKinds.get(typeUpper);
  if (known === undefined) {
    const chain = getInheritanceChainAcrossSchemas(typeUpper);
    known = chain.includes('IfcPropertySet') || chain.includes('IfcQuantitySet') ? 'members'
      : chain.includes('IfcPropertySetDefinition') ? 'orderedMembers'
      : chain.includes('IfcComplexProperty') || chain.includes('IfcPhysicalComplexQuantity') ? 'compound'
      : chain.includes('IfcTypeObject') ? 'typeSets'
      : chain.includes('IfcDerivedUnit') && !chain.includes('IfcDerivedUnitElement') ? 'derivedUnit'
      : chain.includes('IfcSimpleProperty') || chain.includes('IfcPhysicalSimpleQuantity') ? 'leaf'
      : 'none';
    keyedKinds.set(typeUpper, known);
  }
  return known;
}

/** Unit and enumeration records expanded by content inside leaf properties/quantities. Rust: `is_unit_or_enum`. */
function isUnitOrEnumType(typeUpper: string): boolean {
  let known = unitTypes.get(typeUpper);
  if (known === undefined) {
    const chain = getInheritanceChainAcrossSchemas(typeUpper);
    known = chain.includes('IfcNamedUnit')
      || chain.includes('IfcDerivedUnit')
      || chain.includes('IfcDerivedUnitElement')
      || chain.includes('IfcMonetaryUnit')
      || chain.includes('IfcMeasureWithUnit')
      || chain.includes('IfcDimensionalExponents')
      || chain.includes('IfcPropertyEnumeration');
    unitTypes.set(typeUpper, known);
  }
  return known;
}

/** IfcPropertySetDefinition and its subtypes. Rust: `IfcType::is_subtype_of(IfcPropertySetDefinition)`. */
export const isPropertySetDefinition = (typeUpper: string): boolean => {
  const kind = keyedKind(typeUpper);
  return kind === 'members' || kind === 'orderedMembers';
};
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

function hasZeroMantissa(token: string): boolean {
  const exp = token.search(/[Ee]/);
  const mantissa = exp === -1 ? token : token.slice(0, exp);
  return !/[1-9]/.test(mantissa);
}

/** Keep integer digits exact; finite non-underflowing REAL tokens retain binary64 semantics, non-finite or underflowing marks unverified. */
function numberKey(token: string, walk: CompoundWalk): string {
  if (!/[.Ee]/.test(token)) {
    const digits = token.replace(/^[+-]?0*/, '');
    if (!digits) return '0';
    return token.startsWith('-') ? '-' + digits : digits;
  }
  const value = Number(token);
  if (!Number.isFinite(value) || (value === 0 && !hasZeroMantissa(token))) {
    walk.unverified = true;
    return '';
  }
  if (value === 0) return '0';
  // Shortest float formatting can differ from the integer represented (e.g. 2^60).
  if (Number.isInteger(value) && !Number.isSafeInteger(value)) return BigInt(value).toString();
  return String(value);
}

function recordId(record: string): number | undefined {
  const start = skipStepTrivia(record, 0);
  if (start === -1 || record.charCodeAt(start) !== 0x23) return undefined;
  let end = start + 1;
  while (isDigit(record.charCodeAt(end))) end++;
  return end > start + 1 ? Number(record.slice(start + 1, end)) : undefined;
}

/**
 * The content key of one STEP record (`#n=TYPE(...);`), normalised as the
 * module header says, or `null` if a compound member graph exceeded the depth
 * or expansion budget and could not be verified. `member` returns the source
 * text of a record of the same model, for the members a property set
 * definition or a type keys.
 */
export function stepContentKey(record: string, member: (id: number) => string | null | undefined): string | null {
  const head = stepRecordHead(record);
  const typeUpper = head === null ? '' : record.slice(head.typeStart, head.typeEnd).toUpperCase();
  const keyed = head === null ? 'none' : keyedKind(typeUpper);
  const walk: CompoundWalk = { ancestors: [], memo: new Map(), visits: 0, bytes: 0, unverified: false };
  if (keyed === 'compound' || keyed === 'leaf' || keyed === 'derivedUnit') {
    const id = recordId(record);
    if (id !== undefined) walk.ancestors.push(id);
  }
  const { key } = normalise(record, member, keyed, head !== null && isRootedType(typeUpper), walk);
  return walk.unverified ? null : key;
}

/** {@link stepContentKey} of a shape-graph record (#13040): no members, no size budget (a mesh's point list can pass it). Rust: `record_key`. */
export function stepRecordKey(record: string): string | null {
  const head = stepRecordHead(record);
  const keyed = head === null ? 'none' : keyedKind(record.slice(head.typeStart, head.typeEnd).toUpperCase());
  const walk: CompoundWalk = { ancestors: [], memo: new Map(), visits: 0, bytes: 0, unverified: false, unbounded: true };
  const { key } = normalise(record, () => undefined, keyed, false, walk);
  return walk.unverified ? null : key;
}

/** A referenced unit/enumeration record's memoized digest, or unverified on cycle/missing/non-unit. */
function unitRefKey(
  id: number,
  text: string | undefined,
  member: (id: number) => string | null | undefined,
  walk: CompoundWalk,
): { digest: string; height: number } | undefined {
  if (text === undefined) { walk.unverified = true; return undefined; }
  const head = stepRecordHead(text);
  const typeUpper = head === null ? '' : text.slice(head.typeStart, head.typeEnd).toUpperCase();
  if (!isUnitOrEnumType(typeUpper) || walk.ancestors.includes(id)) {
    walk.unverified = true;
    return undefined;
  }
  const cached = walk.memo.get(id);
  if (cached !== undefined) {
    if (walk.ancestors.length + cached.height > MAX_COMPOUND_DEPTH) { walk.unverified = true; return undefined; }
    return cached;
  }
  if (walk.ancestors.length >= MAX_COMPOUND_DEPTH || walk.visits >= MAX_COMPOUND_VISITS) {
    walk.unverified = true;
    return undefined;
  }
  walk.visits++;
  walk.ancestors.push(id);
  const mode: Keyed = keyedKind(typeUpper) === 'derivedUnit' ? 'derivedUnit' : 'leaf';
  let child: { key: string; cyclic: boolean; maxChildHeight: number };
  try {
    child = normalise(text, member, mode, false, walk);
  } finally {
    walk.ancestors.pop();
  }
  if (walk.unverified) return undefined;
  const entry = { digest: `~${deterministicGlobalId(child.key)}`, height: 1 + child.maxChildHeight };
  walk.memo.set(id, entry);
  return entry;
}

/** A property-set or compound member's key: recurses into compound properties/quantities and explicit unit definitions. */
function memberKey(
  id: number,
  text: string,
  member: (id: number) => string | null | undefined,
  walk: CompoundWalk,
): { key: string | undefined; cyclic: boolean; height: number } {
  const head = stepRecordHead(text);
  const kind = head === null ? 'none' : keyedKind(text.slice(head.typeStart, head.typeEnd).toUpperCase());
  if (kind !== 'compound') {
    const mode: Keyed = kind === 'leaf' || kind === 'derivedUnit' ? kind : 'none';
    const leaf = normalise(text, member, mode, false, walk);
    return { key: leaf.key, cyclic: false, height: leaf.maxChildHeight };
  }
  if (walk.ancestors.includes(id)) return { key: undefined, cyclic: true, height: 0 };
  const cached = walk.memo.get(id);
  if (cached !== undefined) {
    if (walk.ancestors.length + cached.height > MAX_COMPOUND_DEPTH) {
      walk.unverified = true;
      return { key: undefined, cyclic: false, height: 0 };
    }
    return { key: cached.digest, cyclic: false, height: cached.height };
  }
  if (walk.ancestors.length >= MAX_COMPOUND_DEPTH || walk.visits >= MAX_COMPOUND_VISITS) {
    walk.unverified = true;
    return { key: undefined, cyclic: false, height: 0 };
  }
  walk.visits++;
  walk.ancestors.push(id);
  let child: { key: string; cyclic: boolean; maxChildHeight: number };
  try {
    child = normalise(text, member, 'compound', false, walk);
  } finally {
    walk.ancestors.pop();
  }
  if (walk.unverified) return { key: undefined, cyclic: child.cyclic, height: 0 };
  const height = 1 + child.maxChildHeight;
  const digest = `~${deterministicGlobalId(child.key)}`;
  if (!child.cyclic) walk.memo.set(id, { digest, height });
  return { key: digest, cyclic: child.cyclic, height };
}

/** A type's property set as its key, GlobalId left out, members included; undefined for anything else. */
function typeSetKey(text: string, member: (id: number) => string | null | undefined, walk: CompoundWalk): string | undefined {
  const head = stepRecordHead(text);
  const kind = head === null ? 'none' : keyedKind(text.slice(head.typeStart, head.typeEnd).toUpperCase());
  return kind === 'members' || kind === 'orderedMembers'
    ? normalise(text, member, kind, true, walk).key
    : undefined;
}

function normalise(
  record: string,
  member: (id: number) => string | null | undefined,
  keyed: Keyed,
  withoutGlobalId: boolean,
  walk: CompoundWalk,
): { key: string; cyclic: boolean; maxChildHeight: number } {
  let out = '';
  let depth = 0;
  let set: string[] | undefined; // a keyed SET member list, sorted when it closes
  let setStart = 0;
  let attribute = 0;
  let cyclic = false;
  let maxChildHeight = 0;
  const keyedHere = () => keyed === 'members' || keyed === 'orderedMembers' || keyed === 'compound'
    ? depth >= 2
    : keyed === 'leaf' || keyed === 'derivedUnit'
      ? depth >= 1
      : keyed === 'typeSets' && depth >= 2 && attribute === HAS_PROPERTY_SETS;
  const isSetList = () => keyed === 'members' || keyed === 'compound' || keyed === 'derivedUnit' || keyed === 'typeSets';
  const append = (chunk: string) => {
    if (chargeBytes(walk, utf8ByteLength(chunk))) out += chunk;
  };
  for (let i = 0; i < record.length && !walk.unverified;) {
    const code = record.charCodeAt(i);
    const past = skipStepTrivia(record, i);
    if (past !== i) { // whitespace and comments; an unclosed comment runs to the end
      i = past === -1 ? record.length : past;
    } else if (code === 0x27) { // a string literal, by its decoded text
      const end = stepStringLiteralEnd(record, i);
      if (withoutGlobalId && depth === 1 && attribute === 0) append(PLACEHOLDER);
      else append(end === -1 ? record.slice(i) : `'${decodeStepStringLiteral(record.slice(i + 1, end - 1)).replaceAll("'", "''")}'`);
      i = end === -1 ? record.length : end;
    } else if (code === 0x24) { // `$`: kept distinct from `#` inside leaf properties/units
      append(keyed === 'leaf' || keyed === 'derivedUnit' ? '$' : PLACEHOLDER);
      i++;
    } else if (code === 0x23 && isDigit(record.charCodeAt(i + 1))) { // `#n`
      const start = ++i;
      while (isDigit(record.charCodeAt(i))) i++;
      if (!keyedHere()) {
        append(PLACEHOLDER);
      } else {
        const id = Number(record.slice(start, i));
        const text = member(id);
        if (text === null) {
          walk.unverified = true;
          continue;
        }
        if (keyed === 'leaf' || keyed === 'derivedUnit') {
          const resolved = unitRefKey(id, text, member, walk);
          if (resolved !== undefined) {
            if (resolved.height > maxChildHeight) maxChildHeight = resolved.height;
            append(`#{${resolved.digest}}`);
          }
        } else {
          // A set's member recurses into compound properties/quantities (memoized and bounded);
          // a type's set keys its own members, anything else a type names there is a position.
          let key: string | undefined;
          if (text !== undefined) {
            if (keyed === 'typeSets') {
              key = typeSetKey(text, member, walk);
            } else {
              const resolved = memberKey(id, text, member, walk);
              if (resolved.cyclic) cyclic = true;
              if (resolved.height > maxChildHeight) maxChildHeight = resolved.height;
              key = resolved.key;
            }
          }
          if (!walk.unverified) append(text === undefined ? MISSING_MEMBER : key === undefined ? PLACEHOLDER : `#{${key}}`);
        }
      }
    } else {
      const end = numberAt(record, i);
      if (end !== -1) {
        const num = numberKey(record.slice(i, end), walk);
        if (!walk.unverified) append(num);
        i = end;
      } else if (set !== undefined && depth === 2 && (code === 0x2c || code === 0x29)) { // a SET member ends
        set.push(out.slice(setStart));
        out = out.slice(0, setStart);
        if (code === 0x29) {
          const joined = `${set.sort().join(',')})`;
          if (chargeBytes(walk, Math.max(0, set.length))) out += joined; // commas + ')'
          set = undefined;
          depth--;
        }
        i++;
      } else {
        if (code === 0x28 && ++depth === 2 && keyedHere() && isSetList()) {
          set = [];
          setStart = out.length + 1;
        } else if (code === 0x29) depth--;
        else if (code === 0x2c && depth === 1) attribute++;
        append(code >= 0x61 && code <= 0x7a ? String.fromCharCode(code - 0x20) : record[i]);
        i++;
      }
    }
  }
  return { key: out, cyclic, maxChildHeight };
}
