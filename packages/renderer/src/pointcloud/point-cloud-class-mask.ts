/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, you can obtain one at https://mozilla.org/MPL/2.0/. */

/** Number of u32 words in the 256-bit LAS class-visibility mask. */
export const CLASS_MASK_WORDS = 8;

/**
 * Snapshot the class mask in the uniform layout. Missing or non-finite words
 * default to all-visible. A legacy number supplies only the first word.
 */
export function normalizeClassMask(mask: number | ArrayLike<number> | undefined): Uint32Array {
  const out = new Uint32Array(CLASS_MASK_WORDS).fill(0xFFFFFFFF);
  if (mask === undefined) return out;
  if (typeof mask === 'number') {
    out[0] = Number.isFinite(mask) ? mask >>> 0 : 0xFFFFFFFF;
    return out;
  }
  for (let i = 0; i < CLASS_MASK_WORDS && i < mask.length; i++) {
    const word = mask[i];
    if (Number.isFinite(word)) out[i] = word >>> 0;
  }
  return out;
}
