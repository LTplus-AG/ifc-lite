/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, expect, it } from 'vitest';
import * as ooc from './out-of-core.js';
import * as perfFlags from './perf-flags.js';
import type { OutOfCoreByteSource, OutOfCoreIndex, SparseFetchStats, SparseSourceApi } from './out-of-core.js';
const { batchRoots, buildVoidLookup, ensureSparseClosure, installChunk, findIndexRow, planReads, sabByteSource, SPARSE_FULL_CLOSURE } = ooc;

/** Records `#id` at the given offsets; ids ascending as the pre-pass index is. */
function indexOf(rows: Array<[id: number, start: number, length: number]>): OutOfCoreIndex {
  return {
    ids: Uint32Array.from(rows.map((row) => row[0])),
    starts: Uint32Array.from(rows.map((row) => row[1])),
    lengths: Uint32Array.from(rows.map((row) => row[2])),
  };
}

const newStats = (): SparseFetchStats => ({ rounds: 0, reads: 0, bytesRead: 0, records: 0, readMs: 0 });

describe('findIndexRow', () => {
  it('finds each id of an ascending column and rejects the gaps', () => {
    const ids = Uint32Array.from([3, 7, 8, 40]);
    expect([3, 7, 8, 40].map((id) => findIndexRow(ids, id))).toEqual([0, 1, 2, 3]);
    expect([0, 5, 39, 41].map((id) => findIndexRow(ids, id))).toEqual([-1, -1, -1, -1]);
    expect(findIndexRow(new Uint32Array(0), 1)).toBe(-1);
  });
});

describe('planReads', () => {
  const index = indexOf([[1, 0, 10], [2, 10, 10], [3, 500, 10], [4, 5000, 20], [5, 5020, 0]]);
  const plan = { gapBytes: 512, maxReadBytes: 1000 };

  it('merges records that sit within the gap into one read, in file order', () => {
    const { reads, absent } = planReads(index, Uint32Array.from([3, 1, 2]), plan);
    expect(absent.length).toBe(0);
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({ offset: 0, length: 20 + 480 + 10 });
    // [id, offset in the read, length] per record.
    expect([...reads[0].spans]).toEqual([1, 0, 10, 2, 10, 10, 3, 500, 10]);
  });

  it('starts a new read past the gap, and past the size limit', () => {
    expect(planReads(index, Uint32Array.from([1, 4]), plan).reads.map((read) => [read.offset, read.length])).toEqual([[0, 10], [5000, 20]]);
    const tight = planReads(index, Uint32Array.from([1, 2, 3]), { gapBytes: 512, maxReadBytes: 100 });
    expect(tight.reads.map((read) => [read.offset, read.length])).toEqual([[0, 20], [500, 10]]);
  });

  it('names an id the index does not hold, or holds with no bytes, as absent', () => {
    const { reads, absent } = planReads(index, Uint32Array.from([9, 5, 2]), plan);
    expect([...absent]).toEqual([9, 5]);
    expect(reads.map((read) => [...read.spans])).toEqual([[2, 0, 10]]);
  });
});

