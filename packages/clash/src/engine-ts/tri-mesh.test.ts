/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Exact-value pins for the two BVH-driven point probes, `containsPoint` and
 * `closestOnSurface`.
 *
 * The literals below are the values the pre-BVH linear scans produced, to the
 * last bit, and `rust/clash/src/kernel_tests.rs::probe_fixture_matches_the_ts_kernel`
 * asserts the SAME literals on the SAME fixture. Two things are pinned at once:
 * that BVH traversal did not change the answer, and that the TS and Rust
 * kernels still agree bit-for-bit (`toBe` on a number is `Object.is`, so a
 * one-ulp drift fails — the differential suite's 1e-6 epsilon would not catch
 * it). Keep the two fixtures in lockstep.
 *
 * The prism is deliberately not axis-aligned on one face, so the slanted face
 * makes most of the expected distances irrational and a wrong-but-close
 * candidate set cannot coincidentally reproduce them.
 */

import { describe, expect, it } from 'vitest';
import { RAY_DIR, RAY_EPS, TriMesh } from './tri-mesh.js';
import type { Vec3 } from '../types.js';
import { closestPtPointTriangle } from '../math/triangle-distance.js';
import { distSq } from '../math/vec3.js';

/** Triangular prism: footprint (0,0)-(2,0)-(0,2), extruded z 0 → 1. */
const PRISM_POSITIONS = new Float32Array([
  0, 0, 0, 2, 0, 0, 0, 2, 0,
  0, 0, 1, 2, 0, 1, 0, 2, 1,
]);
const PRISM_INDICES = new Uint32Array([
  0, 1, 2, 3, 4, 5, 0, 1, 4, 0, 4, 3, 1, 2, 5, 1, 5, 4, 2, 0, 3, 2, 3, 5,
]);

/** `[point, inside, closestOnSurface]` — shared with the Rust fixture. */
const PROBES: ReadonlyArray<readonly [Vec3, boolean, number]> = [
  // Closest feature is the slanted face → irrational.
  [[0.9, 0.85, 0.5], true, 0.17677669529663689],
  // Closest feature is the x = 0 face → exact.
  [[0.3, 0.4, 0.5], true, 0.29999999999999999],
  // Outside, past the slanted face.
  [[1.5, 1.5, 0.5], false, 0.70710678118654757],
  // Inside, closest to the z = 0 cap (a different closest-point branch).
  [[0.05, 0.05, 0.02], true, 0.02],
  // Outside and above: closest feature is the slanted face's top EDGE.
  [[1.9, 1.9, 1.5], false, 1.3674794331177342],
  // Outside along -x, closest to the x = 0 face's interior.
  [[-0.75, 0.125, 0.5], false, 0.75],
];

/**
 * Points whose ray meets an edge of a 1.2 x 4.762 x 0.616 box within rounding.
 * Shared with `rays_through_an_edge_match_the_ts_kernel` in `kernel_tests.rs`.
 */
const EDGE_RAYS: ReadonlyArray<readonly [Vec3, boolean]> = [
  // Two triangles claimed the ray.
  [[1.1653035804939766, 0.7902272377164152, 0.5384163374467921], true],
  [[1.0426794744096697, 2.7184246030654675, 0.264220500562136], true],
  // No triangle claimed it.
  [[0.3850386400909595, 1.663890841381196, 0.48008382726082854], true],
  [[0.98192380744343, 4.384280955903568, 0.03220329378096998], true],
  // The box test dropped both triangles at a box edge.
  [[0.9629654785307745, 1.0975576742563884, 0.08597458701878835], true],
  [[1.049740348663181, 4.468235894347466, 0.2800090953735656], true],
  // Outside, through an edge.
  [[-0.3548665610833879, -0.6711705963759734, -0.8664775140760819], false],
  [[-0.07765471476860619, -0.9554192104192697, -0.6174409002046839], false],
];

function edgeRayBox(): TriMesh {
  const [x, y, z] = [1.2, 4.762, 0.616];
  const positions = [0, 0, 0, x, 0, 0, x, y, 0, 0, y, 0, 0, 0, z, x, 0, z, x, y, z, 0, y, z];
  const indices = [
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
    1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
  ];
  return new TriMesh(new Float32Array(positions), new Uint32Array(indices));
}

