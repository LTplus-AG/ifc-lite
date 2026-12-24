/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Batch byte-level extraction of IfcRoot metadata (GlobalId, Name, Description,
 * ObjectType) in one forward pass per entity and one TextDecoder call per column.
 */

import type { EntityRef } from './types.js';
import { decodeIfcString } from '@ifc-lite/encoding';
import { skipStringLiteral } from './step-lexing.js';
import { findArgumentListOpen } from './step-record-boundary.js';
import { EntityExtractor } from './entity-extractor.js';
import { getRootAttrIndices } from './columnar-parser-root-attributes.js';

export interface BatchRootMetadata {
    globalId: string;
    name: string | undefined;
    description: string;
    objectType: string;
}

export type ByteRange = [number, number] | null;

export interface QuotedRootRanges {
    globalId: ByteRange;
    name: ByteRange;
    description: ByteRange;
    objectType: ByteRange;
}

function isWhitespace(b: number): boolean {
    return b === 0x20 || b === 0x09 || b === 0x0A || b === 0x0D || b === 0x0C || b === 0x0B;
}

function decodeQuotedRaw(raw: string): string {
    if (!raw) return '';
    return raw.includes("'") || raw.includes('\\')
        ? decodeIfcString(raw.replace(/''/g, "'"))
        : raw;
}

/** Does `ref`'s byte range contain a `/*` comment opener? */
function hasCommentOpener(buffer: Uint8Array, ref: EntityRef): boolean {
    const end = ref.byteOffset + ref.byteLength - 1;
    for (let p = ref.byteOffset; p < end; p++) {
        if (buffer[p] === 0x2f && buffer[p + 1] === 0x2a) return true;
    }
    return false;
}

/**
 * Single forward scan over one STEP record extracting quoted string byte ranges
 * for GlobalId, Name, Description and ObjectType at their schema-declared slots.
 */
export function findQuotedRootRanges(
    buffer: Uint8Array,
    entityStart: number,
    entityLen: number,
    gidIndex: number,
    nameIndex: number,
    descIndex: number,
    objTypeIndex: number,
): QuotedRootRanges {
    const out: QuotedRootRanges = { globalId: null, name: null, description: null, objectType: null };
    const maxSlot = Math.max(gidIndex, nameIndex, descIndex, objTypeIndex);
    if (maxSlot < 0) return out;
    const end = entityStart + entityLen;
    const open = findArgumentListOpen(buffer, entityStart, end);
    if (open < 0) return out;

    let pos = open + 1;
    let slot = 0;
    while (pos < end && slot <= maxSlot) {
        while (pos < end && isWhitespace(buffer[pos])) pos++;
        const wantGid = slot === gidIndex;
        const wantName = slot === nameIndex;
        const wantDesc = slot === descIndex;
        const wantObj = slot === objTypeIndex;
        if ((wantGid || wantName || wantDesc || wantObj) && pos < end && buffer[pos] === 0x27 /* ' */) {
            const close = skipStringLiteral(buffer, pos, end);
            const range: [number, number] = [pos + 1, close < 0 ? end : close - 1];
            if (wantGid) out.globalId = range;
            if (wantName) out.name = range;
            if (wantDesc) out.description = range;
            if (wantObj) out.objectType = range;
            if (close < 0) break;
            pos = close;
        }
        if (slot === maxSlot) break;
        // Advance to the next top-level comma.
        let depth = 0;
        while (pos < end) {
            const ch = buffer[pos];
            if (ch === 0x27 /* ' */) {
                const next = skipStringLiteral(buffer, pos, end);
                if (next < 0) return out;
                pos = next;
                continue;
            }
            if (ch === 0x28) depth++;
            else if (ch === 0x29) {
                if (depth === 0) return out;
                depth--;
            } else if (ch === 0x2C && depth === 0) {
                pos++;
                slot++;
                break;
            }
            pos++;
        }
    }
    return out;
}

function packAndDecode(buffer: Uint8Array, ranges: Array<[number, number]>): string[] {
    let total = 0;
    for (let i = 0; i < ranges.length; i++) total += (ranges[i][1] - ranges[i][0]) + 1;
    const buf = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < ranges.length; i++) {
        const [s, e] = ranges[i];
        if (e > s) {
            buf.set(buffer.subarray(s, e), offset);
            offset += e - s;
        }
        buf[offset++] = 0;
    }
    return new TextDecoder().decode(buf.subarray(0, offset)).split('\0');
}

/**
 * Batch extract schema-declared GlobalId, Name, Description and ObjectType
 * for many entities using 4 TextDecoder.decode() calls total.
 */
