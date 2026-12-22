/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EntityBlockIndex } from './entity-block-index.js';
import { installTileClosure, isRecoverableClosureLimitError, findLenders, scoutLookup, sparseReads } from './sparse-tile-closure.js';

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

  it('keeps overlapping hits for unordered IDs without changing the input (#13165)', () => {
    const index = blocks([[1, 2, base, 12], [2, 3, base + MiB, 20]]);
    for (const batch of [[10, 1], [4, 1], [1, 10, 2, 2]]) {
      const ids = Uint32Array.from(batch);
      const expected = [{ start: base, byteLength: 12 }];
      if (batch.includes(2)) expected.push({ start: base + MiB, byteLength: 20 });
      const budget = { bytes: batch.includes(2) ? 32 : 12, probes: { remaining: 3 } };
      assert.deepEqual(sparseReads(index, ids, budget), expected);
      assert.deepEqual([...ids], batch);
      assert.equal(budget.bytes, 0);
    }
  });

  it('charges only candidate blocks for sparse IDs in a mostly disjoint index (#13884)', () => {
    const count = 262_144;
    const index = new EntityBlockIndex(count);
    const mins = Uint32Array.from({ length: count }, (_, i) => i + 1);
    const maxes = mins.slice();
    maxes[0] = 2;
    index.appendBatch(mins, maxes, Uint32Array.from(mins, id => (id - 1) * 256),
      new Uint32Array(count), new Uint32Array(count).fill(256));
    index.finalize();
    const ids = Uint32Array.from({ length: count / 8 }, (_, i) => i * 8 + 1);
    const budget = { bytes: 64 * MiB, probes: { remaining: count } };
    assert.deepEqual(sparseReads(index, ids, budget), Array.from({ length: 16 }, (_, i) => ({
      start: i * 4 * MiB, byteLength: 4 * MiB - 7 * 256,
    })));
    assert.equal(budget.probes.remaining, count - ids.length);
    assert.equal(budget.bytes, 16 * 7 * 256);

    // A single wide window selects the tree. Its other leaves are still sparse.
    const mixed = new EntityBlockIndex(count);
    maxes[0] = 21;
    mixed.appendBatch(mins, maxes, Uint32Array.from(mins, id => (id - 1) * 256),
      new Uint32Array(count), new Uint32Array(count).fill(256));
    mixed.finalize();
    const fresh = () => ({ bytes: 64 * MiB, probes: { remaining: count } });
    assert.deepEqual(sparseReads(mixed, ids, fresh()), sparseReads(index, ids, fresh()));
  });

  it('visits overlapping blocks once for a batch of high express IDs (#13165)', () => {
    // The Holter fixture has wide ranges followed by thousands of narrower
    // ranges. A prefix scan for each requested ID exhausts the lookup budget.
    const rows: [number, number, number, number][] = [[1, 90_000, base, 20]];
    for (let i = 2; i < 4096; i++) rows.push([i, i, base + 100 * i, 20]);
    rows.push([70_000, 71_000, base + MiB, 20], [70_100, 70_200, base + MiB + 100_000, 20]);
    const index = EntityBlockIndex.fromSerialized(blocks(rows).serialize());
    const ids = Uint32Array.from({ length: 201 }, (_, i) => 70_000 + i);
    const budget = { bytes: 60, probes: { remaining: 128 } };

    assert.deepEqual(sparseReads(index, ids, budget), [
      { start: base, byteLength: 20 },
      { start: base + MiB, byteLength: 20 },
      { start: base + MiB + 100_000, byteLength: 20 },
    ]);
    assert.equal(budget.bytes, 0);
    assert.deepEqual(index.findSpansForId(70_050), [
      { start: base + MiB, byteLength: 20 },
      { start: base, byteLength: 20 },
    ]);
    assert.deepEqual(index.findSpansForId(90_001), []);
  });

  it('does not detach the scout index or confuse a material selection with its association', async () => {
    const lookup = scoutLookup({
      typeKeys: Uint32Array.of(24, 11), typeVals: Uint32Array.of(60, 61),
      wholeKeys: new Uint32Array(0), wholeVals: new Uint32Array(0),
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

  it('caches distinct block payloads across closure rounds and delivers exact bytes without re-reading', async () => {
    const blockBytes = 256 * 1024;
    // Two distinct blocks separated by a >64 KiB gap so each block reads independently.
    const gapBytes = 128 * 1024;
    const blockA = new Uint8Array(blockBytes).fill(0x41);
    blockA[0] = 0x11; blockA[blockBytes - 1] = 0x22;
    const blockB = new Uint8Array(blockBytes).fill(0x42);
    blockB[0] = 0x33; blockB[blockBytes - 1] = 0x44;
    let slices = 0;
    const rawBlob = new Blob([blockA, new Uint8Array(gapBytes), blockB]);
    const file = new Proxy(rawBlob, {
      get(target, prop, receiver) {
        if (prop === 'slice') {
          return (start?: number, end?: number, contentType?: string) => {
            slices++;
            return target.slice(start, end, contentType);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const blockBStart = blockBytes + gapBytes;
    const index = blocks([
      [1, 100, 0, blockBytes],
      [200, 300, blockBStart, blockBytes],
    ]);
    const installed = new Set<number>();
    const observedPayloads: Array<{ wanted: number[]; head: number; mid: number; tail: number; len: number }> = [];
    // Round 1: #1 (blockA miss) -> #201 (blockB miss) -> #2 (blockA hit) -> #202 (blockB hit) -> #3 (blockA hit)
    const deps = new Map<number, number[]>([[1, [201]], [201, [2]], [2, [202]], [202, [3]]]);
    const api = {
      sparseExpand(ids: Uint32Array, depth: number) {
        if (depth === 0) return Uint32Array.from(Array.from(ids).filter(id => !installed.has(id)));
        const out: number[] = [];
        for (const id of ids) {
          for (const d of deps.get(id) ?? []) if (!installed.has(d)) out.push(d);
        }
        return Uint32Array.from(out);
      },
      sparseInstallFiltered(bytes: Uint8Array, wanted: Uint32Array) {
        observedPayloads.push({
          wanted: [...wanted], head: bytes[0]!, mid: bytes[1024]!, tail: bytes[bytes.length - 1]!, len: bytes.length,
        });
        for (const id of wanted) installed.add(id);
      },
      sparseMarkAbsent() {},
    };
    const emptySides = {
      voidKeys: new Uint32Array(0), voidVals: new Uint32Array(0),
      styleKeys: new Uint32Array(0), styleVals: new Uint32Array(0),
      matKeys: new Uint32Array(0), matVals: new Uint32Array(0),
      typeKeys: new Uint32Array(0), typeVals: new Uint32Array(0),
      wholeKeys: new Uint32Array(0), wholeVals: new Uint32Array(0),
    };
    const res = await installTileClosure(
      api as never,
      { file, index, lookup: async () => emptySides },
      Uint32Array.of(1),
    );
    assert.equal(res.missingCount, 0);
    assert.equal(slices, 2, 'each distinct 256 KiB block must be read from the Blob exactly once across all 5 rounds');
    assert.deepEqual([...installed].sort((a, b) => a - b), [1, 2, 3, 201, 202]);
    assert.deepEqual(observedPayloads, [
      { wanted: [1], head: 0x11, mid: 0x41, tail: 0x22, len: blockBytes },
      { wanted: [201], head: 0x33, mid: 0x42, tail: 0x44, len: blockBytes },
      { wanted: [2], head: 0x11, mid: 0x41, tail: 0x22, len: blockBytes },
      { wanted: [202], head: 0x33, mid: 0x42, tail: 0x44, len: blockBytes },
      { wanted: [3], head: 0x11, mid: 0x41, tail: 0x22, len: blockBytes },
    ], 'cached reuse rounds must pass the exact unmodified payload bytes for each block');
  });

  it('does not charge cached rereads to the 64 MiB read budget across a 24-step chain (#14286)', async () => {
    // Two adjacent 1.5 MiB blocks hold one dependency chain each. Every round
    // needs both blocks again, so 24 rounds would charge 72 MiB if repeated.
    const depth = 24, stride = 64 * 1024, first = 2 ** 31 + 17;
    const size = depth * stride;
    const bytes = new Uint8Array(2 * size);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < 2 * depth; i++) view.setUint32(i * stride, first + i);
    const index = blocks([
      [first, first + depth - 1, base, size],
      [first + depth, first + 2 * depth - 1, base + size, size],
    ]);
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
        const records = new DataView(chunk.buffer, chunk.byteOffset, chunk.length);
        for (let i = 0; i < chunk.length; i += stride) {
          const id = records.getUint32(i);
          assert.equal(id, first + (pos + i) / stride);
          if (wanted.includes(id)) installed.add(id);
        }
      },
      sparseMarkAbsent() { assert.fail('lost a reachable record'); },
    };
    const none = new Uint32Array(0);
    const { missingCount } = await installTileClosure(api as never, {
      file: new Source(), index,
      lookup: async () => ({
        voidKeys: none, voidVals: none, styleKeys: none, styleVals: none,
        matKeys: none, matVals: none, typeKeys: none, typeVals: none, wholeKeys: none, wholeVals: none,
      }),
    }, Uint32Array.of(first, first + depth));
    assert.equal(missingCount, 0);
    assert.equal(installed.size, 2 * depth);
    assert.equal(reads[0], 2 * size);
    assert.ok(reads.reduce((sum, n) => sum + n, 0) <= 4 * size);
  });

  describe('openings of a whole reach its parts (#845)', () => {
    /** Mesh nothing: every record is there and refers to nothing. */
    function close(products: number[], wholes: [part: number, whole: number][], voids: [host: number, opening: number][]) {
      const none = new Uint32Array(0);
      const column = (pairs: [number, number][], side: 0 | 1) => Uint32Array.from(pairs, pair => pair[side]);
      const visited = new Set<number>();
      const api = {
        sparseExpand(ids: Uint32Array, depth: number) {
          if (depth) for (const id of ids) visited.add(id);
          return none;
        },
      };
      const lookup = scoutLookup({
        wholeKeys: column(wholes, 0), wholeVals: column(wholes, 1),
        voidKeys: column(voids, 0), voidVals: column(voids, 1),
        styleKeys: none, styleVals: none, matKeys: none, matVals: none, typeKeys: none, typeVals: none,
      });
      return installTileClosure(api as never, { file: new Blob(), index: blocks([]), lookup }, Uint32Array.from(products))
        .then(({ voids: { keys, counts, values } }) => {
          let at = 0;
          const openings = Object.fromEntries(Array.from(keys, (key, i) => [key, [...values.subarray(at, at += counts[i]!)].sort((a, b) => a - b)]));
          return { openings, visited };
        });
    }

    it('gives a part its own openings and those of every whole above it, each once', async () => {
      const { openings, visited } = await close(
        [10, 11, 12],
        [[10, 20], [11, 20], [20, 30], [10, 21]],
        [[10, 1], [20, 2], [30, 3], [21, 2], [10, 3], [40, 4]],
      );
      assert.deepEqual(openings, { 10: [1, 2, 3], 11: [2, 3] });
      assert.deepEqual([1, 2, 3].filter(id => !visited.has(id)), [], 'the openings themselves join the tile');
      assert.deepEqual([4, 20, 21, 30].filter(id => visited.has(id)), [], 'a whole is not a geometry root of the tile');
    });

    it('names the wholes that lend openings, and no others', async () => {
      const none = new Uint32Array(0), lookup = scoutLookup({
        wholeKeys: Uint32Array.of(10, 11, 12, 20, 21, 13), wholeVals: Uint32Array.of(20, 21, 22, 30, 30, 13),
        voidKeys: Uint32Array.of(30, 12, 13), voidVals: Uint32Array.of(1, 2, 3),
        styleKeys: none, styleVals: none, matKeys: none, matVals: none, typeKeys: none, typeVals: none,
      });
      assert.deepEqual([...await findLenders(Uint32Array.of(10, 11, 12, 13), lookup)], [[10, [30]], [11, [30]], [12, []]], 'the only whole of #13 is itself');
    });

    it('stops asking for wholes when the rows are beyond the budget', async () => {
      let asked = 0;
      const none = new Uint32Array(0), rows = new Uint32Array(100_000);
      const lookup = async (ids: Uint32Array) => {
        asked++;
        return { voidKeys: none, voidVals: none, styleKeys: rows, styleVals: rows, matKeys: none, matVals: none,
          typeKeys: none, typeVals: none, wholeKeys: ids, wholeVals: ids.map(id => id + 1) };
      };
      assert.deepEqual([...await findLenders(Uint32Array.of(10), lookup)], [[10, [13]]]);
      assert.equal(asked, 3);
    });

    it('ends on a cycle of wholes', async () => {
      const { openings } = await close([10], [[10, 20], [20, 30], [30, 10], [30, 30]], [[30, 3], [20, 2]]);
      assert.deepEqual(openings, { 10: [2, 3] });
    });

    it('reports a limit instead of leaving the hole closed', async () => {
      const chain = Array.from({ length: 80 }, (_, i): [number, number] => [100 + i, 101 + i]);
      await assert.rejects(close([100], chain, [[180, 1]]), isRecoverableClosureLimitError);
      // Too many pairs for one batch, and fine for half of it.
      const parts = Array.from({ length: 32 }, (_, i) => 1000 + i);
      const wholes = parts.map((part): [number, number] => [part, 1]);
      const holes = Array.from({ length: 10_000 }, (_, i): [number, number] => [1, 10_000 + i]);
      await assert.rejects(close(parts, wholes, holes), isRecoverableClosureLimitError);
      assert.equal((await close(parts.slice(16), wholes, holes)).openings[1031]?.length, 10_000);
    });
  });
});