describe('TriMesh point probes', () => {
  const mesh = new TriMesh(PRISM_POSITIONS, PRISM_INDICES);

  for (const [p, inside, distance] of PROBES) {
    it(`containsPoint ${JSON.stringify(p)} === ${inside}`, () => {
      expect(mesh.containsPoint(p)).toBe(inside);
    });

    it(`closestOnSurface ${JSON.stringify(p)} is exact`, () => {
      expect(mesh.closestOnSurface(p)[0]).toBe(distance);
    });
  }

  it.each(EDGE_RAYS)('counts one crossing where the ray from %j meets an edge', (p, inside) => {
    expect(edgeRayBox().containsPoint(p)).toBe(inside);
  });

  it('finds a near triangle the seed cube missed, behind a wide-AABB decoy', () => {
    // The DECOY is one big slanted triangle whose AABB swallows the probe cube
    // while its surface sits 0.548 away. The real nearest surface is a fine grid
    // at z = 0.435, OUTSIDE the seed cube (half-size 0.29 for this extent and
    // triangle count). So the first candidate set contains only the decoy and its
    // minimum, 0.548, is NOT the answer — the widened second query at half-size
    // 0.548 is what pulls in the grid. Every expectation is checked against a
    // brute-force scan, so returning the decoy's distance fails.
    const A = 0.95;
    const SPAN = 1.16;
    const Z = 0.435;
    const positions: number[] = [-A, -A, -A, A, -A, A, -A, A, A];
    const indices: number[] = [0, 1, 2];
    const k = 16;
    const base = 3;
    for (let j = 0; j <= k; j += 1) {
      for (let i = 0; i <= k; i += 1) {
        positions.push(-SPAN + (2 * SPAN * i) / k, -SPAN + (2 * SPAN * j) / k, Z);
      }
    }
    for (let j = 0; j < k; j += 1) {
      for (let i = 0; i < k; i += 1) {
        const p0 = base + j * (k + 1) + i;
        indices.push(p0, p0 + 1, p0 + k + 2, p0, p0 + k + 2, p0 + k + 1);
      }
    }
    const mesh = new TriMesh(new Float32Array(positions), new Uint32Array(indices));
    expect(mesh.count).toBe(513);

    const scan = (p: Vec3): number => {
      let best = Infinity;
      for (let t = 0; t < mesh.count; t += 1) {
        const [a, b, c] = mesh.tri(t);
        const q = closestPtPointTriangle(p, a, b, c);
        const d2 = distSq(p, q);
        if (d2 < best) best = d2;
      }
      return Math.sqrt(best);
    };

    // The probe that discriminates: the answer must be the grid (~0.435), not
    // the decoy (~0.548) the seed cube found first.
    const centre: Vec3 = [0, 0, 0];
    expect(mesh.closestOnSurface(centre)[0]).toBe(scan(centre));
    expect(mesh.closestOnSurface(centre)[0]).toBeLessThan(0.5);

    for (const p of [[0.1, -0.2, 0.05], [0, 0, -0.8], [0.4, 0.4, 0.3], [9, 9, 9]] as Vec3[]) {
      expect(mesh.closestOnSurface(p)[0]).toBe(scan(p));
    }
  });

  it('reports Infinity for an empty mesh', () => {
    const empty = new TriMesh(new Float32Array(), new Uint32Array());
    expect(empty.closestOnSurface([0, 0, 0])[0]).toBe(Infinity);
    expect(empty.containsPoint([0, 0, 0])).toBe(false);
  });
});

/**
 * Brute-force `containsPoint`: the SAME crossing rule (`rayCrosses`), over
 * EVERY triangle instead of the BVH's candidate set. This is the oracle the
 * BVH acceleration never had — `closestOnSurface` has one (the `scan` above,
 * and `kernel_tests.rs:465`), but `containsPoint`'s "the candidate set is a
 * superset of what a linear scan would count" was asserted only in a doc
 * comment, so nothing in the suite would have noticed the traversal starting
 * to prune a triangle the ray really hits.
 *
 * Written out over flat typed arrays, with no per-probe allocation: through the
 * tuple-allocating `sub`/`cross` this sweep (~32 000 probes x 2048 triangles)
 * was GC-bound, and took 108.8s on a contended CI runner against its 60s budget
 * (CI run 31946652782). The expressions keep the association order of
 * `math/vec3.ts` (`dot` sums left to right), so every verdict is bit-identical.
 */
function makeContainsPointScan(mesh: TriMesh): (p: Vec3) => boolean {
  const n = mesh.count;
  const verts = new Float64Array(n * 9);
  for (let t = 0; t < n; t += 1) verts.set(mesh.tri(t).flat(), t * 9);
  const [rx, ry, rz] = RAY_DIR;
  const side = (ax: number, ay: number, az: number, bx: number, by: number, bz: number): number => {
    const s = rx * (ay * bz - az * by) + ry * (az * bx - ax * bz) + rz * (ax * by - ay * bx);
    if (s !== 0) return s;
    const order = ax - bx || ay - by || az - bz;
    return order === 0 ? 0 : order < 0 ? Number.MIN_VALUE : -Number.MIN_VALUE;
  };
  return ([px, py, pz]: Vec3): boolean => {
    let crossings = 0;
    for (let o = 0; o < n * 9; o += 9) {
      const ax = verts[o] - px;
      const ay = verts[o + 1] - py;
      const az = verts[o + 2] - pz;
      const bx = verts[o + 3] - px;
      const by = verts[o + 4] - py;
      const bz = verts[o + 5] - pz;
      const wc = side(ax, ay, az, bx, by, bz);
      if (wc === 0) continue;
      const cx = verts[o + 6] - px;
      const cy = verts[o + 7] - py;
      const cz = verts[o + 8] - pz;
      const wa = side(bx, by, bz, cx, cy, cz);
      if (wa === 0 || wa > 0 !== wc > 0) continue;
      const wb = side(cx, cy, cz, ax, ay, az);
      if (wb === 0 || wb > 0 !== wc > 0) continue;
      const ahead =
        wa * (rx * ax + ry * ay + rz * az) + wb * (rx * bx + ry * by + rz * bz) + wc * (rx * cx + ry * cy + rz * cz);
      if (ahead / (wa + wb + wc) > RAY_EPS) crossings += 1;
    }
    return (crossings & 1) === 1;
  };
}