describe('ensureSparseClosure', () => {
  /** A fake arena over a reference graph: `sparseExpand` names what the walk reaches and the arena lacks. */
  function fakeArena(references: Record<number, number[]>) {
    const installed = new Map<number, string>();
    const absent = new Set<number>();
    const api: SparseSourceApi = {
      sparseExpand(ids, maxDepth) {
        expect(maxDepth).toBe(SPARSE_FULL_CLOSURE);
        const missing = new Set<number>();
        const seen = new Set<number>();
        const walk = (id: number): void => {
          if (seen.has(id) || absent.has(id)) return;
          seen.add(id);
          if (!installed.has(id)) { missing.add(id); return; }
          for (const next of references[id] ?? []) walk(next);
        };
        ids.forEach(walk);
        return Uint32Array.from(missing);
      },
      sparseInstall(spans, chunk) {
        for (let i = 0; i < spans.length; i += 3) {
          installed.set(spans[i], new TextDecoder().decode(chunk.slice(spans[i + 1], spans[i + 1] + spans[i + 2])));
        }
      },
      sparseMarkAbsent(ids) { ids.forEach((id) => absent.add(id)); },
    };
    return { api, installed, absent };
  }

  it('installs the whole reference closure of the roots, each record with its own bytes, and nothing else', () => {
    const text = '#1=A(#2);#2=B(#3,#9);#3=C();#4=UNRELATED();';
    const buffer = new SharedArrayBuffer(text.length);
    new Uint8Array(buffer).set(new TextEncoder().encode(text));
    const index = indexOf([[1, 0, 9], [2, 9, 12], [3, 21, 7], [4, 28, 15]]);
    const { api, installed, absent } = fakeArena({ 1: [2], 2: [3, 9] });
    const stats = newStats();

    ensureSparseClosure(api, sabByteSource(buffer), index, Uint32Array.from([1]), stats);

    expect([...installed]).toEqual([[1, '#1=A(#2);'], [2, '#2=B(#3,#9);'], [3, '#3=C();']]);
    expect([...absent]).toEqual([9]); // referenced, not in the file: retired so the walk terminates
    expect(stats).toMatchObject({ rounds: 3, records: 3, bytesRead: 9 + 12 + 7 });
  });

  it('reads nothing when the arena already holds the closure', () => {
    const { api } = fakeArena({});
    const stats = newStats();
    const source = { size: 0, read: () => { throw new Error('read'); } };
    api.sparseInstall(Uint32Array.from([1, 0, 0]), new Uint8Array(0));
    ensureSparseClosure(api, source, indexOf([[1, 0, 4]]), Uint32Array.from([1]), stats);
    expect(stats).toEqual(newStats());
  });

  it('honors an explicit custom ReadPlanOptions (gapBytes / maxReadBytes) instead of forcing 4 MiB packing', () => {
    const text = '#1=A(#2,#3);#2=B();#3=C();';
    const buffer = new SharedArrayBuffer(text.length);
    new Uint8Array(buffer).set(new TextEncoder().encode(text));
    const index = indexOf([[1, 0, 12], [2, 12, 7], [3, 19, 7]]);
    const { api, installed } = fakeArena({ 1: [2, 3] });
    const stats = newStats();

    // Tight maxReadBytes=10 forces #2 (7B) and #3 (7B) into 2 separate reads instead of 1 merged/packed batch.
    ensureSparseClosure(api, sabByteSource(buffer), index, Uint32Array.from([1]), stats, { gapBytes: 512, maxReadBytes: 10 });
    expect([...installed]).toEqual([[1, '#1=A(#2,#3);'], [2, '#2=B();'], [3, '#3=C();']]);
    expect(stats.reads).toBe(3);
  });

  it('stops a bounded install at the first record that would exceed the allowance, mid-expansion (#13010)', () => {
    const text = '#1=A(#2,#3,#4);#2=B();#3=CCCCCCCCCCCCCC();#4=D();';
    const buffer = new SharedArrayBuffer(text.length);
    new Uint8Array(buffer).set(new TextEncoder().encode(text));
    const index = indexOf([[1, 0, 15], [2, 15, 7], [3, 22, 20], [4, 42, 7]]);
    const { api, installed } = fakeArena({ 1: [2, 3, 4] });
    const stats = newStats();

    // 15 + 7 fit 30 bytes; #3 (20 B) would not, so it and #4 behind it stay uninstalled.
    ensureSparseClosure(api, sabByteSource(buffer), index, Uint32Array.from([1]), stats, undefined, undefined, 30);
    expect([...installed.keys()]).toEqual([1, 2]);
    expect(stats.bytesRead).toBe(22);

    const unbounded = fakeArena({ 1: [2, 3, 4] });
    ensureSparseClosure(unbounded.api, sabByteSource(buffer), index, Uint32Array.from([1]), newStats());
    expect([...unbounded.installed.keys()]).toEqual([1, 2, 3, 4]);
  });
});

describe('installChunk', () => {
  it('installs the same bytes as a copy when the runtime refuses a view over shared memory', () => {
    const shared = new Uint8Array(new SharedArrayBuffer(4)).fill(7);
    const seen: Uint8Array[] = [];
    const api = {
      sparseInstall(_spans: Uint32Array, chunk: Uint8Array) {
        seen.push(chunk);
        if (chunk.buffer instanceof SharedArrayBuffer) throw new TypeError('shared view refused');
      },
    } as unknown as SparseSourceApi;
    installChunk(api, new Uint32Array(3), shared);
    expect(seen).toHaveLength(2);
    expect(seen[1].buffer).toBeInstanceOf(ArrayBuffer);
    expect([...seen[1]]).toEqual([7, 7, 7, 7]);
  });

  it('does not retry after a wasm trap: the instance is unusable', () => {
    let calls = 0;
    const api = { sparseInstall() { calls++; throw new WebAssembly.RuntimeError('unreachable'); } } as unknown as SparseSourceApi;
    expect(() => installChunk(api, new Uint32Array(3), new Uint8Array(new SharedArrayBuffer(4)))).toThrow('unreachable');
    expect(calls).toBe(1);
  });

  it('does not retry an install that failed on a plain buffer', () => {
    const api = { sparseInstall() { throw new Error('unreachable'); } } as unknown as SparseSourceApi;
    expect(() => installChunk(api, new Uint32Array(3), new Uint8Array(4))).toThrow('unreachable');
  });
});

