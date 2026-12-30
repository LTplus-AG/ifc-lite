/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { BVH, FrustumUtils, buildSpatialIndex, buildSpatialIndexAsync } from './index.js';
import type { AABB, MeshWithBounds } from './index.js';

const IDENTITY_VIEW_PROJ = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];

function meshFromPoints(expressId: number, positions: number[], origin?: [number, number, number]): MeshData {
  return {
    expressId,
    positions: new Float32Array(positions),
    normals: new Float32Array(positions.length),
    indices: new Uint32Array([0, 1, 2]),
    color: [0.8, 0.8, 0.8, 1],
    ...(origin ? { origin } : {}),
  };
}

function box(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): AABB {
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

describe('non-finite bounds do not hide finite BVH siblings from frustum queries (#15618)', () => {
  const frustum = FrustumUtils.fromViewProjMatrix(IDENTITY_VIEW_PROJ);

  it('keeps finite element #1 visible in buildSpatialIndex when sibling #2 has a +Infinity vertex', () => {
    const finite = meshFromPoints(1, [0, 0, 0, 0.5, 0, 0, 0, 0.5, 0.5]);
    const infinite = meshFromPoints(2, [Infinity, 0, 0, 0, 0, 0, 0, 0.5, 0]);

    const alone = buildSpatialIndex([finite]);
    expect(alone.queryFrustum(frustum)).toEqual([1]);

    const combined = buildSpatialIndex([finite, infinite]);
    expect(combined.queryFrustum(frustum)).toEqual([1]);
    expect(combined.queryAABB(box(-1, -1, -1, 1, 1, 1))).toEqual([1]);
  });

  it('excludes -Infinity vertices, non-finite origins, and non-finite precomputed boxes in buildSpatialIndexAsync', async () => {
    const finite = meshFromPoints(1, [0, 0, 0, 0.5, 0.5, 0.5, 0.25, 0.25, 0.25]);
    const negInf = meshFromPoints(2, [-Infinity, 0, 0, 0, 0, 0, 0, 0.2, 0]);
    const infOrigin = meshFromPoints(3, [0, 0, 0, 0.1, 0.1, 0.1, 0.2, 0, 0], [Infinity, 0, 0]);
    const finiteBox: MeshWithBounds = { expressId: 4, bounds: box(-0.25, -0.25, -0.25, 0.25, 0.25, 0.25) };
    const infiniteBox: MeshWithBounds = { expressId: 5, bounds: box(0, 0, 0, Infinity, 0.5, 0.5) };

    const bvh = await buildSpatialIndexAsync([finite, negInf, infOrigin], 4, [finiteBox, infiniteBox]);
    expect(bvh.queryFrustum(frustum).sort((a, b) => a - b)).toEqual([1, 4]);
    expect(bvh.queryAABB(box(-1, -1, -1, 1, 1, 1)).sort((a, b) => a - b)).toEqual([1, 4]);
  });

  it('keeps finite siblings visible in direct BVH.build and BVH.buildAsync queryFrustum when an infinite box is present', async () => {
    const entries: MeshWithBounds[] = [
      { expressId: 1, bounds: box(0, 0, 0, 0.5, 0.5, 0.5) },
      { expressId: 2, bounds: box(0, 0, 0, Infinity, 0.5, 0.5) },
      { expressId: 3, bounds: box(-Infinity, -Infinity, -Infinity, 0.2, 0.2, 0.2) },
      { expressId: 4, bounds: box(50, 50, 50, 51, 51, 51) },
      { expressId: 5, bounds: box(NaN, NaN, NaN, NaN, NaN, NaN) },
    ];

    const syncBvh = BVH.build(entries);
    expect(syncBvh.queryFrustum(frustum)).toEqual([1]);

    const asyncBvh = await BVH.buildAsync(entries, 4, async () => {});
    expect(asyncBvh.queryFrustum(frustum)).toEqual([1]);
  });

  it('returns empty for a BVH containing only non-finite boxes', () => {
    const bvh = BVH.build([
      { expressId: 1, bounds: box(0, 0, 0, Infinity, 1, 1) },
      { expressId: 2, bounds: box(NaN, NaN, NaN, NaN, NaN, NaN) },
    ]);
    expect(bvh.queryFrustum(frustum)).toEqual([]);
  });
});
