/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Low-level buffer attribute utilities for columnar parsing.
 *
 * Pure functions that operate on raw Uint8Array buffers to extract
 * STEP entity attributes without TextDecoder overhead.
 */

import { isIndexableExpressId } from './express-id.js';
import { opensComment, skipComment, skipGap, skipStringLiteral, skipTrivia } from './step-lexing.js';
import { findArgumentListOpen } from './step-record-boundary.js';
export { batchExtractGlobalIdAndName, batchExtractRootMetadata, type BatchRootMetadata } from './batch-root-attributes.js';

/**
 * Find the byte range of a quoted string at a specific attribute position in STEP entity bytes.
 * Returns [start, end) byte offsets (excluding quotes), or null if not found.
 *
 * @param buffer - The IFC file buffer
 * @param entityStart - byte offset of the entity
 * @param entityLen - byte length of the entity
 * @param attrIndex - 0-based attribute index (0=GlobalId, 2=Name)
 */
export function findQuotedAttrRange(
    buffer: Uint8Array,
    entityStart: number,
    entityLen: number,
    attrIndex: number,
): [number, number] | null {
    const end = entityStart + entityLen;
    const open = findArgumentListOpen(buffer, entityStart, end);
    if (open < 0) return null;
    let pos = open + 1;

    // Skip commas to reach the target attribute. A string literal is skipped
    // whole by step-lexing's `skipStringLiteral`, the one rule for where a
    // literal ends: `''` and a `\S\` PAGE operand are text, so the comma in
    // `'Para \S\' 5'` is not a separator (#7589).
    if (attrIndex > 0) {
        let toSkip = attrIndex;
        let depth = 0;
        while (pos < end && toSkip > 0) {
            const ch = buffer[pos];
            if (ch === 0x27 /* ' */) {
                const next = skipStringLiteral(buffer, pos, end);
                if (next < 0) return null;
                pos = next;
                continue;
            }
            if (ch === 0x28) depth++;
            else if (ch === 0x29) depth--;
            else if (ch === 0x2C && depth === 0) toSkip--;
            pos++;
        }
    }

    // Skip whitespace — including \n/\r: STEP records may wrap attributes
    // across source lines, so a quoted attr can start on a new line
    // (schependomlaan storey/covering-type names). Form feed (0x0C) and
    // vertical tab (0x0B) are included too, kept in sync with isSpaceByte
    // in step-lexing.ts (#3733): without them, a GlobalId/Name preceded by
    // either byte silently fails to match here and this function returns
    // null, the same drop shape the entity scanners had.
    while (pos < end && (buffer[pos] === 0x20 || buffer[pos] === 0x09 || buffer[pos] === 0x0A || buffer[pos] === 0x0D || buffer[pos] === 0x0C || buffer[pos] === 0x0B)) pos++;

    // Check for quoted string
    if (pos >= end || buffer[pos] !== 0x27 /* ' */) return null;
    // The literal ends where `skipStringLiteral` says (#7589); an
    // unterminated one runs to the record's end, as it always has.
    const close = skipStringLiteral(buffer, pos, end);
    return [pos + 1, close < 0 ? end : close - 1];
}

/**
 * True unless the attribute at `attrIndex` is the IFC "not present" token
 * `$`. False (not true) when the record's attribute list is too short to
 * reach `attrIndex` at all, matching how `entity.get(N).is_some_and(|a|
 * !a.is_null())` reads a missing attribute on the Rust export side
 * (`rust/processing/src/data_model/rows/mod.rs`) — an absent slot means "no value", not
 * "assume present".
 *
 * Used for `Representation` (index 6) on `IfcProduct` descendants: GlobalId,
 * OwnerHistory, Name, Description, ObjectType, ObjectPlacement,
 * Representation — `IfcProduct` is the last ancestor in the chain to declare
 * an attribute before this one, so every subtype (`IfcElement`, `IfcWall`,
 * `IfcBuildingElementProxy`, `IfcSpatialElement`, …) inherits `Representation`
 * at this exact position; subtypes only append attributes after it. Callers
 * are responsible for only calling this on an `IfcProduct` descendant.
 *
 * ISO 10303-21 allows a `/* ... *\/` comment anywhere whitespace is legal,
 * including between attributes and right before the target value — a
 * comma inside an earlier comment must not count as a delimiter either, or
 * the scan lands on the wrong slot entirely. Both `skipCommas` (below) and
 * the final approach to `attrIndex` use `step-lexing.ts`'s comment-aware
 * `skipTrivia`/`opensComment`/`skipComment` — the same helpers the
 * tokenizer uses — rather than a second, partial comment lexer: a raw
 * six-byte whitespace test here previously read `,/* omitted *\/$,` as
 * landing ON the `/` and reported the attribute present (#4725 review).
 */
export function hasAttrValueAt(
    buffer: Uint8Array,
    entityStart: number,
    entityLen: number,
    attrIndex: number,
): boolean {
    const end = entityStart + entityLen;
    const open = findArgumentListOpen(buffer, entityStart, end);
    if (open < 0) return false;
    let pos = skipCommas(buffer, open + 1, end, attrIndex);
    const trivia = skipTrivia(buffer, pos, end);
    pos = trivia.next;
    if (trivia.stop || pos >= end) return false;
    return buffer[pos] !== 0x24 /* $ */;
}

/**
 * Skip N commas at depth 0 in STEP bytes.
 *
 * Comment-aware: a `/* ... *\/` comment is legal wherever whitespace is
 * legal in a record's attribute list, so a comma or quote INSIDE one must
 * not be read as a delimiter or a string opener. Comments are skipped
 * whole via `step-lexing.ts`'s `opensComment`/`skipComment` (the same
 * comment scanner the tokenizer uses) before the comma/paren/quote checks
 * run, so `(...,#165,/* a, b *\/$,...)` still lands the `$` at the slot
 * right after `#165`, not one early from the comma inside the comment.
 */
