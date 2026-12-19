/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EntityBlockIndex } from './entity-block-index.js';
import { installTileClosure, sparseReads } from './sparse-tile-closure.js';

const stride = 64 * 1024;
const first = 2 ** 31 + 17;
const base = 53 * 2 ** 30 + 127;
const empty = new Uint32Array();
const lookup = async () => ({
  matKeys: empty, matVals: empty, typeKeys: empty, typeVals: empty,
  voidKeys: empty, voidVals: empty, styleKeys: empty, styleVals: empty,
});

// Fixed-width records with a single edge to the next ID. The two source
// blocks are adjacent, so the first read can cover both. Each later
// frontier has a new target in each block, independent of previous installs.
function chain(depth: number, invalid?: 'malformed' | 'order' | 'boundary') {
  const size = depth * stride;
  const bytes = new Uint8Array(2 * size);
  for (let i = 0; i < depth * 2; i++) {
    new DataView(bytes.buffer, i * stride).setUint32(0, first + i);
  }
  const index = new EntityBlockIndex();
  index.appendBatch(Uint32Array.of(first, first + depth), Uint32Array.of(first + depth - 1, first + 2 * depth - 1),
    Uint32Array.of(base >>> 0, (base + size) >>> 0), Uint32Array.of(13, 13), Uint32Array.of(size, size));
  index.finalize();
  const reads: number[] = [];
  class Source extends Blob {
    override get size() { return base + bytes.length; }
    override slice(start = 0, end = this.size) {
      assert.ok(start >= base && end <= this.size);
      reads.push(end - start);
      return new Blob([bytes.subarray(start - base, end - base)]);
    }
  }
  const installed = new Set<number>();
  const api = {
    sparseExpand(ids: Uint32Array, limit: number) {
      if (!limit) return ids.filter(id => !installed.has(id));
      return ids.filter(id => (id - first + 1) % depth !== 0).map(id => id + 1);
    },
    sparseInstallFiltered(chunk: Uint8Array, wanted: Uint32Array, lo: number, hi: number) {
      const pos = hi * 2 ** 32 + lo - base;
      assert.equal(pos % stride, 0);
      assert.equal(chunk.length % stride, 0);
      const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.length);
      for (let i = 0; i < chunk.length; i += stride) {
        const id = view.getUint32(i);
        assert.equal(id, first + (pos + i) / stride);
        if (wanted.includes(id)) installed.add(id);
      }
      return 0;
    },
    sparseMarkAbsent() { assert.fail('lost a reachable record'); },
    scanEntityIndexShard(chunk: Uint8Array) {
      const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.length);
      const ids = Uint32Array.from({ length: chunk.length / stride }, (_, i) => view.getUint32(i * stride));
      if (invalid === 'order') ids.reverse();
      return {
        ids, starts: ids.map((_, i) => i * stride + Number(invalid === 'boundary')),
        lengths: ids.map(() => stride), oversizedIdStarts: empty,
        malformedStarts: invalid === 'malformed' ? Uint32Array.of(1) : empty,
      };
    },
  };
  const run = () => installTileClosure(api, { file: new Source(), index, lookup }, Uint32Array.of(first, first + depth));
  return { run, installed, reads };
}

describe('bounded sparse tile rereads (#14286)', () => {
  it('follows both chains above 4 GiB without repeatedly reading the full blocks', async () => {
    // 24 frontiers * 3 MiB would exceed the unchanged 64 MiB closure budget.
    const { run, installed, reads } = chain(24);
    assert.equal((await run()).missingCount, 0);
    assert.equal(installed.size, 48);
    assert.equal(reads[0], 48 * stride);
    assert.ok(reads.reduce((sum, n) => sum + n, 0) <= 96 * stride);
  });

  for (const failure of ['malformed', 'boundary', 'order'] as const) {
    it('retains full reads for ambiguous ' + failure + ' data', async () => {
      const { run, installed, reads } = chain(3, failure);
      await run();
      assert.equal(installed.size, 6);
      assert.deepEqual(reads, Array(3).fill(6 * stride));
    });
  }

  it('still refuses a genuinely excessive set of distinct blocks', () => {
    const index = new EntityBlockIndex();
    const ids = Uint32Array.from({ length: 17 }, (_, i) => i + 1);
    index.appendBatch(ids, ids, ids.map(id => id * 4 * 1024 ** 2), ids.map(() => 0), ids.map(() => 4 * 1024 ** 2));
    index.finalize();
    assert.throws(() => sparseReads(index, ids, { bytes: 64 * 1024 ** 2, probes: { remaining: 262144 } }), /read budget/);
  });
});
