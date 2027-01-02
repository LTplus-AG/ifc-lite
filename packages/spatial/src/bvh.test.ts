/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { BVH, type MeshWithBounds } from './bvh.js';
import { AABBUtils, type AABB } from './aabb.js';
import { FrustumUtils, type Frustum } from './frustum.js';

function box(
  minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number,
): AABB {
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

/** Unit cube centred on `c`, tagged with `expressId`. */
function cube(expressId: number, c: [number, number, number], half = 0.5): MeshWithBounds {
  return {
    expressId,
    bounds: box(c[0] - half, c[1] - half, c[2] - half, c[0] + half, c[1] + half, c[2] + half),
  };
}

/** A row of `n` unit cubes marching along +x, one per integer step. */
function row(n: number, axis: 0 | 1 | 2 = 0): MeshWithBounds[] {
  return Array.from({ length: n }, (_, i) => {
    const c: [number, number, number] = [0, 0, 0];
    c[axis] = i * 10;
    return cube(100 + i, c);
  });
}

/**
 * Rotation matrix about `axis` (normalized here) by `angle`, Rodrigues form,
 * as `R[row][col]`. Used to build a view-projection whose upper 3x3 has no
 * zero entry.
 */
function rotationAboutAxis(axis: [number, number, number], angle: number): number[][] {
  const n = Math.hypot(axis[0], axis[1], axis[2]);
  const [x, y, z] = [axis[0] / n, axis[1] / n, axis[2] / n];
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  return [
    [t * x * x + c, t * x * y - s * z, t * x * z + s * y],
    [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
    [t * x * z - s * y, t * y * z + s * x, t * z * z + c],
  ];
}

describe('BVH.build', () => {
  it('rejects budgets that would disable async yielding (#5252 review)', async () => {
    for (const budget of [NaN, Infinity, -Infinity, -1]) {
      await expect(BVH.buildAsync(row(2049), budget, async () => {})).rejects.toThrow(RangeError);
    }
  });

  it('returns an empty index for no meshes without throwing', () => {
    const bvh = BVH.build([]);
    expect(bvh.queryAABB(box(-1e6, -1e6, -1e6, 1e6, 1e6, 1e6))).toEqual([]);
    expect(bvh.raycast([0, 0, 0], [1, 0, 0])).toEqual([]);
    expect(bvh.queryFrustum({ planes: [] })).toEqual([]);
  });

  it('indexes a single mesh (the leaf-only path)', () => {
    const bvh = BVH.build([cube(7, [0, 0, 0])]);
    expect(bvh.queryAABB(box(-1, -1, -1, 1, 1, 1))).toEqual([7]);
    expect(bvh.queryAABB(box(50, 50, 50, 51, 51, 51))).toEqual([]);
  });

  it('yields during large tree construction and preserves every finite query hit', async () => {
    const meshes = Array.from({ length: 4096 }, (_, i) => cube(i + 1, [i % 64, Math.floor(i / 64), 0]));
    meshes.push({ expressId: 4097, bounds: box(NaN, 0, 0, NaN, 1, 1) });
    let yields = 0;
    let heartbeat = false;
    setTimeout(() => { heartbeat = true; }, 0);
    const bvh = await BVH.buildAsync(meshes, 0, async () => {
      yields++;
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    });
    expect(yields).toBeGreaterThan(1);
    expect(heartbeat).toBe(true);
    const hits = bvh.queryAABB(box(-1, -1, -1, 65, 65, 1));
    expect(hits).toHaveLength(4096);
    expect(new Set(hits).size).toBe(4096);
    expect(hits).not.toContain(4097);
  });

  it('does not mutate caller mesh order or publish an incomplete tree after scheduling fails', async () => {
    const meshes = row(2049);
    const before = structuredClone(meshes);
    await expect(BVH.buildAsync(meshes, 0, async () => { throw new Error('yield failed'); }))
      .rejects.toThrow('yield failed');
    expect(meshes).toEqual(before);
  });
});

describe('BVH.queryAABB', () => {
  it('returns only the meshes actually overlapping the query box', () => {
    // 20 cubes spread along x at 0,10,20,... — deep enough to force several
    // levels of internal nodes, so the recursion (not just the leaf scan) runs.
    const bvh = BVH.build(row(20));
    // Covers the cubes centred at 30 and 40 only.
    const hits = bvh.queryAABB(box(29, -1, -1, 41, 1, 1)).sort((a, b) => a - b);
    expect(hits).toEqual([103, 104]);
  });

  it('is inclusive at an exact face touch', () => {
    const bvh = BVH.build([cube(1, [0, 0, 0])]); // spans -0.5..0.5
    expect(bvh.queryAABB(box(0.5, 0, 0, 1, 0, 0))).toEqual([1]);
    expect(bvh.queryAABB(box(0.5001, 0, 0, 1, 0, 0))).toEqual([]);
  });

  it('finds every mesh when the query box covers the whole scene', () => {
    const meshes = row(20);
    const bvh = BVH.build(meshes);
    const hits = bvh.queryAABB(box(-100, -100, -100, 1000, 100, 100)).sort((a, b) => a - b);
    expect(hits).toEqual(meshes.map((m) => m.expressId).sort((a, b) => a - b));
  });

  it('does not miss meshes when the extent is longest on y or z', () => {
    // A scene laid out on x only never queries against a y- or z-dominant
    // hierarchy. Note what this does NOT pin: the split-axis choice itself is
    // a performance decision, invisible in the results (forcing `axis = 0` for
    // every node leaves the whole suite green — measured), so the value here
    // is the per-axis query geometry, and each iteration does discriminate on
    // its own axis (widening only the y slab fails the axis-1 iteration,
    // widening only z fails the axis-2 one).
    for (const axis of [1, 2] as const) {
      const meshes = row(9, axis);
      const bvh = BVH.build(meshes);
      const q: AABB = box(-1, -1, -1, 1, 1, 1);
      q.min[axis] = 29;
      q.max[axis] = 41;
      expect(bvh.queryAABB(q).sort((a, b) => a - b)).toEqual([103, 104]);
    }
  });

  it('handles a scene entirely in negative space', () => {
    const meshes = [cube(1, [-100, -100, -100]), cube(2, [-90, -100, -100]), cube(3, [-80, -100, -100])];
    const bvh = BVH.build(meshes);
    expect(bvh.queryAABB(box(-91, -101, -101, -89, -99, -99))).toEqual([2]);
  });

  it('reports every mesh at a coincident location (duplicate bounds)', () => {
    const meshes = [cube(1, [0, 0, 0]), cube(2, [0, 0, 0]), cube(3, [0, 0, 0])];
    const bvh = BVH.build(meshes);
    expect(bvh.queryAABB(box(0, 0, 0, 0, 0, 0)).sort((a, b) => a - b)).toEqual([1, 2, 3]);
  });

  it('does not let a NaN-bounded mesh hide a valid sibling from the same subtree (#hunt2)', () => {
    // Mesh 1 has degenerate/NaN bounds (e.g. a corrupt vertex produced them).
    // `computeBounds` used to fold every mesh's bounds with Math.min/Math.max;
    // Math.min(x, NaN) is NaN, and once NaN enters the running min/max it
    // poisons every later comparison in the same reduce too, so the internal
    // node covering both meshes got NaN bounds. AABBUtils.intersects treats a
    // NaN bound as "no intersection" on that axis, so the whole subtree —
    // including mesh 2, whose own bounds are perfectly valid and inside the
    // query box — was pruned before its leaf was ever reached. On unmodified
    // main this asserted `[]`, not `[2]`: a valid mesh vanishing from culling,
    // picking, and box queries because an unrelated sibling had bad geometry.
    const meshes: MeshWithBounds[] = [
      { expressId: 1, bounds: box(NaN, 0, 0, NaN, 1, 1) },
      { expressId: 2, bounds: box(0, 0, 0, 1, 1, 1) },
    ];
    const bvh = BVH.build(meshes);
    expect(bvh.queryAABB(box(-1, -1, -1, 4, 4, 4))).toEqual([2]);
  });
});

describe('BVH.raycast', () => {
  it('hits meshes along the ray and skips the ones off-axis', () => {
    const bvh = BVH.build([cube(1, [10, 0, 0]), cube(2, [20, 0, 0]), cube(3, [30, 50, 0])]);
    expect(bvh.raycast([0, 0, 0], [1, 0, 0]).sort((a, b) => a - b)).toEqual([1, 2]);
  });

  it('does NOT report meshes behind the ray origin', () => {
    // Cube at x = -10, ray fired towards +x from the origin. The slab test's
    // `tmax >= 0` is the only thing that rejects it; without it every mesh on
    // the infinite LINE would be reported and viewer picking would select an
    // element behind the camera.
    const bvh = BVH.build([cube(1, [-10, 0, 0]), cube(2, [10, 0, 0])]);
    expect(bvh.raycast([0, 0, 0], [1, 0, 0])).toEqual([2]);
    // Reversing the direction swaps which one is visible.
    expect(bvh.raycast([0, 0, 0], [-1, 0, 0])).toEqual([1]);
  });

  it('handles an axis-parallel ray without NaN poisoning the slab test', () => {
    // direction has two exact zeros: the parallel-slab guard must reject on the
    // axes the ray does not advance along, instead of computing 0 * Infinity.
    const bvh = BVH.build([cube(1, [0, 0, 30]), cube(2, [0, 40, 30])]);
    // Ray along +z through x=0,y=0 — hits cube 1, misses cube 2 (y=40).
    expect(bvh.raycast([0, 0, 0], [0, 0, 1])).toEqual([1]);
    // Same ray offset in y so it misses everything.
    expect(bvh.raycast([0, 20, 0], [0, 0, 1])).toEqual([]);
  });

  it('grazes a slab plane exactly, on an axis the ray does not advance along', () => {
    // Cube 1 spans x,y ∈ [-0.5, 0.5]. The ray runs along +z with direction
    // x = y = 0 and its origin sits EXACTLY on the x = -0.5 face plane. Without
    // the parallel-slab guard the slab math evaluates (min.x - origin.x) * (1/0)
    // = 0 * Infinity = NaN, every subsequent comparison is false, and the hit is
    // silently DROPPED — a viewer click that grazes an element edge selects
    // nothing. Both faces of both grazed axes are checked.
    const bvh = BVH.build([cube(1, [0, 0, 30])]);
    expect(bvh.raycast([-0.5, 0, 0], [0, 0, 1])).toEqual([1]);
    expect(bvh.raycast([0.5, 0, 0], [0, 0, 1])).toEqual([1]);
    expect(bvh.raycast([0, -0.5, 0], [0, 0, 1])).toEqual([1]);
    expect(bvh.raycast([0, 0.5, 0], [0, 0, 1])).toEqual([1]);
    // A hair outside the same face is still correctly a miss, so the test above
    // cannot be satisfied by simply accepting every parallel ray.
    expect(bvh.raycast([-0.5001, 0, 0], [0, 0, 1])).toEqual([]);
  });

  it('reports a hit when the ray origin sits exactly on the exit face, pointing away', () => {
    // Cube spans -0.5..0.5 on every axis. Origin at x=0.5 (the +x face),
    // direction +x (away from the cube). The slab math resolves tmax to
    // exactly 0 here (not the parallel-axis case covered above — direction
    // is non-zero on the axis that produces the boundary). AABBUtils.intersects
    // and the BVH itself are both inclusive at an exact touch (`<=`/`>=`);
    // `tmax >= 0` is what keeps this consistent for the ray case. `tmax > 0`
    // also passes every other test in this file, so only this exact-touch
    // origin distinguishes the two.
    const bvh = BVH.build([cube(1, [0, 0, 0])]);
    expect(bvh.raycast([0.5, 0, 0], [1, 0, 0])).toEqual([1]);
  });

  it('reports a hit when the ray starts inside a mesh', () => {
    const bvh = BVH.build([cube(1, [0, 0, 0], 5)]);
    expect(bvh.raycast([0, 0, 0], [1, 0, 0])).toEqual([1]);
  });

  it('normalizes the direction — magnitude does not change the hit set', () => {
    const bvh = BVH.build([cube(1, [10, 0, 0]), cube(2, [20, 0, 0])]);
    const unit = bvh.raycast([0, 0, 0], [1, 0, 0]).sort((a, b) => a - b);
    const long = bvh.raycast([0, 0, 0], [1000, 0, 0]).sort((a, b) => a - b);
    expect(long).toEqual(unit);
    // The magnitude-invariance above is NOT evidence that the normalization
    // runs: the slab test scales every `t` by the same positive factor, so the
    // hit SET is invariant under any positive scaling and deleting the
    // normalization outright leaves both assertions green (measured). The
    // degenerate direction is the one input where the normalization is
    // observable: it divides by a zero length, every component becomes NaN,
    // and the slab test rejects — a zero-length ray hits nothing. Skip the
    // normalization and the same call takes the parallel-slab branch on all
    // three axes instead and reports every mesh containing the origin, so a
    // viewer picking with a degenerate direction would select the element the
    // camera sits inside.
    const inside = BVH.build([cube(1, [0, 0, 0], 5)]);
    expect(inside.raycast([0, 0, 0], [1, 0, 0])).toEqual([1]);
    expect(inside.raycast([0, 0, 0], [0, 0, 0])).toEqual([]);
  });
});

describe('BVH.queryFrustum', () => {
  /** Axis-aligned "box frustum": six inward-facing planes bounding a cuboid. */
  function boxFrustum(b: AABB): Frustum {
    return {
      planes: [
        { normal: [1, 0, 0], distance: -b.min[0] },
        { normal: [-1, 0, 0], distance: b.max[0] },
        { normal: [0, 1, 0], distance: -b.min[1] },
        { normal: [0, -1, 0], distance: b.max[1] },
        { normal: [0, 0, 1], distance: -b.min[2] },
        { normal: [0, 0, -1], distance: b.max[2] },
      ],
    };
  }

  it('returns only meshes inside the frustum volume', () => {
    const bvh = BVH.build(row(20));
    // Wide enough that the -0.5 m plane epsilon cannot reach the neighbours,
    // which sit 10 m away.
    const hits = bvh.queryFrustum(boxFrustum(box(25, -5, -5, 45, 5, 5))).sort((a, b) => a - b);
    expect(hits).toEqual([103, 104]);
  });

  it('culls everything when the frustum is far from the scene', () => {
    const bvh = BVH.build(row(20));
    expect(bvh.queryFrustum(boxFrustum(box(1000, 1000, 1000, 1100, 1100, 1100)))).toEqual([]);
  });

  it('keeps a batch just outside the frustum edge (the anti-flicker margin)', () => {
    // Cube spans -0.5..0.5, so its positive vertex on +x is 0.5. The frustum's
    // left plane cuts at x = 0.7, putting that vertex 0.2 m BEHIND the plane —
    // strictly outside. FrustumUtils tolerates up to 0.5 m of overshoot so a
    // batch grazing the edge does not pop in and out while orbiting; with a
    // zero margin this batch would be culled and flicker.
    const bvh = BVH.build([cube(1, [0, 0, 0])]);
    expect(bvh.queryFrustum(boxFrustum(box(0.7, -5, -5, 10, 5, 5)))).toEqual([1]);
    // Beyond the margin it IS culled — so the assertion above is not satisfied
    // by a "keep everything" frustum test.
    expect(bvh.queryFrustum(boxFrustum(box(1.1, -5, -5, 10, 5, 5)))).toEqual([]);
  });
});

describe('FrustumUtils', () => {
  it('normalizes planes extracted from a view-projection matrix', () => {
    // Simple orthographic-ish matrix; the only invariant asserted here is that
    // every extracted plane normal is unit length after normalization. On its
    // own that is weak — it says nothing about the plane CONSTANTS or about
    // which matrix rows each plane comes from; the test below covers both.
    const m = [
      2, 0, 0, 0,
      0, 2, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ];
    const f = FrustumUtils.fromViewProjMatrix(m);
    expect(f.planes).toHaveLength(6);
    for (const p of f.planes) {
      const len = Math.hypot(p.normal[0], p.normal[1], p.normal[2]);
      expect(len).toBeCloseTo(1, 10);
    }
  });

  it('extracts the six planes of a known orthographic volume, in world units', () => {
    // Column-major orthographic view-proj for x,y ∈ [-10, 10], z ∈ [0, 20]
    // (WebGPU clip space, z ∈ [0, 1] — matching the near-plane extraction,
    // which uses row 2 alone rather than w + row 2).
    const m = [
      0.1, 0, 0, 0,
      0, 0.1, 0, 0,
      0, 0, 0.05, 0,
      0, 0, 0, 1,
    ];
    const f = FrustumUtils.fromViewProjMatrix(m);

    // Culling decisions are taken in WORLD units against the -0.5 m margin, so
    // they only come out right if the plane constant was divided by the normal
    // length too. Skipping `plane.distance /= len` leaves every normal unit
    // length — the assertion above still passes — while the left plane moves
    // from x = -10 to x = -15, and this box (5 m outside, 2 m outside the
    // margin) is then wrongly kept.
    const cell = (cx: number, cy: number, cz: number): AABB =>
      box(cx - 0.5, cy - 0.5, cz - 0.5, cx + 0.5, cy + 0.5, cz + 0.5);

    // Inside the volume on every axis.
    expect(FrustumUtils.isAABBVisible(f, cell(0, 0, 10))).toBe(true);
    // Just inside each face (within the volume, so kept with or without margin).
    expect(FrustumUtils.isAABBVisible(f, cell(-9, 0, 10))).toBe(true);
    expect(FrustumUtils.isAABBVisible(f, cell(9, 0, 10))).toBe(true);
    expect(FrustumUtils.isAABBVisible(f, cell(0, -9, 10))).toBe(true);
    expect(FrustumUtils.isAABBVisible(f, cell(0, 9, 10))).toBe(true);
    expect(FrustumUtils.isAABBVisible(f, cell(0, 0, 1))).toBe(true);
    expect(FrustumUtils.isAABBVisible(f, cell(0, 0, 19))).toBe(true);
    // Well outside each face — one assertion per plane, so a single mis-wired
    // plane cannot hide behind the other five.
    expect(FrustumUtils.isAABBVisible(f, cell(-12, 0, 10))).toBe(false); // left
    expect(FrustumUtils.isAABBVisible(f, cell(12, 0, 10))).toBe(false); // right
    expect(FrustumUtils.isAABBVisible(f, cell(0, -12, 10))).toBe(false); // bottom
    expect(FrustumUtils.isAABBVisible(f, cell(0, 12, 10))).toBe(false); // top
    expect(FrustumUtils.isAABBVisible(f, cell(0, 0, -2))).toBe(false); // near
    expect(FrustumUtils.isAABBVisible(f, cell(0, 0, 22))).toBe(false); // far
  });

  it('extracts the six planes under a dense rotation, where no matrix entry is zero', () => {
    // The axis-aligned fixture above pins each plane's CONSTANT, but not which
    // matrix entry every normal COMPONENT comes from: it is diagonal, so
    // m[1], m[2], m[4], m[6], m[8] and m[9] are all zero and swapping one for
    // another is an identity. Measured on that fixture alone: the bottom plane
    // reading `m[2]` instead of `m[1]`, and the near plane reading `m[6]`
    // instead of `m[2]`, both SURVIVE. A rotated view leaves no zero entry in
    // the upper 3x3, so a component read from the wrong row is observable.
    const rot = rotationAboutAxis([1, 2, 3], 0.7); // rot[r][c], world -> view
    for (const r of rot) for (const v of r) expect(Math.abs(v)).toBeGreaterThan(0.05);

    // View volume: x ∈ [-10, 10], y ∈ [-5, 5], z ∈ [0, 20]. Deliberately
    // different extents per axis, so a swap between two planes is not masked
    // by a symmetric volume. m = P · rot, column-major.
    const scale = [0.1, 0.2, 0.05];
    const m = [
      ...[0, 1, 2].flatMap((c) => [
        scale[0] * rot[0][c], scale[1] * rot[1][c], scale[2] * rot[2][c], 0,
      ]),
      0, 0, 0, 1,
    ];
    const f = FrustumUtils.fromViewProjMatrix(m);

    // A view-space point mapped back to world by the inverse rotation (the
    // transpose): the expectations are derived from the fixture rotation, not
    // from `fromViewProjMatrix`.
    const cell = (vx: number, vy: number, vz: number): AABB => {
      const wx = rot[0][0] * vx + rot[1][0] * vy + rot[2][0] * vz;
      const wy = rot[0][1] * vx + rot[1][1] * vy + rot[2][1] * vz;
      const wz = rot[0][2] * vx + rot[1][2] * vy + rot[2][2] * vz;
      return box(wx - 0.5, wy - 0.5, wz - 0.5, wx + 0.5, wy + 0.5, wz + 0.5);
    };

    // Inside on every axis, then just inside each face.
    expect(FrustumUtils.isAABBVisible(f, cell(0, 0, 10))).toBe(true);
    expect(FrustumUtils.isAABBVisible(f, cell(-9, 0, 10))).toBe(true);
    expect(FrustumUtils.isAABBVisible(f, cell(9, 0, 10))).toBe(true);
    expect(FrustumUtils.isAABBVisible(f, cell(0, -4, 10))).toBe(true);
    expect(FrustumUtils.isAABBVisible(f, cell(0, 4, 10))).toBe(true);
    expect(FrustumUtils.isAABBVisible(f, cell(0, 0, 2))).toBe(true);
    expect(FrustumUtils.isAABBVisible(f, cell(0, 0, 18))).toBe(true);
    // Every corner of the volume, all still inside. Probing each plane only
    // along its OWN axis is not enough: a normal component read from the wrong
    // row can leave the sign of that one dot product unchanged (measured — the
    // near plane taking its x from `m[6]` instead of `m[2]` survives the
    // face-centre probes above). A corner loads every component at once, so a
    // mis-wired one tilts the plane into the volume and clips the corner off.
    for (const vx of [-9, 9]) {
      for (const vy of [-4, 4]) {
        for (const vz of [1, 19]) {
          expect(FrustumUtils.isAABBVisible(f, cell(vx, vy, vz))).toBe(true);
        }
      }
    }
    // Well outside each face, one assertion per plane. The cells are cubes in
    // WORLD space, so their half-diagonal (0.87 m) is the slack a plane test
    // sees; 2 m outside clears it and the -0.5 m margin both.
    expect(FrustumUtils.isAABBVisible(f, cell(-12, 0, 10))).toBe(false); // left
    expect(FrustumUtils.isAABBVisible(f, cell(12, 0, 10))).toBe(false); // right
    expect(FrustumUtils.isAABBVisible(f, cell(0, -7, 10))).toBe(false); // bottom
    expect(FrustumUtils.isAABBVisible(f, cell(0, 7, 10))).toBe(false); // top
    expect(FrustumUtils.isAABBVisible(f, cell(0, 0, -2))).toBe(false); // near
    expect(FrustumUtils.isAABBVisible(f, cell(0, 0, 22))).toBe(false); // far
  });

  it('leaves a degenerate zero-length plane normal untouched instead of producing NaN', () => {
    const m = new Array(16).fill(0);
    const f = FrustumUtils.fromViewProjMatrix(m);
    for (const p of f.planes) {
      expect(p.normal.every(Number.isFinite)).toBe(true);
      expect(Number.isFinite(p.distance)).toBe(true);
    }
  });

  it('uses the positive vertex — a box is kept while ANY corner is inside', () => {
    const b = box(-1, -1, -1, 1, 1, 1);
    // Plane facing +x, cutting at x = 0.9: the box's +x corner (x = 1) is in
    // front of it, so the box must survive. Testing the min corner instead
    // (or the centre) would wrongly cull it.
    const f: Frustum = { planes: [{ normal: [1, 0, 0], distance: -0.9 }] };
    expect(FrustumUtils.isAABBVisible(f, b)).toBe(true);
    // Move the plane past the far corner by more than the 0.5 m margin.
    const far: Frustum = { planes: [{ normal: [1, 0, 0], distance: -1.6 }] };
    expect(FrustumUtils.isAABBVisible(far, b)).toBe(false);
  });

  it('keeps an AABB up to half a metre behind the plane, and no further', () => {
    const b = box(-1, -1, -1, 1, 1, 1); // positive vertex on +x is 1
    // Plane at x = 1.4 → positive vertex 0.4 m behind it: within the margin.
    expect(FrustumUtils.isAABBVisible({ planes: [{ normal: [1, 0, 0], distance: -1.4 }] }, b)).toBe(true);
    // Plane at x = 1.6 → 0.6 m behind: past the margin, culled.
    expect(FrustumUtils.isAABBVisible({ planes: [{ normal: [1, 0, 0], distance: -1.6 }] }, b)).toBe(false);
  });

  it('keeps an AABB exactly at the margin boundary, and culls a hair past it', () => {
    // Positive vertex on +x is 1. Plane at x = 1.5 puts it exactly 0.5 m
    // behind the plane — precisely PLANE_EPSILON. `distance < EPSILON` keeps
    // this (distance === EPSILON does not satisfy strict '<'); `distance <=
    // EPSILON` would wrongly cull it, and every other test in this file
    // (which all use a 0.1 m margin either side of the boundary) still
    // passes under that mutant.
    const b = box(-1, -1, -1, 1, 1, 1);
    expect(FrustumUtils.isAABBVisible({ planes: [{ normal: [1, 0, 0], distance: -1.5 }] }, b)).toBe(true);
    // A hair past the boundary is culled either way — distinguishes "exact
    // boundary" from "always keep".
    expect(FrustumUtils.isAABBVisible({ planes: [{ normal: [1, 0, 0], distance: -1.500001 }] }, b)).toBe(false);
  });

  it('applies the same positive-vertex rule for a negative-facing normal', () => {
    const b = box(-1, -1, -1, 1, 1, 1);
    const f: Frustum = { planes: [{ normal: [-1, 0, 0], distance: -0.9 }] };
    expect(FrustumUtils.isAABBVisible(f, b)).toBe(true);
    const far: Frustum = { planes: [{ normal: [-1, 0, 0], distance: -1.6 }] };
    expect(FrustumUtils.isAABBVisible(far, b)).toBe(false);
  });
});

describe('BVH query traversal', () => {
  it('visits each visible box once and allocates no array iterators during traversal', () => {
    const meshes = row(17);
    const bvh = BVH.build(meshes);
    const region = box(-1, -1, -1, 200, 1, 1);
    let projections = 0;
    const frustum: Frustum = { planes: [{
      normal: [1, 0, 0],
      get distance() { projections++; return 1; },
    }] };
    // Observe iterator creation on the actual plane and leaf loops, including
    // destructuring swaps for negative rays. Keep the probe synchronous and
    // restore the original before assertions or any test framework calls.
    const iterate = Array.prototype[Symbol.iterator];
    let iterators = 0;
    let visible: number[], picked: number[], overlapping: number[];
    try {
      Array.prototype[Symbol.iterator] = function (this: unknown[]) {
        iterators++;
        return iterate.call(this);
      };
      visible = bvh.queryFrustum(frustum);
      picked = bvh.raycast([200, 0, 0], [-1, 0, -0]);
      overlapping = bvh.queryAABB(region);
    } finally {
      Array.prototype[Symbol.iterator] = iterate;
    }
    expect(iterators).toBe(0);
    expect(projections).toBe(2 * meshes.length - 1);
    const ids = meshes.map(m => m.expressId);
    expect(visible).toEqual(ids);
    expect(picked).toEqual(ids);
    expect(overlapping).toEqual(ids);
    // The public result arrays must remain independently caller-owned.
    visible.length = 0;
    expect(picked).toEqual(ids);
    expect(bvh.queryFrustum(frustum)).toEqual(ids);
    expect(visible).toEqual([]);
  });

  it('still requires both the original leaf and replacement mesh bounds to pass', () => {
    const mesh = cube(42, [0, 0, 0]);
    const bvh = BVH.build([mesh]);
    mesh.bounds = box(9, 9, 9, 11, 11, 11);
    for (const sign of [1, -1]) {
      const c = sign === 1 ? 10 : 0;
      expect(bvh.queryAABB(box(c, c, c, c, c, c))).toEqual([]);
      expect(bvh.raycast([c, c, c], [1, 0, 0])).toEqual([]);
      expect(bvh.queryFrustum({ planes: [{ normal: [sign, 0, 0], distance: -5 * sign }] })).toEqual([]);
    }
    expect(bvh.queryFrustum({ planes: [] })).toEqual([42]);
    expect(bvh.queryAABB(box(-1, -1, -1, 11, 11, 11))).toEqual([42]);
    expect(bvh.raycast([0, 0, 0], [1, 1, 1])).toEqual([42]);
  });

  it('keeps cancellation order near the plane margin and rejects non-finite boxes', () => {
    const huge = Number.MAX_VALUE;
    const f: Frustum = { planes: [{ normal: [1, -1, 1], distance: 0.5 }] };
    expect(BVH.build([cube(1, [huge, huge, -1], 0)]).queryFrustum(f)).toEqual([1]);
    expect(BVH.build([cube(1, [huge, huge, -1 - Number.EPSILON], 0)]).queryFrustum(f)).toEqual([]);
    for (const value of [Infinity, -Infinity, NaN]) {
      expect(BVH.build([cube(1, [value, 0, 0])]).queryFrustum({ planes: [] })).toEqual([]);
    }
  });
});

describe('BVH property harness — tree query vs. brute-force leaf oracle', () => {
  // Deterministic xorshift32, no dependency added.
  function makeRng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
      s ^= s << 13; s >>>= 0;
      s ^= s >>> 17;
      s ^= s << 5; s >>>= 0;
      return s / 4294967296;
    };
  }

  function randRange(rng: () => number, lo: number, hi: number): number {
    return lo + rng() * (hi - lo);
  }

  /** Item box: usually normal, sometimes degenerate (zero extent on an axis). */
  function randomBox(rng: () => number, mag: number): AABB {
    const cx = randRange(rng, -mag, mag);
    const cy = randRange(rng, -mag, mag);
    const cz = randRange(rng, -mag, mag);
    let hx = randRange(rng, 0, mag * 0.2);
    let hy = randRange(rng, 0, mag * 0.2);
    let hz = randRange(rng, 0, mag * 0.2);
    if (rng() < 0.15) hx = 0;
    if (rng() < 0.15) hy = 0;
    if (rng() < 0.15) hz = 0;
    return { min: [cx - hx, cy - hy, cz - hz], max: [cx + hx, cy + hy, cz + hz] };
  }

  // Independent of quickselect and query traversal. Establish the expected
  // order once for finite inputs, then scan every mesh without pruning.
  function referenceOrder(meshes: MeshWithBounds[]): MeshWithBounds[] {
    const centers = meshes.map(m => AABBUtils.center(m.bounds));
    function order(indices: number[]): MeshWithBounds[] {
      if (indices.length < 2) return indices.map(i => meshes[i]);
      const bounds = indices.map(i => meshes[i].bounds).reduce(AABBUtils.union);
      const extents = AABBUtils.size(bounds);
      const axis = extents.lastIndexOf(Math.max(...extents));
      indices.sort((a, b) => centers[a][axis] - centers[b][axis] || a - b);
      const mid = Math.floor(indices.length / 2);
      return [...order(indices.slice(0, mid)), ...order(indices.slice(mid))];
    }
    return order(meshes.map((_, i) => i));
  }

  // Leaf-level oracles: the exact predicates each query claims to accelerate,
  // applied to every item directly (no tree, so nothing to prune wrongly).
  function bruteAABB(meshes: MeshWithBounds[], q: AABB): number[] {
    return meshes.filter((m) => AABBUtils.intersects(m.bounds, q)).map((m) => m.expressId);
  }
  function bruteRay(
    meshes: MeshWithBounds[],
    origin: [number, number, number],
    dir: [number, number, number],
  ): number[] {
    // Match the original normalization even when squaring overflows or underflows.
    const len = Math.sqrt(dir[0] ** 2 + dir[1] ** 2 + dir[2] ** 2);
    const d: [number, number, number] = [dir[0] / len, dir[1] / len, dir[2] / len];
    return meshes.filter((m) => rayIntersectsAABB(origin, d, m.bounds)).map((m) => m.expressId);
  }
  function bruteFrustum(meshes: MeshWithBounds[], frustum: Frustum): number[] {
    // Test all eight corners of each finite box, without selecting a positive vertex.
    return meshes.filter(({ bounds: { min, max } }) => frustum.planes.every(({ normal, distance }) => {
      for (let mask = 0; mask < 8; mask++) {
        const x = mask & 1 ? max[0] : min[0];
        const y = mask & 2 ? max[1] : min[1];
        const z = mask & 4 ? max[2] : min[2];
        if (x * normal[0] + y * normal[1] + z * normal[2] + distance >= -0.5) return true;
      }
      return false;
    })).map(m => m.expressId);
  }
  function rayIntersectsAABB(
    origin: [number, number, number],
    direction: [number, number, number],
    aabb: AABB,
  ): boolean {
    let tmin = -Infinity, tmax = Infinity;
    for (let i = 0; i < 3; i++) {
      if (direction[i] === 0) {
        if (origin[i] < aabb.min[i] || origin[i] > aabb.max[i]) return false;
        continue;
      }
      const invD = 1 / direction[i];
      let t0 = (aabb.min[i] - origin[i]) * invD;
      let t1 = (aabb.max[i] - origin[i]) * invD;
      if (invD < 0) [t0, t1] = [t1, t0];
      tmin = Math.max(tmin, t0);
      tmax = Math.min(tmax, t1);
      if (tmax * (1 + 2 ** -40) < tmin) return false;
    }
    return tmax >= 0;
  }

  it('preserves slab rounding, parallel axes and exceptional normalized directions', () => {
    const directions: [number, number, number][] = [
      [0, 0, 0], [1, -0, 0], [-1, -1, 1], [1, 1, 0],
      [Number.MIN_VALUE, 1, 0], [Number.MIN_VALUE, Number.MIN_VALUE, Number.MIN_VALUE],
      [Number.MAX_VALUE, 1, 0], [Infinity, 0, 0], [0, NaN, 0],
    ];
    const meshes = [
      cube(1, [0, 0, 0], 0), cube(2, [1, 1 + 2 ** -42, 0], 0),
      cube(3, [1, 1 + 2 ** -38, 0], 0), cube(4, [-1, 1, 0], 1),
      cube(5, [1e300, 0, 0], 1e290),
    ];
    for (const mesh of meshes) {
      const bvh = BVH.build([mesh]);
      for (const dir of directions) {
        expect(bvh.raycast([0, 0, 0], dir)).toEqual(bruteRay([mesh], [0, 0, 0], dir));
      }
    }
  });

  it('agrees with the brute-force oracle across randomized configurations (200+ queries/type)', async () => {
    const rng = makeRng(0xC0FFEE);
    const planeRng = makeRng(0xBEAD);
    const configs = 13;
    const queriesPerConfig = 18;
    let aabbChecked = 0, rayChecked = 0, frustumChecked = 0;

    for (let c = 0; c < configs; c++) {
      // The last two configurations cross the >1024 async partition threshold.
      const large = c >= configs - 2;
      const n = large ? 2049 : 1 + Math.floor(rng() * 25);
      const mag = c === configs - 1 ? 1e120 : [1, 100, 1e5][c % 3];
      const meshes: MeshWithBounds[] = [];
      for (let i = 0; i < n; i++) meshes.push({ expressId: i + 1, bounds: randomBox(rng, mag) });
      // Occasional duplicate expressId (submeshes sharing one element id).
      if (meshes.length > 1 && (large || rng() < 0.3)) {
        meshes.push({ expressId: meshes[0].expressId, bounds: randomBox(rng, mag) });
      }
      const ordered = referenceOrder(meshes);
      const bvh = BVH.build(meshes);
      const asyncBvh = await BVH.buildAsync(meshes, 4, async () => {});

      for (let q = 0; q < queriesPerConfig; q++) {
        const qbox = randomBox(rng, mag * 1.5);
        const expectedAabb = bruteAABB(ordered, qbox);
        expect(bvh.queryAABB(qbox)).toEqual(expectedAabb);
        expect(asyncBvh.queryAABB(qbox)).toEqual(expectedAabb);
        aabbChecked++;

        const origin: [number, number, number] = [
          randRange(rng, -mag, mag), randRange(rng, -mag, mag), randRange(rng, -mag, mag),
        ];
        let dir: [number, number, number] = [
          randRange(rng, -1, 1), randRange(rng, -1, 1), randRange(rng, -1, 1),
        ];
        if (rng() < 0.3) {
          const axis = Math.floor(rng() * 3);
          dir = [0, 0, 0];
          dir[axis] = rng() < 0.5 ? 1 : -1;
        }
        const expectedRay = bruteRay(ordered, origin, dir);
        expect(bvh.raycast(origin, dir)).toEqual(expectedRay);
        expect(asyncBvh.raycast(origin, dir)).toEqual(expectedRay);
        rayChecked++;

        const fb = randomBox(rng, mag * 1.5);
        const frustum: Frustum = {
          planes: [
            { normal: [1, 0, 0], distance: -fb.min[0] },
            { normal: [-1, 0, 0], distance: fb.max[0] },
            { normal: [0, 1, 0], distance: -fb.min[1] },
            { normal: [0, -1, 0], distance: fb.max[1] },
            { normal: [0, 0, 1], distance: -fb.min[2] },
            { normal: [0, 0, -1], distance: fb.max[2] },
          ],
        };
        if (q % 2 === 1) {
          frustum.planes.unshift({
            normal: [planeRng() - 0.5, planeRng() - 0.5, planeRng() - 0.5],
            distance: mag * (planeRng() - 0.5),
          });
        }
        const expectedFrustum = bruteFrustum(ordered, frustum);
        expect(bvh.queryFrustum(frustum)).toEqual(expectedFrustum);
        expect(asyncBvh.queryFrustum(frustum)).toEqual(expectedFrustum);
        frustumChecked++;
      }
    }

    expect(aabbChecked).toBeGreaterThanOrEqual(200);
    expect(rayChecked).toBeGreaterThanOrEqual(200);
    expect(frustumChecked).toBeGreaterThanOrEqual(200);
  });
});
