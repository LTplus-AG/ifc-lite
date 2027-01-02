/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { safeUtf8Decode } from '@ifc-lite/data';
import { decodeIfcString } from '@ifc-lite/encoding';
import { getDescriptionAttributeIndex, getObjectTypeAttributeIndex } from './worker-schema-facts.js';
import { skipCommas } from './columnar-parser-attributes.js';
import { skipGap, skipStringLiteral } from './step-lexing.js';
import { findArgumentListOpen } from './step-record-boundary.js';

const MAX_PLAIN_BYTES = 128;
const MAX_DECODE_CACHE = 1024;

function advanceTo(
    bytes: Uint8Array,
    end: number,
    open: number,
    resumePos: number,
    resumeSlot: number,
    targetSlot: number,
): number {
    if (resumePos >= 0 && resumeSlot >= 0 && targetSlot > resumeSlot) {
        const delta = targetSlot - resumeSlot;
        if (delta === 1 && resumePos < end && bytes[resumePos] === 0x2c) return resumePos + 1;
        return skipCommas(bytes, resumePos, end, delta);
    }
    const start = open + 1;
    return targetSlot === 0 ? start : skipCommas(bytes, start, end, targetSlot);
}

function advanceNext(bytes: Uint8Array, pos: number, end: number, delta: number): number {
    if (pos >= end || bytes[pos] === 0x29) return end;
    if (delta === 1 && bytes[pos] === 0x2c) return pos + 1;
    return skipCommas(bytes, pos, end, delta);
}

/**
 * Single-walk reader for `Description` and `ObjectType` on columnar records.
 * Caches both schema slot indices per class as one packed integer, resumes from
 * a caller's prior slot cursor (typically after `Name` at slot 2), decodes
 * plain ASCII literals inline without `TextDecoder` or `decodeIfcString`, and
 * memoises repeated escaped raw values up to {@link MAX_DECODE_CACHE} per parse.
 * Results are written to {@link description} and {@link objectType} so each row
 * allocates no wrapper object.
 */
export class RootTextReader {
    description = '';
    objectType = '';
    private nextPos = 0;
    private readonly slots = new Map<string, number>();
    private readonly codes: number[] = [];
    private readonly decodeCache = new Map<string, string>();
    private readonly schema: string | undefined;

    constructor(schema: string | undefined) {
        this.schema = schema;
    }

    private packedSlots(type: string): number {
        let packed = this.slots.get(type);
        if (packed === undefined) {
            const descSlot = getDescriptionAttributeIndex(type, this.schema);
            const objTypeSlot = getObjectTypeAttributeIndex(type);
            packed = (descSlot + 1) | ((objTypeSlot + 1) << 8);
            this.slots.set(type, packed);
        }
        return packed;
    }

    private readSlot(bytes: Uint8Array, pos: number, end: number): string {
        const start = skipGap(bytes, pos, end);
        if (start < 0 || start >= end) {
            this.nextPos = end;
            return '';
        }
        const first = bytes[start];
        if (first !== 0x27 /* ' */) {
            this.nextPos = (first === 0x24 || first === 0x2a) ? start + 1 : start;
            return '';
        }

        const litStart = start + 1;
        const limit = Math.min(end, litStart + MAX_PLAIN_BYTES + 1);
        const codes = this.codes;
        let p = litStart;
        let plain = false;
        for (; p < limit; p++) {
            const b = bytes[p];
            if (b === 0x27) {
                if (p + 1 < end && bytes[p + 1] === 0x27) break;
                plain = true;
                break;
            }
            if (b === 0 || b === 0x5c || b >= 0x80) break;
            codes[p - litStart] = b;
        }

        if (plain) {
            const after = p + 1;
            const tail = after < end && (bytes[after] === 0x2c || bytes[after] === 0x29)
                ? after
                : skipGap(bytes, after, end);
            if (tail < 0 || tail >= end || (bytes[tail] !== 0x2c && bytes[tail] !== 0x29)) {
                this.nextPos = after;
                return '';
            }
            this.nextPos = tail;
            const len = p - litStart;
            if (len === 0) return '';
            if (codes.length !== len) codes.length = len;
            return String.fromCharCode(...codes);
        }

        const after = skipStringLiteral(bytes, start, end);
        if (after < 0) {
            this.nextPos = end;
            return '';
        }
        const tail = after < end && (bytes[after] === 0x2c || bytes[after] === 0x29)
            ? after
            : skipGap(bytes, after, end);
        if (tail < 0 || tail >= end || (bytes[tail] !== 0x2c && bytes[tail] !== 0x29)) {
            this.nextPos = after;
            return '';
        }
        this.nextPos = tail;

        let hasBackslash = false;
        let hasQuote = false;
        const litEnd = after - 1;
        for (let q = p; q < litEnd; q++) {
            const b = bytes[q];
            if (b === 0x5c) hasBackslash = true;
            else if (b === 0x27) hasQuote = true;
            if (hasBackslash && hasQuote) break;
        }

        // Decode the whole literal so an initial U+FEFF inside the quotes is data.
        const raw = safeUtf8Decode(bytes, start, after).slice(1, -1);
        if (!hasBackslash && !hasQuote) return raw;
        const cached = this.decodeCache.get(raw);
        if (cached !== undefined) return cached;
        const unquoted = hasQuote ? raw.replace(/''/g, "'") : raw;
        const decoded = hasBackslash ? decodeIfcString(unquoted) : unquoted;
        if (this.decodeCache.size < MAX_DECODE_CACHE) {
            this.decodeCache.set(raw, decoded);
        }
        return decoded;
    }

