/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Low-level buffer attribute utilities for columnar parsing.
 *
 * Read STEP entity attributes directly from Uint8Array buffers.
 */

import type { RootTextReader } from './columnar-description.js';
import type { EntityRef } from './types.js';
import { safeUtf8Decode } from '@ifc-lite/data';
import { decodeIfcString } from '@ifc-lite/encoding';
import { isDerivedAttr } from './decoded-step-kind.js';
import { isIndexableExpressId } from './express-id.js';
import { isSpaceByte, opensComment, skipComment, skipGap, skipStringLiteral } from './step-lexing.js';
import { findArgumentListOpen } from './step-record-boundary.js';
import { EntityExtractor } from './entity-extractor.js';
import { getRootAttrIndices } from './root-attribute-indices.js';

/** Check for a comment opener only when a declared slot missed its quote. */
function hasCommentOpener(buffer: Uint8Array, ref: EntityRef): boolean {
    const end = ref.byteOffset + ref.byteLength - 1;
    for (let p = ref.byteOffset; p < end; p++) {
        if (buffer[p] === 0x2f && buffer[p + 1] === 0x2a) return true;
    }
    return false;
}

/**
 * Find the byte range of a quoted string at a specific attribute position in STEP entity bytes.
 * Returns [start, end) byte offsets (excluding quotes), or null if not found.
 *
 * @param buffer - The IFC file buffer
 * @param entityStart - byte offset of the entity
 * @param entityLen - byte length of the entity
 * @param attrIndex - 0-based attribute index (0=GlobalId, 2=Name)
 */
export function findQuotedAttrRange(buffer: Uint8Array, entityStart: number, entityLen: number, attrIndex: number): [number, number] | null {
    const end = entityStart + entityLen;
    return findQuotedAttrRangeAfterOpen(buffer, findArgumentListOpen(buffer, entityStart, end), end, attrIndex);
}

/** Same as {@link findQuotedAttrRange} when `open` (`(` offset) is already known. */
export function findQuotedAttrRangeAfterOpen(buffer: Uint8Array, open: number, end: number, attrIndex: number): [number, number] | null {
    if (open < 0) return null;
    const pos = quotedAttrStart(buffer, open + 1, end, attrIndex);
    if (pos < 0) return null;
    const close = skipStringLiteral(buffer, pos, end);
    return [pos + 1, close < 0 ? end : close - 1];
}

// Return the opening quote, -1 when absent, or -2 when a `/*` comment was seen
// outside a string literal so callers never trust a comment-blind slot cursor.
function quotedAttrStart(buffer: Uint8Array, pos: number, end: number, attrIndex: number): number {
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
                if (next < 0) return -1;
                pos = next;
                continue;
            }
            if (ch === 0x2f && pos + 1 < end && buffer[pos + 1] === 0x2a) return -2;
            if (ch === 0x28) depth++;
            else if (ch === 0x29) depth--;
            else if (ch === 0x2C && depth === 0) toSkip--;
            pos++;
        }
    }

    // Wrapped records and all six STEP whitespace bytes, including FF/VT (#3733).
    while (pos < end && isSpaceByte(buffer[pos])) pos++;
    if (pos < end && buffer[pos] === 0x27) return pos;
    return pos + 1 < end && buffer[pos] === 0x2f && buffer[pos + 1] === 0x2a ? -2 : -1;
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
export function hasAttrValueAt(buffer: Uint8Array, entityStart: number, entityLen: number, attrIndex: number): boolean {
    const end = entityStart + entityLen;
    return hasAttrValueAfterOpen(buffer, findArgumentListOpen(buffer, entityStart, end), end, attrIndex);
}

