/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one TypeScript reader of `IfcRelDefinesByProperties.RelatingPropertyDefinition`
 * (attribute 5), the byte-level twin of Rust's `AttributeValue::as_ref_members`
 * plus `DecodedEntity::get_refs` (`rust/core/src/schema_gen.rs`, #7681).
 *
 * The attribute is `IfcPropertySetDefinitionSelect`, a SELECT of an entity and
 * of the defined type `IfcPropertySetDefinitionSet` (a `SET OF` entity). It
 * therefore appears in three spellings, all read here:
 *
 *   `#20`                                      a single reference
 *   `(#20,#22)`                                a bare set, as most exporters write it
 *   `IFCPROPERTYSETDEFINITIONSET((#20,#22))`   the typed form ISO 10303-21 requires
 *                                              for a defined type inside a SELECT
 *
 * The shared vectors in `rust/core/tests/fixtures/property_definition_refs_vectors.json`
 * pin this reader and the Rust one to the same answers
 * (`property-definition-refs.parity.test.ts`).
 *
 * Semantics, identical to Rust:
 *  - A typed value `NAME(a, b)` names references only when NAME is exactly
 *    `IFCPROPERTYSETDEFINITIONSET` (case-insensitive). With ONE argument that
 *    is itself a list it is unwrapped to that set; otherwise its direct
 *    arguments are the members (`IFCPROPERTYSETDEFINITIONSET(#20)`). Any
 *    other typed value names none, whether it wraps a set (`IFCOTHERSET((#20))`)
 *    or one reference (`IFCLABEL(#20)`), alone or inside the definition set
 *    (`IFCPROPERTYSETDEFINITIONSET(IFCLABEL(#20))`, #14169).
 *  - Members that are not entity references are skipped; nothing is read out
 *    of a nested list, a typed value or a string literal.
 *  - No references at all, or a record that does not tokenize (unbalanced
 *    parentheses, an unterminated string or comment, nesting past 256, a value
 *    not followed by `,` or `)`), reads as no references, which drops the
 *    relationship as Rust does. Only this attribute is checked, not the rest
 *    of the record.
 */

import { readRefId, skipCommas } from './columnar-parser-attributes.js';
import { findArgumentListOpen } from './step-record-boundary.js';
import { isKeywordByte, isSpaceByte, opensComment, skipGap as skipTrivia, skipStringLiteral } from './step-lexing.js';
import type { IfcSourceBytes } from './source-bytes.js';
import type { EntityRef } from './types.js';

/** Same bound as `MAX_NESTING_DEPTH` in rust/core/src/parser/tokenizer.rs. */
const MAX_NESTING_DEPTH = 256;

const KEYWORD = 'IFCPROPERTYSETDEFINITIONSET';
/**
 * A decoded typed value's name: an IFC defined-type name. Narrower than
 * `EntityExtractor`'s typed-value pattern on purpose, so a plain set whose first
 * member is a string (`('bad',#32)`, decoded `['bad', 32]`) stays a set.
 */
const TYPE_NAME = /^IFC[A-Z0-9_]+$/i;
/** A member that is not an entity reference: a string, number, enum, `*`. */
const OTHER = -1;
/** An empty `$` member: no reference, and no decoder reads one as a reference. */
const NULL = -2;

interface Typed { definitionSet: boolean; args: Value[] }
/** An entity id (>= 0), `OTHER`, `NULL`, a list, or a typed value. */
type Value = number | Value[] | Typed;

function isDefinitionSetName(buffer: Uint8Array, start: number, stop: number): boolean {
    if (stop - start !== KEYWORD.length) return false;
    for (let i = 0; i < KEYWORD.length; i++) {
        const b = buffer[start + i];
        if ((b >= 0x61 && b <= 0x7a ? b - 0x20 : b) !== KEYWORD.charCodeAt(i)) return false;
    }
    return true;
}

/** Items of `( ... )` starting AFTER the `(`. Returns the next position, or -1. */
function readItems(buffer: Uint8Array, pos: number, end: number, depth: number, into: Value[]): number {
    pos = skipTrivia(buffer, pos, end);
    if (pos < 0 || pos >= end) return -1;
    if (buffer[pos] === 0x29) return pos + 1;
    for (;;) {
        const next = readValue(buffer, pos, end, depth, into);
        if (next < 0) return -1;
        pos = skipTrivia(buffer, next, end);
        if (pos < 0 || pos >= end) return -1;
        if (buffer[pos] === 0x29) return pos + 1;
        if (buffer[pos] !== 0x2c) return -1;
        pos = skipTrivia(buffer, pos + 1, end);
        if (pos < 0) return -1;
    }
}

/** Read one value at `pos`, pushing it onto `into`. Returns the next position, or -1. */
function readValue(buffer: Uint8Array, pos: number, end: number, depth: number, into: Value[]): number {
    if (depth > MAX_NESTING_DEPTH) return -1;
    pos = skipTrivia(buffer, pos, end);
    if (pos < 0 || pos >= end) return -1;
    const b = buffer[pos];
    if (b === 0x23) {
        const [id, next] = readRefId(buffer, pos, end);
        if (next === pos) return -1;
        into.push(id >= 0 ? id : OTHER);
        return next;
    }
    if (b === 0x28) {
        const items: Value[] = [];
        const next = readItems(buffer, pos + 1, end, depth + 1, items);
        if (next < 0) return -1;
        into.push(items);
        return next;
    }
    if (b === 0x27 || b === 0x22) {
        let next: number;
        if (b === 0x27) next = skipStringLiteral(buffer, pos, end);
        else {
            next = pos + 1;
            while (next < end && buffer[next] !== 0x22) next++;
            next = next < end ? next + 1 : -1;
        }
        if (next < 0) return -1;
        into.push(OTHER);
        return next;
    }
    if ((b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a)) {
        let nameEnd = pos;
        while (nameEnd < end && isKeywordByte(buffer[nameEnd])) nameEnd++;
        const open = skipTrivia(buffer, nameEnd, end);
        if (open < 0 || open >= end || buffer[open] !== 0x28) return -1;
        const args: Value[] = [];
        const next = readItems(buffer, open + 1, end, depth + 1, args);
        if (next < 0) return -1;
        into.push({ definitionSet: isDefinitionSetName(buffer, pos, nameEnd), args });
        return next;
    }
    // `$`, `*`, `.ENUM.`, a number: one opaque member.
    let next = pos + 1;
    while (next < end) {
        const c = buffer[next];
        if (c === 0x2c || c === 0x29 || c === 0x28 || c === 0x27 || isSpaceByte(c) || opensComment(buffer, next, end)) break;
        next++;
    }
    into.push(b === 0x24 && next === pos + 1 ? NULL : OTHER);
    return next;
}

/**
 * Entity ids named by the attribute value starting at `pos`, in written order
 * (a repeated id stays repeated, like Rust's `get_refs`; the store boundary
 * decides whether to collapse it). Empty when the value holds none.
 */
export function readPropertyDefinitionRefs(buffer: Uint8Array, pos: number, end: number): number[] {
    return readPropertyDefinitionValue(buffer, pos, end)?.ids ?? [];
}

/**
 * {@link readPropertyDefinitionRefs} plus the position after the value, so the
 * relationship reader can check the record ends there (#9192). `null` when
 * the value does not tokenize or is not followed by `,` or `)`.
 *
 * `plain` is false when a member of the value is anything other than a
 * reference or an empty `$`: a nested list, a typed value, a string, a number.
 * `ids` still skips such members, as Rust's `get_refs` does, but the
 * relationship reader records no edges for the record (#9192): a full read
 * decodes `14` and `'#14'` as references, and the graph would not hold
 * exactly the references the record names.
 */
export function readPropertyDefinitionValue(
    buffer: Uint8Array,
    pos: number,
    end: number,
): { ids: number[]; plain: boolean; next: number } | null {
    const parsed: Value[] = [];
    const next = readValue(buffer, pos, end, 0, parsed);
    if (next < 0) return null;
    // The value must be followed by the next attribute or the record's own `)`.
    // A set missing its `)` otherwise swallows the record's, and a record Rust
    // refuses to decode would still yield references here.
    const after = skipTrivia(buffer, next, end);
    if (after < 0 || after >= end || (buffer[after] !== 0x2c && buffer[after] !== 0x29)) return null;
    const value = parsed[0];

    let members: Value[];
    if (typeof value === 'number') {
        return { ids: value >= 0 ? [value] : [], plain: value > 0 || value === NULL, next };
    } else if (Array.isArray(value)) {
        members = value;
    } else {
        // Only the definition set is unwrapped, and only round a set or its direct
        // arguments: any other typed value, outside or inside it, names no reference (#14169).
        const only = value.args.length === 1 && Array.isArray(value.args[0]) ? value.args[0] : null;
        members = !value.definitionSet ? [] : only ?? value.args;
    }
    const ids: number[] = [];
    // A typed value other than a definition set (`IFCLABEL(#24,#25)`) is no reference list:
    // a full read does not take its arguments as the definitions (#9192)
    let plain = Array.isArray(value) || value.definitionSet;
    for (const member of members) {
        if (typeof member === 'number' && member >= 0) ids.push(member);
        // `#0` and a bare `#` read as 0 and name no entity: a full read refuses on them (#9192)
        if (member !== NULL && !(typeof member === 'number' && member > 0)) plain = false;
    }
    return { ids, plain, next };
}

/** `[NAME, value]` with an IFC type name: how `EntityExtractor` decodes `NAME(value)`. */
function isDecodedTyped(value: unknown): value is [string, unknown] {
    return Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && TYPE_NAME.test(value[0]);
}

function numericRef(value: unknown): number | null {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * The same read over an already DECODED attribute value, for the readers that
 * hold `entity.attributes[5]` rather than record bytes. A decoded typed value
 * is `[NAME, value]` (`EntityExtractor` mirrors the Rust tokenizer), so the
 * rule is the byte reader's: unwrap `[IFCPROPERTYSETDEFINITIONSET, [set]]` to
 * the set and `[IFCPROPERTYSETDEFINITIONSET, ref]` to the reference, read no
 * reference from any other typed value, outside or inside the definition set
 * (#14169), and otherwise keep the direct members; skip anything that is not
 * a reference.
 *
 * `readRef` says what a reference looks like in the caller's values: the
 * default accepts the parsed numeric ids; a caller whose records also carry
 * authored `'#123'` tokens passes its own reader. Written order, repeats kept.
 *
 * Known divergence: a decoded reference is a bare number, so the default
 * `readRef` cannot tell `#1500` from a stray `1500` (`(#20,1.5E3,#22)` reads
 * as `[20,1500,22]`; the byte reader and Rust give `[20,22]`). A caller whose
 * values may hold such scalars passes a `readRef` that also checks the number
 * names an entity, as `current-type-quantities.ts` does. Likewise a decoded
 * typed value is `[NAME, value]`, so only a two-item list whose first item is
 * a string spelled like an IFC type name (`('IFCX',#20)`) is taken for the
 * typed value `IFCX(#20)`; a plain set such as `('bad',#20)` is read as a set,
 * as Rust and the byte reader read it.
 */
export function propertyDefinitionRefsOfValue(
    value: unknown,
    readRef: (member: unknown) => number | null = numericRef,
): number[] {
    const single = readRef(value);
    if (single !== null) return [single];
    if (!Array.isArray(value)) return [];
    let members: unknown[] = value;
    if (isDecodedTyped(value)) {
        // A typed value: only the definition set names references, and not
        // through another typed value inside it (#14169).
        const inner = value[1];
        if (value[0].toUpperCase() !== KEYWORD || isDecodedTyped(inner)) return [];
        members = Array.isArray(inner) ? inner : [inner];
    }
    const ids: number[] = [];
    for (const member of members) {
        const id = readRef(member);
        if (id !== null) ids.push(id);
    }
    return ids;
}

/** Read raw `RelatingPropertyDefinition` references from one source `IfcRelDefinesByProperties` record. */
export function readSourcePropertyDefinitionValue(source: IfcSourceBytes | Uint8Array, ref: EntityRef) {
    const rec = source.slice(ref.byteOffset, ref.byteOffset + ref.byteLength);
    const open = findArgumentListOpen(rec, 0, rec.byteLength);
    if (open < 0) return null;
    const pos = skipCommas(rec, open + 1, rec.byteLength, 5);
    return readPropertyDefinitionValue(rec, pos, rec.byteLength);
}