    /** Read both Description and ObjectType in one forward pass. Pass `open = -2`
     *  when the argument-list `(` has not been located yet, or `-1` if absent. */
    read(
        type: string,
        bytes: Uint8Array,
        offset: number,
        length: number,
        open = -2,
        resumePos = -1,
        resumeSlot = -1,
    ): void {
        const packed = this.packedSlots(type);
        if (packed === 0) {
            this.description = '';
            this.objectType = '';
            return;
        }
        const end = offset + length;
        const paren = open === -2 ? findArgumentListOpen(bytes, offset, end) : open;
        if (paren < 0) {
            this.description = '';
            this.objectType = '';
            return;
        }
        const descSlot = (packed & 0xff) - 1;
        const objTypeSlot = (packed >> 8) - 1;

        if (descSlot >= 0 && objTypeSlot === descSlot + 1) {
            const pos = advanceTo(bytes, end, paren, resumePos, resumeSlot, descSlot);
            this.description = this.readSlot(bytes, pos, end);
            const next = advanceNext(bytes, this.nextPos, end, 1);
            this.objectType = next < end ? this.readSlot(bytes, next, end) : '';
            return;
        }
        if (descSlot >= 0 && objTypeSlot < 0) {
            const pos = advanceTo(bytes, end, paren, resumePos, resumeSlot, descSlot);
            this.description = this.readSlot(bytes, pos, end);
            this.objectType = '';
            return;
        }
        if (descSlot < 0) {
            const pos = advanceTo(bytes, end, paren, resumePos, resumeSlot, objTypeSlot);
            this.description = '';
            this.objectType = this.readSlot(bytes, pos, end);
            return;
        }
        if (descSlot === objTypeSlot) {
            const pos = advanceTo(bytes, end, paren, resumePos, resumeSlot, descSlot);
            const value = this.readSlot(bytes, pos, end);
            this.description = value;
            this.objectType = value;
            return;
        }
        if (descSlot < objTypeSlot) {
            const pos = advanceTo(bytes, end, paren, resumePos, resumeSlot, descSlot);
            this.description = this.readSlot(bytes, pos, end);
            const next = advanceNext(bytes, this.nextPos, end, objTypeSlot - descSlot);
            this.objectType = next < end ? this.readSlot(bytes, next, end) : '';
            return;
        }
        const pos = advanceTo(bytes, end, paren, resumePos, resumeSlot, objTypeSlot);
        this.objectType = this.readSlot(bytes, pos, end);
        const next = advanceNext(bytes, this.nextPos, end, descSlot - objTypeSlot);
        this.description = next < end ? this.readSlot(bytes, next, end) : '';
    }

    readDescriptionOnly(type: string, bytes: Uint8Array, offset: number, length: number): string {
        const descSlot = (this.packedSlots(type) & 0xff) - 1;
        if (descSlot < 0) return '';
        const end = offset + length;
        const paren = findArgumentListOpen(bytes, offset, end);
        if (paren < 0) return '';
        const pos = descSlot === 0 ? paren + 1 : skipCommas(bytes, paren + 1, end, descSlot);
        return this.readSlot(bytes, pos, end);
    }
}

export function createRootTextReader(schema: string | undefined): RootTextReader {
    return new RootTextReader(schema);
}

/** Use the model's layout once per class. A resource such as IfcMaterial
 * can declare Description outside the IfcRoot prefix or omit it entirely. */
export function createDescriptionReader(schema: string | undefined) {
    const reader = createRootTextReader(schema);
    return (type: string, bytes: Uint8Array, offset: number, length: number): string =>
        reader.readDescriptionOnly(type, bytes, offset, length);
}

export type DescriptionReader = ReturnType<typeof createDescriptionReader>;