/** Same as {@link hasAttrValueAt} when `open` (`(` offset) is already known. */
export function hasAttrValueAfterOpen(buffer: Uint8Array, open: number, end: number, attrIndex: number): boolean {
    if (open < 0) return false;
    const pos = skipGap(buffer, skipCommas(buffer, open + 1, end, attrIndex), end);
    return pos >= 0 && pos < end && buffer[pos] !== 0x24 /* $ */;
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

const MAX_PLAIN_BYTES = 128;

/** One reader per column. After read(), next is -1 for a missing quote
 * or the resume offset. plain means the returned text needs no STEP decoding. */
class QuotedColumn {
    next = -1;
    plain = false;
    sawComment = false;
    private readonly codes: number[] = [];
    private pending?: string[];
    private head = 0;

    read(buffer: Uint8Array, start: number, end: number, slot: number, row: number): string {
        const quote = start < 0 || slot < 0 ? -1 : quotedAttrStart(buffer, start, end, slot);
        this.next = -1;
        this.plain = true;
        this.sawComment = quote === -2;
        const raw = quote < 0 ? '' : this.literal(buffer, quote, end, row);
        if (!this.pending && (this.plain || !raw.includes('\0'))) return raw;

        return this.shiftedValue(raw);
    }

    // The old columns were NUL-separated before splitting. A literal NUL
    // (malformed STEP) shifts later values, even through absent slots.
    private shiftedValue(raw: string): string {
        this.plain = false;
        const pending = (this.pending ??= []);
        if (raw.includes('\0')) {
            for (const part of raw.split('\0')) pending.push(part);
        } else {
            pending.push(raw);
        }
        const value = pending[this.head++];
        if (this.head >= 2048 && this.head * 2 >= pending.length) {
            this.pending = pending.slice(this.head);
            this.head = 0;
        }
        return value;
    }

    private literal(buffer: Uint8Array, quote: number, end: number, row: number): string {
        const start = quote + 1;
        // Bound both scratch space and fromCharCode's argument count. Bail
        // before any escape, so a PAGE quote operand can never look like a
        // closing quote here (#7589). Doubled quotes also go to the lexer.
        const limit = Math.min(end, start + MAX_PLAIN_BYTES + 1);
        const codes = this.codes;
        for (let pos = start; pos < limit; pos++) {
            const b = buffer[pos];
            if (b === 0x27) {
                if (pos + 1 < end && buffer[pos + 1] === 0x27) break;
                this.next = pos + 1;
                if (codes.length !== pos - start) codes.length = pos - start;
                return String.fromCharCode(...codes);
            }
            if (b === 0 || b === 0x5c || b >= 0x80) break;
            codes[pos - start] = b;
        }

        this.plain = false;
        const close = skipStringLiteral(buffer, quote, end);
        this.next = close < 0 ? end : close;
        const stop = close < 0 ? end : close - 1;
        const raw = safeUtf8Decode(buffer, start, stop);
        // A column-wide TextDecoder strips a BOM only at the very first
        // slot. safeUtf8Decode strips one on each call, so restore later ones.
        return row > 0 && stop - start >= 3 && buffer[start] === 0xef
            && buffer[start + 1] === 0xbb && buffer[start + 2] === 0xbf ? '\uFEFF' + raw : raw;
    }
}

type BatchRow = { globalId: string; name: string | undefined; description?: string; objectType?: string };

/** Extract identity fields and, for the entity table, Description and ObjectType in one walk. */
export async function batchExtractGlobalIdAndName(
    buffer: Uint8Array,
    refs: EntityRef[],
    yieldIfNeeded?: () => Promise<void>,
    readRootText?: RootTextReader,
): Promise<Map<number, BatchRow>> {
    const result = new Map<number, BatchRow>();
    const gids = new QuotedColumn();
    const names = new QuotedColumn();
    const suspects: EntityRef[] = [];

    for (let i = 0; i < refs.length; i++) {
        if (yieldIfNeeded && (i & 2047) === 0) await yieldIfNeeded();
        const ref = refs[i];
        const schema = getRootAttrIndices(ref.type);
        // Only unknown vendor types assume the IfcRoot layout (#7276).
        const gidIndex = schema.known ? schema.globalId : 0;
        const nameIndex = schema.known ? schema.name : 2;
        const end = ref.byteOffset + ref.byteLength;
        const open = gidIndex < 0 && nameIndex < 0 ? -2 : findArgumentListOpen(buffer, ref.byteOffset, end);
        const start = open < 0 ? -1 : open + 1;
        const globalId = gids.read(buffer, start, end, gidIndex, i);
        // A quoted first slot contains no top-level commas. Resume just
        // after it, still counting both delimiters on the way to Name.
        const resume = gidIndex === 0 && nameIndex > 0 && gids.next >= 0 ? gids.next : start;
        const raw = names.read(buffer, resume, end, nameIndex, i);
        const sawComment = gids.sawComment || names.sawComment;
        if (sawComment || (((gidIndex >= 0 && gids.next < 0) || (nameIndex >= 0 && names.next < 0))
            && hasCommentOpener(buffer, ref))) suspects.push(ref);

        // GlobalId stays raw. Only Name un-doubles quotes before decoding
        // directives. An explicit empty Name is distinct from $ (#4930).
        const name = names.next < 0 ? undefined
            : names.plain ? raw : decodeIfcString(raw.replace(/''/g, "'"));

        if (readRootText) {
            const useName = !sawComment && names.next >= 0 && nameIndex >= 0;
            const resumePos = sawComment ? -1 : (useName ? names.next : (gids.next >= 0 && gidIndex >= 0 ? gids.next : -1));
            readRootText.read(ref.type, buffer, ref.byteOffset, ref.byteLength, open, resumePos, useName ? nameIndex : gidIndex);
            result.set(ref.expressId, { globalId, name, description: readRootText.description, objectType: readRootText.objectType });
        } else {
            result.set(ref.expressId, { globalId, name });
        }
    }

    // Comment-suspect rows still win over plain duplicates, in input order.
    if (suspects.length) {
        const fallback = new EntityExtractor(buffer);
        for (const ref of suspects) {
            const attrs = fallback.extractEntity(ref)?.attributes ?? [];
            const schema = getRootAttrIndices(ref.type);
            const gidSlot = schema.known ? schema.globalId : 0;
            const nameSlot = schema.known ? schema.name : 2;
            const rawGid = gidSlot >= 0 ? attrs[gidSlot] : undefined;
            const rawName = nameSlot >= 0 ? attrs[nameSlot] : undefined;
            const globalId = typeof rawGid === 'string' && !isDerivedAttr(attrs, gidSlot) ? rawGid : '';
            const name = typeof rawName === 'string' && !isDerivedAttr(attrs, nameSlot) ? rawName : undefined;
            if (readRootText) {
                readRootText.read(ref.type, buffer, ref.byteOffset, ref.byteLength, -2, -1, -1);
                result.set(ref.expressId, { globalId, name, description: readRootText.description, objectType: readRootText.objectType });
            } else {
                result.set(ref.expressId, { globalId, name });
            }
        }
    }
    return result;
}
