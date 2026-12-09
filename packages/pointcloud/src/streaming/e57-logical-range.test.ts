/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import { BlobByteSource } from './blob-source.js';
import { readE57LogicalRange } from './e57-logical-range.js';

/** Two 16-byte pages: 12 payload bytes (0..11, 12..23) plus a 4-byte CRC each. */
function pagedSource(): BlobByteSource {
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 12; i++) {
    bytes[i] = i;
    bytes[16 + i] = 12 + i;
  }
  return new BlobByteSource(new Blob([bytes]));
}

describe('readE57LogicalRange (#5203)', () => {
  it('reads a range spanning a page boundary without the CRC bytes', async () => {
    const got = await readE57LogicalRange(pagedSource(), 10, 4, 16, undefined, { strict: true });
    expect([...got]).toEqual([10, 11, 12, 13]);
  });

  it('strict: a range past the end of the blob throws with expected and actual counts', async () => {
    await expect(readE57LogicalRange(pagedSource(), 20, 10, 16, undefined, { strict: true }))
      .rejects.toThrow('expects 10 bytes at logical offset 20, got 4 — file truncated?');
  });

  it('strict: an offset entirely past EOF on a truncated blob reports file truncation (#13042)', async () => {
    await expect(readE57LogicalRange(pagedSource(), 8_938_265_640, 3312, 1024, undefined, { strict: true }))
      .rejects.toThrow('E57: logical range read expects 3312 bytes at logical offset 8938265640, got 0 — file truncated?');
  });

  it('strict: a short read from a full-size source throws an I/O short-read error, not truncation (#13042)', async () => {
    // 22 physical bytes = 1 full 16-byte page (12 logical) + 6-byte trailing partial page (2 logical + 4 CRC).
    // Exact minimum physical size for logical [10, 14) is 22 bytes, even though (lastPage + 1) * pageSize = 32.
    const shortReadingSource = Object.assign(new BlobByteSource(new Blob([new Uint8Array(22)])), {
      async read() { return new Uint8Array(0); },
    });
    await expect(readE57LogicalRange(shortReadingSource, 10, 4, 16, undefined, { strict: true }))
      .rejects.toThrow('E57: logical range I/O short read expects 4 bytes at logical offset 10, got 0 (source size 22)');
  });

  it('rejects a non-finite or negative offset or length instead of returning an empty "success"', async () => {
    for (const [start, len] of [[0, Number.NaN], [Number.NaN, 4], [0, Infinity], [-1, 4], [0, -4]]) {
      await expect(readE57LogicalRange(pagedSource(), start, len, 16, undefined, { strict: true }))
        .rejects.toThrow('invalid logical range');
      await expect(readE57LogicalRange(pagedSource(), start, len, 16))
        .rejects.toThrow('invalid logical range');
    }
  });

  it('returns an empty buffer for a zero-length read in both strict and non-strict modes', async () => {
    expect([...await readE57LogicalRange(pagedSource(), 0, 0, 16, undefined, { strict: true })]).toEqual([]);
    expect([...await readE57LogicalRange(pagedSource(), 0, 0, 16)]).toEqual([]);
  });
});