export async function batchExtractRootMetadata(
    buffer: Uint8Array,
    refs: EntityRef[],
    yieldIfNeeded?: () => Promise<void>,
    schemaVersion?: string,
): Promise<Map<number, BatchRootMetadata>> {
    const result = new Map<number, BatchRootMetadata>();
    if (refs.length === 0) return result;
    const CHUNK_SIZE = 2048;

    const gidRanges: Array<[number, number]> = [];
    const nameRanges: Array<[number, number]> = [];
    const descRanges: Array<[number, number]> = [];
    const objRanges: Array<[number, number]> = [];
    // `null` ($) vs `[start, start]` ('') both concatenate to zero bytes,
    // so capture the distinction here before it is lost (#4930).
    const nameFound: boolean[] = [];
    const commentSuspect: boolean[] = [];

    for (let i = 0; i < refs.length; i++) {
        if (yieldIfNeeded && (i & (CHUNK_SIZE - 1)) === 0) await yieldIfNeeded();
        const ref = refs[i];
        const schema = getRootAttrIndices(ref.type, schemaVersion);
        const gidIndex = schema.known ? schema.globalId : 0;
        const nameIndex = schema.known ? schema.name : 2;
        const descIndex = schema.known ? schema.description : 3;
        const objIndex = schema.known ? schema.objectType : 4;
        const found = findQuotedRootRanges(
            buffer, ref.byteOffset, ref.byteLength, gidIndex, nameIndex, descIndex, objIndex,
        );
        gidRanges.push(found.globalId ?? [0, 0]);
        nameRanges.push(found.name ?? [0, 0]);
        descRanges.push(found.description ?? [0, 0]);
        objRanges.push(found.objectType ?? [0, 0]);
        nameFound.push(found.name !== null);
        const missed = (gidIndex >= 0 && found.globalId === null)
            || (nameIndex >= 0 && found.name === null)
            || (descIndex >= 0 && found.description === null)
            || (objIndex >= 0 && found.objectType === null);
        commentSuspect.push(missed && hasCommentOpener(buffer, ref));
    }

    const gids = packAndDecode(buffer, gidRanges);
    const names = packAndDecode(buffer, nameRanges);
    const descs = packAndDecode(buffer, descRanges);
    const objs = packAndDecode(buffer, objRanges);

    for (let i = 0; i < refs.length; i++) {
        if (yieldIfNeeded && (i & (CHUNK_SIZE - 1)) === 0) await yieldIfNeeded();
        result.set(refs[i].expressId, {
            globalId: decodeQuotedRaw(gids[i] || ''),
            name: nameFound[i] ? decodeQuotedRaw(names[i] || '') : undefined,
            description: decodeQuotedRaw(descs[i] || ''),
            objectType: decodeQuotedRaw(objs[i] || ''),
        });
    }

    let fallback: EntityExtractor | undefined;
    for (let i = 0; i < refs.length; i++) {
        if (!commentSuspect[i]) continue;
        const ref = refs[i];
        const entity = (fallback ??= new EntityExtractor(buffer)).extractEntity(ref);
        const attrs = entity?.attributes ?? [];
        const enumIdx = entity?.enumAttrIndices;
        const schema = getRootAttrIndices(ref.type, schemaVersion);
        const readStr = (idx: number): string | undefined => {
            if (idx < 0) return undefined;
            const raw = attrs[idx];
            if (typeof raw !== 'string') return undefined;
            if (!schema.known && enumIdx !== undefined && enumIdx.includes(idx)) return undefined;
            return raw;
        };
        result.set(ref.expressId, {
            globalId: readStr(schema.known ? schema.globalId : 0) ?? '',
            name: readStr(schema.known ? schema.name : 2),
            description: readStr(schema.known ? schema.description : 3) ?? '',
            objectType: readStr(schema.known ? schema.objectType : 4) ?? '',
        });
    }

    return result;
}

/**
 * Batch extract schema-declared GlobalId and Name for many entities.
 * Preserves the legacy `{ globalId, name }` return shape and raw GlobalId slice.
 */
export async function batchExtractGlobalIdAndName(
    buffer: Uint8Array,
    refs: EntityRef[],
    yieldIfNeeded?: () => Promise<void>,
    schemaVersion?: string,
): Promise<Map<number, { globalId: string; name: string | undefined }>> {
    const result = new Map<number, { globalId: string; name: string | undefined }>();
    if (refs.length === 0) return result;
    const CHUNK_SIZE = 2048;

    const gidRanges: Array<[number, number]> = [];
    const nameRanges: Array<[number, number]> = [];
    const nameFound: boolean[] = [];
    const commentSuspect: boolean[] = [];

    for (let i = 0; i < refs.length; i++) {
        if (yieldIfNeeded && (i & (CHUNK_SIZE - 1)) === 0) await yieldIfNeeded();
        const ref = refs[i];
        const schema = getRootAttrIndices(ref.type, schemaVersion);
        const gidIndex = schema.known ? schema.globalId : 0;
        const nameIndex = schema.known ? schema.name : 2;
        const found = findQuotedRootRanges(buffer, ref.byteOffset, ref.byteLength, gidIndex, nameIndex, -1, -1);
        gidRanges.push(found.globalId ?? [0, 0]);
        nameRanges.push(found.name ?? [0, 0]);
        nameFound.push(found.name !== null);
        commentSuspect.push(((gidIndex >= 0 && found.globalId === null) || (nameIndex >= 0 && found.name === null)) && hasCommentOpener(buffer, ref));
    }

    const gids = packAndDecode(buffer, gidRanges);
    const names = packAndDecode(buffer, nameRanges);

    for (let i = 0; i < refs.length; i++) {
        if (yieldIfNeeded && (i & (CHUNK_SIZE - 1)) === 0) await yieldIfNeeded();
        result.set(refs[i].expressId, {
            globalId: gids[i] || '',
            name: nameFound[i] ? decodeQuotedRaw(names[i] || '') : undefined,
        });
    }

    let fallback: EntityExtractor | undefined;
    for (let i = 0; i < refs.length; i++) {
        if (!commentSuspect[i]) continue;
        const ref = refs[i];
        const attrs = (fallback ??= new EntityExtractor(buffer)).extractEntity(ref)?.attributes ?? [];
        const schema = getRootAttrIndices(ref.type, schemaVersion);
        const globalId = attrs[schema.known ? schema.globalId : 0];
        const name = attrs[schema.known ? schema.name : 2];
        result.set(ref.expressId, {
            globalId: typeof globalId === 'string' ? globalId : '',
            name: typeof name === 'string' ? name : undefined,
        });
    }

    return result;
}
