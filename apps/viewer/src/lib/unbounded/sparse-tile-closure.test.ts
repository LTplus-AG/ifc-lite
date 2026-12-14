/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EntityBlockIndex } from './entity-block-index.js';
import { scoutLookup, sparseReads } from './sparse-tile-closure.js';

const MiB = 1024 * 1024;
const base = 53 * 2 ** 30 + 17;

function blocks(rows: [number, number, number, number][]) {
  const index = new EntityBlockIndex();
  for (const [low, high, start, bytes] of rows) {
    index.appendBatch(Uint32Array.of(low), Uint32Array.of(high),
      Uint32Array.of(start >>> 0), Uint32Array.of(Math.floor(start / 2 ** 32)), Uint32Array.of(bytes));
  }
  index.finalize();
  return index;
}

describe('sparse tile reads (#13165)', () => {
  it('retains complete source records across 2 MiB and coalesces only within 4 MiB', () => {
    const index = blocks([
      [4, 4, base, 3 * MiB],
      [1, 3, base + 3 * MiB + 20, MiB - 20],
      [7, 9, base + 4 * MiB, 256],
    ]);
    const budget = { bytes: 5 * MiB, probes: { remaining: 100 } };
    assert.deepEqual(sparseReads(index, Uint32Array.of(1, 2, 4, 6, 9), budget), [
      { start: base, byteLength: 4 * MiB },
      { start: base + 4 * MiB, byteLength: 256 },
    ]);
    assert.equal(budget.bytes, MiB - 256);
  });

  it('charges overlap, oversized records and cumulative read work before file I/O', () => {
    const index = blocks([[1, 8, base, 20], [3, 14, base + 40, 12], [20, 20, base + 100, 4 * MiB + 1]]);
    const budget = { bytes: 64, probes: { remaining: 1 } };
    assert.throws(() => sparseReads(index, Uint32Array.of(5), budget), /lookup budget/);
    budget.probes.remaining = 100;
    assert.throws(() => sparseReads(index, Uint32Array.of(20), budget), /4 MiB/);
    assert.deepEqual(sparseReads(index, Uint32Array.of(5), budget), [{ start: base, byteLength: 52 }]);
    assert.throws(() => sparseReads(index, Uint32Array.of(1), budget), /read budget/);
  });

  it('does not detach the scout index or confuse a material selection with its association', async () => {
    const lookup = scoutLookup({
      typeKeys: Uint32Array.of(24, 11), typeVals: Uint32Array.of(60, 61),
      matKeys: Uint32Array.of(24), matVals: Uint32Array.of(40),
      styleKeys: Uint32Array.of(25, 24, 11), styleVals: Uint32Array.of(31, 32, 15),
      voidKeys: Uint32Array.of(8), voidVals: Uint32Array.of(48),
    });
    const first = await lookup(Uint32Array.of(24));
    assert.deepEqual(first.typeVals, Uint32Array.of(60));
    assert.deepEqual(first.styleVals, Uint32Array.of(32));
    assert.deepEqual(first.matVals, Uint32Array.of(40));
    structuredClone(first, { transfer: [first.styleVals.buffer, first.matKeys.buffer] });
    const second = await lookup(Uint32Array.of(8, 24, 25));
    assert.deepEqual(second.styleVals, Uint32Array.of(31, 32));
    assert.deepEqual(second.matKeys, Uint32Array.of(24));
    assert.deepEqual(second.voidVals, Uint32Array.of(48));
  });
});
