/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The pool of shared shapes: many small ones, and large ones among them. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GPU_PAGE_BYTES, type GpuPageSlice, UnboundedGpuPagePool } from './unbounded/unbounded-gpu-pool.js';
import { UnboundedPrototypeRegistry } from './unbounded/unbounded-proto-registry.js';
import type { UnboundedPrototypePayload } from './unbounded/unbounded-tile-types.js';

const g = globalThis as Record<string, unknown>;
g.GPUBufferUsage ??= { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 };

const MIB = 1024 * 1024;

/** Freed pages are free again after `gpuDone`, as on a real device. */
function shapePool(bytes: number) {
  const waiting: Array<() => void> = [];
  const device = {
    limits: { maxBufferSize: 256 * MIB },
    createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, destroy() {} }),
    queue: { writeBuffer() {}, onSubmittedWorkDone: () => new Promise<void>(done => { waiting.push(done); }) },
  } as unknown as GPUDevice;
  const pool = new UnboundedGpuPagePool(device, bytes, 0, 'test-shapes');
  const gpuDone = async () => {
    for (const done of waiting.splice(0)) done();
    await new Promise(resolve => setImmediate(resolve));
  };
  return { pool, shapes: new UnboundedPrototypeRegistry(pool), gpuDone };
}

function shape(id: number, vertexBytes = 384, indexBytes = 144): UnboundedPrototypePayload {
  return {
    repMapId: id, hashLo: id, hashHi: 1, vertices: new Uint8Array(vertexBytes),
    indices: new Uint32Array(indexBytes / 4), localBounds: Float32Array.of(0, 0, 0, 1, 1, 1),
  };
}

function place(shapes: UnboundedPrototypeRegistry, payloads: UnboundedPrototypePayload[]): number[] | null {
  const plan = shapes.planRegisterBatch(payloads);
  return plan && shapes.commitPlannedBatch(plan);
}

/** Pages of all shapes, checked for overlaps and for the alignment WebGPU asks of vertex, index and copy offsets. */
function checkedPages(shapes: UnboundedPrototypeRegistry): number {
  const taken = new Set<number>();
  let pages = 0;
  const add = ({ startPage, pageCount, byteOffset, byteLength }: GpuPageSlice) => {
    assert.equal(byteOffset % 4, 0);
    assert.equal(byteOffset, startPage * GPU_PAGE_BYTES);
    assert.ok(byteLength <= pageCount * GPU_PAGE_BYTES);
    for (let page = startPage; page < startPage + pageCount; page++) taken.add(page);
    pages += pageCount;
  };
  for (const { vb, ib } of shapes.map.values()) { add(vb); add(ib); }
  assert.equal(taken.size, pages, 'two shapes share a page');
  return pages;
}

