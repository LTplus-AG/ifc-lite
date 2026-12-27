/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { safeUtf8Decode } from '@ifc-lite/data';
import { decodeIfcString } from '@ifc-lite/encoding';
import { resolveAttributeNamesForSchema } from './ifc-schema.js';
import { skipCommas } from './columnar-parser-attributes.js';
import { skipStringLiteral, skipTrivia } from './step-lexing.js';
import { findArgumentListOpen } from './step-record-boundary.js';

/** Use the model's layout once per class. A resource such as IfcMaterial
 * can declare Description outside the IfcRoot prefix or omit it entirely. */
export function createDescriptionReader(schema: string | undefined) {
    const slots = new Map<string, number>();
    return (type: string, bytes: Uint8Array, offset: number, length: number): string => {
        let slot = slots.get(type);
        if (slot === undefined) {
            // Only unknown vendor classes inherit the root reader's slot 3 fallback.
            slot = resolveAttributeNamesForSchema(type, schema)?.indexOf('Description') ?? 3;
            slots.set(type, slot);
        }
        if (slot < 0) return '';
        const end = offset + length;
        const open = findArgumentListOpen(bytes, offset, end);
        if (open < 0) return '';
        const start = skipTrivia(bytes, skipCommas(bytes, open + 1, end, slot), end);
        if (start.stop || start.next >= end || bytes[start.next] !== 0x27) return '';
        const after = skipStringLiteral(bytes, start.next, end);
        if (after < 0) return '';
        const tail = skipTrivia(bytes, after, end);
        if (tail.stop || tail.next >= end || (bytes[tail.next] !== 0x2c && bytes[tail.next] !== 0x29)) return '';
        // Decode the whole literal so an initial U+FEFF inside the quotes is data.
        const raw = safeUtf8Decode(bytes, start.next, after).slice(1, -1);
        return decodeIfcString(raw.replace(/''/g, "'"));
    };
}

export type DescriptionReader = ReturnType<typeof createDescriptionReader>;
