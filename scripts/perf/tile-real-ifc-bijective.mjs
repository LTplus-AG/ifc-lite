/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * O(tile 0)-memory collision-free 128-bit GlobalId generator for 10 GB - 100 GB+
 * IFC tiling. Uses a 4-round 128-bit Feistel bijection over `(attempt, tile, seq)`
 * so generated GlobalIds across all tiles >= 1 are provably pairwise distinct
 * without retaining a multi-gigabyte hash table, and checks tile 0's reserved
 * source GlobalIds to guarantee zero overlap with the source file.
 */

const IFC_B64 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';
const IFC_B64_BYTES = Buffer.from(IFC_B64, 'ascii');
const GUID_ENCODE_SCRATCH = Buffer.allocUnsafe(22);

const FEISTEL_K0 = [0x9e3779b9, 0x85ebca6b, 0xc2b2ae35, 0x27d4eb2f];
const FEISTEL_K1 = [0x7f4a7c15, 0x165667b1, 0x2c1b3c6d, 0x297a2d39];

/** Write 128-bit `(w0, w1, w2, w3)` as a valid 22-byte ASCII IFC Base64 GlobalId into `buf` at `off`. */
export function encodeGuidWordsToBuffer(w0, w1, w2, w3, buf, off) {
  buf[off] = IFC_B64_BYTES[w0 >>> 30];
  buf[off + 1] = IFC_B64_BYTES[(w0 >>> 24) & 63];
  buf[off + 2] = IFC_B64_BYTES[(w0 >>> 18) & 63];
  buf[off + 3] = IFC_B64_BYTES[(w0 >>> 12) & 63];
  buf[off + 4] = IFC_B64_BYTES[(w0 >>> 6) & 63];
  buf[off + 5] = IFC_B64_BYTES[w0 & 63];
  buf[off + 6] = IFC_B64_BYTES[(w1 >>> 26) & 63];
  buf[off + 7] = IFC_B64_BYTES[(w1 >>> 20) & 63];
  buf[off + 8] = IFC_B64_BYTES[(w1 >>> 14) & 63];
  buf[off + 9] = IFC_B64_BYTES[(w1 >>> 8) & 63];
  buf[off + 10] = IFC_B64_BYTES[(w1 >>> 2) & 63];
  buf[off + 11] = IFC_B64_BYTES[((w1 & 3) << 4) | (w2 >>> 28)];
  buf[off + 12] = IFC_B64_BYTES[(w2 >>> 22) & 63];
  buf[off + 13] = IFC_B64_BYTES[(w2 >>> 16) & 63];
  buf[off + 14] = IFC_B64_BYTES[(w2 >>> 10) & 63];
  buf[off + 15] = IFC_B64_BYTES[(w2 >>> 4) & 63];
  buf[off + 16] = IFC_B64_BYTES[((w2 & 15) << 2) | (w3 >>> 30)];
  buf[off + 17] = IFC_B64_BYTES[(w3 >>> 24) & 63];
  buf[off + 18] = IFC_B64_BYTES[(w3 >>> 18) & 63];
  buf[off + 19] = IFC_B64_BYTES[(w3 >>> 12) & 63];
  buf[off + 20] = IFC_B64_BYTES[(w3 >>> 6) & 63];
  buf[off + 21] = IFC_B64_BYTES[w3 & 63];
}

export function encodeGuidWords(w0, w1, w2, w3) {
  encodeGuidWordsToBuffer(w0, w1, w2, w3, GUID_ENCODE_SCRATCH, 0);
  return GUID_ENCODE_SCRATCH.toString('ascii', 0, 22);
}

export function bijectiveGuidWords(tile, seq, attempt, out) {
  let l0 = ((0x4946 << 16) | (attempt & 0xffff)) >>> 0;
  let l1 = tile >>> 0;
  let r0 = Math.floor(seq / 0x100000000) >>> 0;
  let r1 = seq >>> 0;
  for (let round = 0; round < 4; round++) {
    let f0 = Math.imul((r0 ^ FEISTEL_K0[round]) >>> 0, 0x85ebca6b) >>> 0;
    let f1 = Math.imul((r1 ^ FEISTEL_K1[round]) >>> 0, 0xc2b2ae35) >>> 0;
    f0 = (f0 ^ (f0 >>> 16) ^ (f1 >>> 7) ^ Math.imul(f1 | 1, 0x9e3779b1)) >>> 0;
    f1 = (f1 ^ (f1 >>> 15) ^ (f0 >>> 9) ^ Math.imul(f0 | 1, 0x7feb352d)) >>> 0;
    const nl0 = r0, nl1 = r1;
    r0 = (l0 ^ f0) >>> 0;
    r1 = (l1 ^ f1) >>> 0;
    l0 = nl0;
    l1 = nl1;
  }
  out[0] = l0;
  out[1] = l1;
  out[2] = r0;
  out[3] = r1;
}

export class BijectiveGuidAllocator {
  constructor(sourceGuids) {
    this.sourceGuids = sourceGuids;
    this._words = new Uint32Array(4);
  }

  allocateToBuffer(tile, seq, buf, off) {
    const w = this._words;
    for (let attempt = 0; attempt < 65536; attempt++) {
      bijectiveGuidWords(tile, seq, attempt, w);
      if (!this.sourceGuids || !this.sourceGuids.hasWords(w[0], w[1], w[2], w[3])) {
        encodeGuidWordsToBuffer(w[0], w[1], w[2], w[3], buf, off);
        return;
      }
    }
    throw new Error(`Could not allocate bijective GlobalId for tile=${tile} seq=${seq}`);
  }

  allocate(tile, seq) {
    this.allocateToBuffer(tile, seq, GUID_ENCODE_SCRATCH, 0);
    return GUID_ENCODE_SCRATCH.toString('ascii', 0, 22);
  }
}