describe('pool of shared shapes', () => {
  it('holds as many small shapes as it has pages for', () => {
    const { pool, shapes } = shapePool(4 * MIB);
    const most = 4 * MIB / GPU_PAGE_BYTES / 2;
    assert.equal(place(shapes, Array.from({ length: most }, (_, i) => shape(i + 1)))?.length, most);
    assert.equal(checkedPages(shapes) * GPU_PAGE_BYTES, pool.usedBytes);
    const [first] = shapes.map.values();
    assert.throws(() => pool.upload(first!.vb, new Uint8Array(GPU_PAGE_BYTES + 4)), RangeError);
    assert.equal(place(shapes, [shape(most + 1)]), null);
    assert.equal(shapes.size, most);
  });

  it('takes a large shape after small and large ones came and went', async () => {
    const { pool, shapes, gpuDone } = shapePool(4 * MIB);
    const tiles: number[][] = [];
    let id = 0;
    // Every fourth shape is large. Each round drops the tile in the middle, so the holes differ in size.
    for (let round = 0; round < 400; round++) {
      const keys = place(shapes, Array.from({ length: 12 }, () => ++id % 4 ? shape(id) : shape(id, 16 * (1 + id % 1500), 4 * (1 + id % 3000))));
      if (keys) tiles.push(keys);
      if (!keys || tiles.length > 12) for (const key of tiles.splice(tiles.length >> 1, 1)[0]!) shapes.releaseRef(key);
      if (round % 3 === 0) await gpuDone();
      assert.equal(checkedPages(shapes) * GPU_PAGE_BYTES, pool.usedBytes);
    }
    for (const keys of tiles) for (const key of keys) shapes.releaseRef(key);
    shapes.retireUnusedForBytes(4 * MIB);
    await gpuDone();
    assert.deepEqual([shapes.size, pool.usedBytes, pool.retiringBytes], [0, 0, 0]);
    // The whole pool is one free run again.
    assert.ok(place(shapes, [shape(++id, 2 * MIB, 2 * MIB)]));
  });

  it('refuses a large shape between small ones without a trace, and takes it once they are unused', async () => {
    const { pool, shapes, gpuDone } = shapePool(MIB);
    const keys = place(shapes, Array.from({ length: 512 }, (_, i) => shape(i + 1)))!;
    // Every other small shape goes: half the pool is free, but never more than two pages in a row.
    keys.forEach((key, i) => { if (i % 2) shapes.releaseRef(key); });
    shapes.retireUnusedForBytes(MIB);
    await gpuDone();
    const before = [shapes.size, pool.usedBytes];
    assert.deepEqual(before, [256, MIB / 2]);
    const large = shape(1000, 8 * GPU_PAGE_BYTES, 8 * GPU_PAGE_BYTES);
    assert.equal(place(shapes, [shape(999), large]), null);
    assert.deepEqual([shapes.size, pool.usedBytes], before);
    assert.equal(checkedPages(shapes) * GPU_PAGE_BYTES, pool.usedBytes);
    keys.forEach((key, i) => { if (!(i % 2)) shapes.releaseRef(key); });
    assert.equal(place(shapes, [large]), null, 'the GPU may still read the pages');
    await gpuDone();
    assert.ok(place(shapes, [large]));
  });

  it('finds a run whenever there is one, whatever came and went before', () => {
    const { pool } = shapePool(0.25 * MIB);
    const pages = 0.25 * MIB / GPU_PAGE_BYTES;
    const taken = new Array<boolean>(pages).fill(false), held: GpuPageSlice[] = [];
    const fits = (n: number) => {
      for (let page = 0, run = 0; page < pages; page++) if ((run = taken[page] ? 0 : run + 1) === n) return true;
      return false;
    };
    let seed = 1, refused = 0;
    const random = (below: number) => (seed = seed * 48271 % 2147483647) % below;
    for (let i = 0; i < 20_000; i++) {
      if (held.length && random(100) < 48) {
        const [slice] = held.splice(random(held.length), 1);
        pool.releaseUnused(slice!);
        taken.fill(false, slice!.startPage, slice!.startPage + slice!.pageCount);
        continue;
      }
      const n = 1 + (random(4) ? random(4) : random(40));
      const slice = pool.allocate(n * GPU_PAGE_BYTES);
      assert.equal(slice !== null, fits(n), `step ${i}, ${n} pages`);
      if (!slice) { refused++; continue; }
      assert.ok(!taken.slice(slice.startPage, slice.startPage + n).includes(true), `step ${i} overlaps`);
      taken.fill(true, slice.startPage, slice.startPage + n);
      held.push(slice);
    }
    assert.ok(refused > 500 && refused < 10_000, `${refused} refused`);
  });

  it('does not search the same small holes again for every slice', (t) => {
    const { pool } = shapePool(8 * MIB);
    const slices = Array.from({ length: 8 * MIB / GPU_PAGE_BYTES }, () => pool.allocate(1)!);
    // 3,072 holes of one page, then 2,048 free pages in a row.
    slices.forEach((slice, page) => { if (page >= 6144 || page % 2) pool.releaseUnused(slice); });
    const search = t.mock.method(Uint8Array.prototype, 'indexOf');
    for (let i = 0; i < 400; i++) assert.ok(pool.allocate((2 + i % 3) * GPU_PAGE_BYTES));
    assert.ok(search.mock.callCount() < 12_000, `${search.mock.callCount()} steps for 400 slices`);
  });

  it('drops the shapes without a tile first, the longest unused before the others', () => {
    const { shapes } = shapePool(20 * GPU_PAGE_BYTES);
    const [a, b, c] = place(shapes, [shape(1), shape(2), shape(3)])!;
    shapes.releaseRef(b!);
    shapes.releaseRef(a!);
    shapes.addRef(b!);
    shapes.releaseRef(b!);
    // Two shapes have to go: `a` waits longest by now, then `b`. A tile still uses `c`.
    assert.ok(place(shapes, [4, 5, 6, 7, 8].map(id => shape(id))));
    assert.deepEqual([a, b, c].map(key => shapes.map.has(key!)), [false, true, true]);
    assert.ok(place(shapes, [shape(9)]));
    assert.deepEqual([a, b, c].map(key => shapes.map.has(key!)), [false, false, true]);
  });
});
