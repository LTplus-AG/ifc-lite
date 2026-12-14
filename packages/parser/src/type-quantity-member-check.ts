/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { QuantityType } from '@ifc-lite/data';
import { QUANTITY_TYPE_MAP } from './columnar-parser-indexes.js';

export interface QuantityMemberRecord {
    readonly type: string;
    readonly attributes: readonly unknown[];
}

/**
 * Validate a top-level member of a type `IfcElementQuantity.Quantities` list
 * with the rules shared by view and strict source reads. Returns a refusal
 * reason when invalid, or `null` when valid.
 */
export function typeQuantityMemberRefusal(
    quantity: QuantityMemberRecord | null | undefined,
    admitComplex: boolean,
): string | null {
    // Complex groups have HasQuantities in the simple quantity's Unit slot.
    if (admitComplex && quantity?.type.toUpperCase() === 'IFCPHYSICALCOMPLEXQUANTITY') return null;
    const typeUpper = quantity?.type.toUpperCase();
    const kind = typeUpper !== undefined ? QUANTITY_TYPE_MAP[typeUpper] : undefined;
    if (!quantity || kind === undefined) return 'Native type quantity class is unavailable or unsupported';
    const attrs = quantity.attributes ?? [];
    const unit = attrs[2];
    if (unit !== null && (typeof unit !== 'number' || !Number.isSafeInteger(unit) || unit <= 0)) {
        return 'Native quantity unit reference is unreadable';
    }
    if (typeof attrs[0] !== 'string' || !attrs[0]) {
        return 'Native type quantity name is unavailable';
    }
    const value = attrs[3];
    if (typeof value !== 'number' || !Number.isFinite(value) || (value < 0 && kind !== QuantityType.Number)) {
        return 'Native type quantity value is unavailable';
    }
    return null;
}
