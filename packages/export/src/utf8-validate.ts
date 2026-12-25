/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * RFC 3629 UTF-8 byte-sequence validation over a `Uint8Array` range without
 * allocating a JS string (so multi-hundred-MB text artifacts never hit V8's
 * 512 MiB string ceiling). Returns the index past the valid sequence or -1 on
 * invalid UTF-8.
 */
export function advanceUtf8Char(bytes: Uint8Array, i: number, len: number): number {
  const b0 = bytes[i];
  if (b0 < 0x80) return i + 1;
  if (b0 >= 0xc2 && b0 <= 0xdf) {
    return i + 1 < len && (bytes[i + 1] & 0xc0) === 0x80 ? i + 2 : -1;
  }
  if (b0 === 0xe0) {
    return i + 2 < len && bytes[i + 1] >= 0xa0 && bytes[i + 1] <= 0xbf && (bytes[i + 2] & 0xc0) === 0x80
      ? i + 3 : -1;
  }
  if ((b0 >= 0xe1 && b0 <= 0xec) || (b0 >= 0xee && b0 <= 0xef)) {
    return i + 2 < len && (bytes[i + 1] & 0xc0) === 0x80 && (bytes[i + 2] & 0xc0) === 0x80 ? i + 3 : -1;
  }
  if (b0 === 0xed) {
    return i + 2 < len && bytes[i + 1] >= 0x80 && bytes[i + 1] <= 0x9f && (bytes[i + 2] & 0xc0) === 0x80
      ? i + 3 : -1;
  }
  if (b0 === 0xf0) {
    return i + 3 < len && bytes[i + 1] >= 0x90 && bytes[i + 1] <= 0xbf
      && (bytes[i + 2] & 0xc0) === 0x80 && (bytes[i + 3] & 0xc0) === 0x80 ? i + 4 : -1;
  }
  if (b0 >= 0xf1 && b0 <= 0xf3) {
    return i + 3 < len && (bytes[i + 1] & 0xc0) === 0x80
      && (bytes[i + 2] & 0xc0) === 0x80 && (bytes[i + 3] & 0xc0) === 0x80 ? i + 4 : -1;
  }
  if (b0 === 0xf4) {
    return i + 3 < len && bytes[i + 1] >= 0x80 && bytes[i + 1] <= 0x8f
      && (bytes[i + 2] & 0xc0) === 0x80 && (bytes[i + 3] & 0xc0) === 0x80 ? i + 4 : -1;
  }
  return -1;
}

/** Validate UTF-8 over `bytes[from..to)` without allocating a JS string. */
export function isValidUtf8Range(bytes: Uint8Array, from: number, to: number): boolean {
  let i = from;
  while (i < to) {
    if (bytes[i] < 0x80) { i++; continue; }
    const next = advanceUtf8Char(bytes, i, to);
    if (next < 0) return false;
    i = next;
  }
  return true;
}