/** Closed UV sphere, radius `r`, `lon` segments x `lat` rings: `lon*(2*lat-2)`
 * triangles — a mesh whose triangles are small relative to the whole, so the
 * BVH actually has something to prune (a 12-triangle box does not). */
function uvSphere(r: number, lon: number, lat: number): TriMesh {
  const pos: number[] = [];
  for (let j = 0; j < lat; j += 1) {
    const phi = (Math.PI * j) / (lat - 1);
    for (let i = 0; i < lon; i += 1) {
      const th = (2 * Math.PI * i) / lon;
      pos.push(r * Math.sin(phi) * Math.cos(th), r * Math.sin(phi) * Math.sin(th), r * Math.cos(phi));
    }
  }
  const idx: number[] = [];
  for (let j = 0; j < lat - 1; j += 1) {
    for (let i = 0; i < lon; i += 1) {
      const a = j * lon + i;
      const b = j * lon + ((i + 1) % lon);
      const c = a + lon;
      const d = b + lon;
      // Both quad halves on every ring, poles included: the pole rings' outer
      // triangle is zero-area and never crossed, so the count stays exactly
      // `lon * (lat - 1) * 2`.
      idx.push(a, b, d, a, d, c);
    }
  }
  return new TriMesh(new Float32Array(pos), new Uint32Array(idx));
}

/** Closed CONCAVE L-prism: the L footprint extruded z = 0..1. Concavity means
 * the ray can re-enter, so the crossing count is genuinely > 1 and a dropped
 * candidate flips the parity rather than being masked. */
function lPrism(): TriMesh {
  const fp: [number, number][] = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]];
  const pos: number[] = [];
  for (const [x, y] of fp) pos.push(x, y, 0);
  for (const [x, y] of fp) pos.push(x, y, 1);
  const idx: number[] = [];
  for (let k = 1; k < 5; k += 1) idx.push(0, k + 1, k, 6, 6 + k, 6 + k + 1); // caps (fans)
  for (let k = 0; k < 6; k += 1) {
    const a = k;
    const b = (k + 1) % 6;
    idx.push(a, b, 6 + b, a, 6 + b, 6 + a);
  }
  return new TriMesh(new Float32Array(pos), new Uint32Array(idx));
}

describe('containsPoint against a brute-force oracle', () => {
  // Deterministic LCG: the sweep must be the same 40 000 probes on every run.
  let seed = 987654321;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

  it.each([
    ['2048-triangle sphere', () => { const m = uvSphere(1, 32, 33); expect(m.count).toBe(2048); return m; }, [-1.3, -1.3, -1.3], [2.6, 2.6, 2.6]],
    ['concave L-prism', () => lPrism(), [-0.3, -0.3, -0.3], [2.6, 2.6, 1.6]],
  ] as [string, () => TriMesh, Vec3, Vec3][])(
    'agrees with an exhaustive scan on %s, over 20k random points and every vertex',
    (_name, build, origin, span) => {
      const mesh = build();
      const containsPointByScan = makeContainsPointScan(mesh);
      let probes = 0;
      let mismatches = 0;
      let inside = 0;
      // One `expect` per probe costs more than the scan itself, so tally and
      // assert once — a single mismatch still fails the test.
      const check = (p: Vec3) => {
        const got = mesh.containsPoint(p);
        if (got !== containsPointByScan(p)) mismatches += 1;
        if (got) inside += 1;
        probes += 1;
      };
      for (let n = 0; n < 20000; n += 1) {
        check([origin[0] + rnd() * span[0], origin[1] + rnd() * span[1], origin[2] + rnd() * span[2]]);
      }
      // Every triangle vertex nudged just off the surface in z: the grazing
      // cases, where a pruned candidate is likeliest to change the parity.
      for (let t = 0; t < mesh.count; t += 1) {
        for (const vert of mesh.tri(t)) {
          check([vert[0], vert[1], vert[2] + 1e-9]);
          check([vert[0], vert[1], vert[2] - 1e-9]);
        }
      }
      expect(mismatches).toBe(0);
      expect(probes).toBeGreaterThan(20000);
      // Guard against a vacuous sweep: the probe cloud must straddle the
      // surface, or "0 mismatches" would only prove both sides say `false`.
      expect(inside).toBeGreaterThan(1000);
      expect(inside).toBeLessThan(probes - 1000);
    },
    // 32 288 probes x an all-triangle scan each. ~0.2s on a dev machine with
    // the hoisted oracle above; the budget is sized for a contended CI runner,
    // which was measured ~14x slower on this sweep.
    60_000,
  );
});