describe('batchRoots', () => {
  it('is each job id followed by the openings that cut it', () => {
    const voids = buildVoidLookup(Uint32Array.from([10, 30]), Uint32Array.from([2, 1]), Uint32Array.from([101, 102, 301]));
    // Jobs are [id, start, end] triples.
    const jobs = Uint32Array.from([10, 0, 5, 20, 5, 5, 30, 10, 5]);
    expect([...batchRoots(jobs, voids)]).toEqual([10, 101, 102, 20, 30, 301]);
  });
});

describe('installSparseIds packing, class readInto binding, fallback, and EOF clamping', () => {
  it('preserves this-binding on class-based readInto, packs multi-flush/oversized records, and supports read-only sources', () => {
    expect(ooc.installSparseIds).toBeDefined();
    expect(ooc.createSparseInstallScratch).toBeDefined();
    const text = '#1=AAA();#2=BBBBBBBBBBBBBBBB();#3=CC();';
    const raw = new TextEncoder().encode(text);
    const index = indexOf([[1, 0, 9], [2, 9, 22], [3, 31, 8]]);

    class ClassByteSource implements OutOfCoreByteSource {
      private readonly data: Uint8Array;
      readIntoCalls = 0;
      constructor(data: Uint8Array) { this.data = data; }
      get size() { return this.data.byteLength; }
      read(offset: number, length: number): Uint8Array {
        return this.data.subarray(offset, Math.min(this.data.byteLength, offset + length));
      }
      readInto(offset: number, length: number, dst: Uint8Array, dstOffset: number): number {
        this.readIntoCalls++;
        const slice = this.data.subarray(offset, Math.min(this.data.byteLength, offset + length));
        dst.set(slice, dstOffset);
        return slice.byteLength;
      }
    }

    const installed = new Map<number, string>();
    const api: SparseSourceApi = {
      sparseExpand: () => new Uint32Array(0),
      sparseInstall(spans, chunk) {
        for (let i = 0; i < spans.length; i += 3) {
          installed.set(spans[i], new TextDecoder().decode(chunk.slice(spans[i + 1], spans[i + 1] + spans[i + 2])));
        }
      },
      sparseMarkAbsent() {},
    };

    // Tiny 12-byte scratch forces multi-flush for #1 and #3, and oversized direct read for #2 (22 B > 12 B)
    const classSource = new ClassByteSource(raw);
    const readOnlySource: OutOfCoreByteSource = {
      size: raw.byteLength,
      read: (offset, length) => raw.subarray(offset, Math.min(raw.byteLength, offset + length)),
    };
    const stats = newStats();
    const scratch = ooc.createSparseInstallScratch(12, 8);
    // Unsorted wanted IDs exercise both galloping search and start-offset sort
    ooc.installSparseIds(api, classSource, index, Uint32Array.from([3, 1, 2]), stats, scratch);
    expect(classSource.readIntoCalls).toBe(2);
    expect([...installed]).toEqual([[1, '#1=AAA();'], [2, '#2=BBBBBBBBBBBBBBBB();'], [3, '#3=CC();']]);
    expect(stats.reads).toBe(3);

    // Multi-record packed flush: 32-byte scratch packs #1 (9 B) + #2 (22 B) into ONE flush (offsets 0 and 9)
    // and flushes #3 (8 B) in a second call, verifying distinct non-zero span offsets for both source variants.
    const packedScratch = ooc.createSparseInstallScratch(32, 8);
    installed.clear();
    const packedClassStats = newStats();
    ooc.installSparseIds(api, classSource, index, Uint32Array.from([3, 1, 2]), packedClassStats, packedScratch);
    expect(packedClassStats.reads).toBe(2);
    expect([...installed]).toEqual([[1, '#1=AAA();'], [2, '#2=BBBBBBBBBBBBBBBB();'], [3, '#3=CC();']]);

    installed.clear();
    const packedReadOnlyStats = newStats();
    ooc.installSparseIds(api, readOnlySource, index, Uint32Array.from([1, 2, 3]), packedReadOnlyStats, packedScratch);
    expect(packedReadOnlyStats.reads).toBe(2);
    expect([...installed]).toEqual([[1, '#1=AAA();'], [2, '#2=BBBBBBBBBBBBBBBB();'], [3, '#3=CC();']]);

    // Span capacity validation: reject maxSpans < 1 and < 3 span entries, while maxSpans = 1 supports 1-record flushes.
    expect(() => ooc.createSparseInstallScratch(12, 0)).toThrow(RangeError);
    expect(() => ooc.createSparseInstallScratch(0, 4)).toThrow(RangeError);
    expect(() => ooc.installSparseIds(
      api,
      readOnlySource,
      index,
      Uint32Array.from([1]),
      newStats(),
      { chunk: new Uint8Array(64), spans: new Uint32Array(2) },
    )).toThrow(RangeError);
    installed.clear();
    const oneSpanStats = newStats();
    ooc.installSparseIds(api, readOnlySource, index, Uint32Array.from([1, 3]), oneSpanStats, ooc.createSparseInstallScratch(64, 1));
    expect(oneSpanStats.reads).toBe(2);
    expect([...installed]).toEqual([[1, '#1=AAA();'], [3, '#3=CC();']]);

    // Read-only source (no readInto) produces identical result on tiny 12-byte scratch
    installed.clear();
    ooc.installSparseIds(api, readOnlySource, index, Uint32Array.from([1, 2, 3]), newStats(), scratch);
    expect([...installed]).toEqual([[1, '#1=AAA();'], [2, '#2=BBBBBBBBBBBBBBBB();'], [3, '#3=CC();']]);

    // sabByteSource.readInto clamps at EOF and returns actual bytes copied
    const sab = new SharedArrayBuffer(5);
    new Uint8Array(sab).set([1, 2, 3, 4, 5]);
    const dst = new Uint8Array(10);
    expect(sabByteSource(sab).readInto!(3, 10, dst, 0)).toBe(2);
    expect([...dst.subarray(0, 2)]).toEqual([4, 5]);
    expect(sabByteSource(sab).readInto!(-1, 5, dst, 0)).toBe(0);

    // installSparseIds must reject an out-of-bounds / truncated indexed record instead of installing a partial span
    const truncatedIndex = indexOf([[1, 3, 5]]);
    expect(() => ooc.installSparseIds(api, sabByteSource(sab), truncatedIndex, Uint32Array.of(1), newStats(), scratch))
      .toThrow(RangeError);
    expect(() => ooc.installSparseIds(api, {
      size: 5,
      read: (off, len) => new Uint8Array(sab).subarray(off, Math.min(5, off + len)),
    }, truncatedIndex, Uint32Array.of(1), newStats(), scratch)).toThrow(RangeError);
  });
});

