/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { buildSpatialIndex, buildSpatialIndexAsync } from './spatial-index-builder.js';

function part(expressId: number, positions: Float32Array, first = 0): MeshData {
  return {
    expressId,
    positions,
    normals: new Float32Array(positions.length),
    indices: new Uint32Array([first, first + 1, first + 2]),
    color: [1, 1, 1, 1],
  };
}

// Observe coordinate reads through the real builders. Typed array accessors
// such as length and buffer require the underlying view as their receiver.
function counted(view: Float32Array) {
  let reads = 0;
  const positions = new Proxy(view, {
    get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, target);
    },
  });
  return { positions, reads: () => reads };
}

describe('shared vertex bounds (#15259)', () => {
  for (const build of [buildSpatialIndex, buildSpatialIndexAsync]) {
    for (const count of [6, 32]) {
      it(`${build.name} scans one positions view once for ${count} parts`, async () => {
        // Each part draws a different triangle. The spatial contract uses
        // the entire vertex view for every box, even at its far corner.
        const vertices = new Float32Array(9 * count);
        for (let i = 0; i < count; i++) {
          vertices.set([i, 0, 0, i + 1, 1, 0, i, 0, 1], 9 * i);
        }
        const shared = counted(vertices);
        const meshes = Array.from({ length: count }, (_, i) =>
          part(100 - (i % 5), shared.positions, 3 * i));
        const ids = meshes.map(m => m.expressId);
        const index = await build(meshes);

        // Equal centres retain input order, including repeated expressIds.
        expect(index.queryAABB({ min: [count, 1, 1], max: [count, 1, 1] })).toEqual(ids);
        expect(index.queryAABB({ min: [count + 1, 0, 0], max: [count + 2, 1, 1] })).toEqual([]);
        expect(index.raycast([-1, 0, 1], [1, 0, 0])).toEqual(ids);
        expect(index.queryFrustum({ planes: [{ normal: [1, 0, 0], distance: -count - 0.5 }] })).toEqual(ids);
        // The previous scan read count * vertices.length components.
        expect(shared.reads()).toBe(vertices.length);
      });
    }

    it(`${build.name} rescans a positions getter that replaces itself on first read`, async () => {
      const scratch = new Float32Array(9);
      const second = {
        ...part(2, scratch),
        get positions() {
          const value = scratch.fill(5);
          Object.defineProperty(this, 'positions', { value });
          return value;
        },
      };
      const index = await build([part(1, scratch), second]);
      expect(index.queryAABB({ min: [0, 0, 0], max: [0, 0, 0] })).toEqual([1]);
      expect(index.queryAABB({ min: [5, 5, 5], max: [5, 5, 5] })).toEqual([2]);
    });

    it(`${build.name} applies each origin independently and distinguishes neighbouring views`, async () => {
      const storage = new Float32Array([
        -1, -2, -3, 1, 2, 3, 0, 0, 0,
        40, 0, 0, 41, 1, 1, 42, 2, 2,
      ]);
      const left = storage.subarray(0, 9);
      const right = storage.subarray(9);
      const far = 2 ** 54;
      const index = await build([
        { ...part(7, left), origin: [far, 0, 0] },
        { ...part(8, left), origin: [10, -20, 30] },
        part(9, right),
      ]);
      // Recovering local extents by subtracting the first origin loses ±1.
      expect(index.queryAABB({ min: [far, 0, 0], max: [far, 0, 0] })).toEqual([7]);
      expect(index.queryAABB({ min: [9, -22, 27], max: [9, -22, 27] })).toEqual([8]);
      expect(index.queryAABB({ min: [11, -18, 33], max: [11, -18, 33] })).toEqual([8]);
      expect(index.queryAABB({ min: [42, 2, 2], max: [42, 2, 2] })).toEqual([9]);
      expect(index.queryAABB({ min: [0, 0, 0], max: [0, 0, 0] })).toEqual([]);
    });

    it(`${build.name} keeps finite parts that share vertices with a part at a non-finite origin`, async () => {
      const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
      const index = await build([
        { ...part(1, positions), origin: [Infinity, 0, 0] },
        part(2, positions),
        { ...part(3, positions), origin: [0, NaN, 0] },
        { ...part(4, positions), origin: [10, 0, 0] },
      ]);
      expect(index.queryAABB({ min: [0, 0, 0], max: [1, 1, 0] })).toEqual([2]);
      expect(index.queryAABB({ min: [10, 0, 0], max: [11, 1, 0] })).toEqual([4]);
      expect(index.queryFrustum({ planes: [] })).toEqual([2, 4]);
    });
  }

  it('rescans a lazy positions getter that refills the same scratch view', () => {
    const scratch = new Float32Array(9);
    const second = {
      ...part(2, scratch),
      get positions() { return scratch.fill(5); },
    };
    const index = buildSpatialIndex([part(1, scratch), second]);
    expect(index.queryAABB({ min: [0, 0, 0], max: [0, 0, 0] })).toEqual([1]);
    expect(index.queryAABB({ min: [5, 5, 5], max: [5, 5, 5] })).toEqual([2]);
  });

  it('keeps NaN bounds local to the affected parts', () => {
    const bad = new Float32Array([0, 0, 0, 1, 0, 0, NaN, 1, 0]);
    const index = buildSpatialIndex([part(1, bad), part(2, bad), part(3, new Float32Array(9))]);
    expect(index.queryAABB({ min: [-2, -2, -2], max: [2, 2, 2] })).toEqual([3]);
    expect(index.queryFrustum({ planes: [] })).toEqual([3]);
  });

  it('reads shared memory again even within a synchronous build', () => {
    const shared = counted(new Float32Array(new SharedArrayBuffer(9 * Float32Array.BYTES_PER_ELEMENT)));
    const index = buildSpatialIndex([part(7, shared.positions), part(8, shared.positions)]);
    expect(index.queryAABB({ min: [0, 0, 0], max: [0, 0, 0] })).toEqual([7, 8]);
    expect(shared.reads()).toBe(18);
  });

  it('sees edits between slices and starts a later build with fresh bounds', async () => {
    const positions = new Float32Array(9);
    const meshes = Array.from({ length: 501 }, (_, i) => part(i + 1, positions));
    // Zero budget suspends after mesh 500, before the next slice starts.
    const pending = buildSpatialIndexAsync(meshes, 0);
    positions.fill(8);
    const index = await pending;
    const firstSlice = meshes.slice(0, 500).map(m => m.expressId);
    expect(index.queryAABB({ min: [0, 0, 0], max: [0, 0, 0] })).toEqual(firstSlice);
    expect(index.queryAABB({ min: [8, 8, 8], max: [8, 8, 8] })).toEqual([501]);

    const before = buildSpatialIndex([meshes[0]]);
    positions.fill(9);
    const after = buildSpatialIndex([meshes[0]]);
    expect(before.queryAABB({ min: [8, 8, 8], max: [8, 8, 8] })).toEqual([1]);
    expect(after.queryAABB({ min: [9, 9, 9], max: [9, 9, 9] })).toEqual([1]);
  });
});
