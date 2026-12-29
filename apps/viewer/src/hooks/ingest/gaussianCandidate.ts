/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which files can be a Gaussian capture at all. The loader asks this of every file, so it stays small: only for a
 * candidate does it load the admission (`gaussianAdmission.ts`) and the rest of the capture code, which use the same tests.
 */

/** GLB framing: the `glTF` magic and container version 2. The magic alone is not enough: a headerless
 * `.splat` whose first X coordinate has those bits (and whose Y is not 2's bits) stays a `.splat`. */
export function isGlbHead(head: ArrayBuffer | Uint8Array): boolean {
  const bytes = head instanceof Uint8Array ? head : new Uint8Array(head);
  return bytes.length >= 8 && bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46
    && new DataView(bytes.buffer, bytes.byteOffset, 8).getUint32(4, true) === 2;
}

/** The magic `parsePlyHeader` looks for. TextDecoder consumes a leading UTF-8 BOM, as it does there. */
export const hasPlyMagic = (head: ArrayBuffer): boolean => new TextDecoder().decode(head).startsWith('ply');

export const hasSplatName = (file: Pick<File, 'name'>): boolean => /\.splat$/i.test(file.name);

/** False only where `inspectGaussianAdmission` would answer `ordinary`. */
export const mayBeGaussianCapture = (file: Pick<File, 'name'>, head: ArrayBuffer): boolean =>
  isGlbHead(head) || hasPlyMagic(head) || hasSplatName(file);