export function skipCommas(buffer: Uint8Array, start: number, end: number, count: number): number {
    let pos = start;
    let remaining = count;
    let depth = 0;
    while (pos < end && remaining > 0) {
        const ch = buffer[pos];
        // A literal is skipped whole by the shared rule, so a `\S\` PAGE
        // operand does not end it early (#7589); one that never closes runs
        // to `end`, as the toggle it replaced did.
        if (ch === 0x27) {
            const next = skipStringLiteral(buffer, pos, end);
            pos = next < 0 ? end : next;
            continue;
        }
        if (opensComment(buffer, pos, end)) {
            const next = skipComment(buffer, pos, end);
            pos = next < 0 ? end : next;
            continue;
        }
        if (ch === 0x28) depth++;
        else if (ch === 0x29) depth--;
        else if (ch === 0x2C && depth === 0) remaining--;
        pos++;
    }
    return pos;
}

/** Read a #ID entity reference as a number. Returns -1 if not an entity ref. */
export function readRefId(buffer: Uint8Array, pos: number, end: number): [number, number] {
    // Kept in sync with isSpaceByte in step-lexing.ts (#3733): form feed
    // (0x0C) and vertical tab (0x0B) are legal separators too, or a ref
    // preceded by either silently reads as "no reference here" (-1).
    while (pos < end && (buffer[pos] === 0x20 || buffer[pos] === 0x09 || buffer[pos] === 0x0A || buffer[pos] === 0x0D || buffer[pos] === 0x0C || buffer[pos] === 0x0B)) pos++;
    if (pos < end && buffer[pos] === 0x23) {
        pos++;
        let num = 0;
        while (pos < end && buffer[pos] >= 0x30 && buffer[pos] <= 0x39) {
            num = num * 10 + (buffer[pos] - 0x30);
            pos++;
        }
        // `num * 10 + digit` overflows to Infinity only past ~309 digits, but
        // it stops meaning anything long before that: doubles lose integer
        // precision past 2^53 (~16 digits), so `#100000000000000001` and
        // `#100000000000000002` accumulate to the SAME value, and the 32-bit
        // express-id columns below truncate anything above 2^32 so that
        // `#4294967297` lands on `#1`. `isIndexableExpressId` is the single
        // home for that bound (express-id.ts, #3395).
        // Guarding at each accumulator (here, and both `StepTokenizer` scans,
        // and the inline scan worker) rather than only when the entity is
        // extracted: this is the byte-level path that builds the
        // property/relationship indexes, so an unguarded overflow here keyed a
        // pset under a record the entity index had already refused —
        // `extractPropertiesOnDemand(store, Infinity)` returned a real pset for
        // an entity whose own GlobalId and Name were unreadable.
        //
        // `-1` is this function's existing "no reference here" sentinel and
        // every caller already tests it (`if (relating < 0) return null`,
        // `if (id >= 0) ids.push(id)`). `pos` is still returned advanced past
        // the digits so scanning continues from the right place.
        if (!isIndexableExpressId(num)) return [-1, pos];
        return [num, pos];
    }
    return [-1, pos];
}

/**
 * Read a list of entity refs (#id1,#id2,...) or a single #id. Returns [ids, newPos, next]:
 * `newPos` is where reading stopped (a list's `)`, or after a bare ref); `next` is the
 * position after the value, or -1 unless it is a plain list of `#id`/`$` members, one comma
 * apart, ending at its own `)`: the relationship reader then records no edges for the record
 * (#9192, see `endsSlot`). `ids` is unchanged.
 */
export function readRefList(buffer: Uint8Array, pos: number, end: number, allowNull = true): [number[], number, number] {
    // Trivia includes `/* ... */` comments (#7785); one that never closes runs to `end`.
    const start = skipGap(buffer, pos, end);
    pos = start < 0 ? end : start;
    const ids: number[] = [];

    if (pos < end && buffer[pos] === 0x28) {
        pos++;
        // `member`: at the start or after a comma, so a member comes next.
        let plain = true, member = true, empty = true;
        while (pos < end && buffer[pos] !== 0x29) {
            const next = skipGap(buffer, pos, end);
            if (next < 0) { pos = end; break; }
            pos = next;
            if (pos >= end || buffer[pos] === 0x29) break;
            const b = buffer[pos];
            if (b === 0x2C) {
                if (member) plain = false;
                member = true;
                pos++;
                continue;
            }
            if (!member) plain = false;
            member = empty = false;
            if (b === 0x23) {
                const [id, np] = readRefId(buffer, pos, end);
                if (id >= 0) ids.push(id);
                if (id <= 0) plain = false; // `#0`/`#` read as 0, past 2^32 as -1: no entity (#9192)
                pos = np;
            } else if (b === 0x27) {
                plain = false;
                const next = skipStringLiteral(buffer, pos, end);
                pos = next < 0 ? end : next;
            } else {
                if (b !== 0x24 || !allowNull) plain = false;
                pos++;
            }
        }
        if (member && !empty) plain = false;
        return [ids, pos, plain && pos < end && buffer[pos] === 0x29 ? pos + 1 : -1];
    }
    if (pos < end && buffer[pos] === 0x23) {
        const [id, np] = readRefId(buffer, pos, end);
        if (id >= 0) ids.push(id);
        return [ids, np, id > 0 ? np : -1]; // a bare `#0` or `#` names no entity (#9192)
    }
    return [ids, pos, pos];
}