describe('out-of-core perf flags', () => {
  const g = globalThis as Record<string, unknown>;
  afterEach(() => {
    delete g.__IFC_LITE_OOC;
    delete g.__IFC_LITE_OOC_BUDGET_MB;
  });

  it('defaults files >= 512 MiB to a 96 MiB arena budget while keeping smaller files at 192 MiB', () => {
    expect(perfFlags.readOutOfCoreBudgetBytes(512 * 1024 * 1024)).toBe(96 * 1024 * 1024);
    expect(perfFlags.readOutOfCoreBudgetBytes(511 * 1024 * 1024)).toBe(192 * 1024 * 1024);
  });

  it('readOutOfCoreFlag stays off unless explicitly armed, whatever the file size', () => {
    expect(perfFlags.readOutOfCoreFlag()).toBe(false);
    g.__IFC_LITE_OOC = 0;
    expect(perfFlags.readOutOfCoreFlag()).toBe(false);
    g.__IFC_LITE_OOC = 1;
    expect(perfFlags.readOutOfCoreFlag()).toBe(true);
  });

  it('readOutOfCoreOptOut is true only for an explicit off, never for an unset flag', () => {
    expect(perfFlags.readOutOfCoreOptOut()).toBe(false);
    for (const off of [0, '0', false, 'false']) { g.__IFC_LITE_OOC = off; expect(perfFlags.readOutOfCoreOptOut()).toBe(true); }
    g.__IFC_LITE_OOC = 1;
    expect(perfFlags.readOutOfCoreOptOut()).toBe(false);
  });
});
