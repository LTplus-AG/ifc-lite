/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Negative filter only: every supported name contains ASCII `ePSet_`. Any STEP
 * escape may encode part of that prefix, so a backslash always keeps the full
 * decoder. Matches anywhere (including comments/other attributes) also keep it;
 * only the canonical decoder decides whether Name actually identifies an ePSet.
 * Runs on resident sources and out-of-core block-compressed ones, so non-matching
 * property sets skip UTF-8 decoding and full STEP parsing.
 */
export function mayContainGeorefName(bytes: Uint8Array): boolean {
    for (let i = 0; i < bytes.length; i++) {
        const byte = bytes[i];
        if (byte === 0x5c) return true;
        if ((byte | 0x20) === 0x65 && i + 5 < bytes.length
            && (bytes[i + 1] | 0x20) === 0x70 && (bytes[i + 2] | 0x20) === 0x73
            && (bytes[i + 3] | 0x20) === 0x65 && (bytes[i + 4] | 0x20) === 0x74
            && bytes[i + 5] === 0x5f) return true;
    }
    return false;
}
