/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  earClip,
  groupRingsByNesting,
  joinHoles,
  triangulateRings,
  type Pt,
} from './fill-triangulate.js';
import { chooseBridgeAnchor } from './fill-bridge-anchor.js';
import { orient, pointOnSegment, properlyCross, ringScale, samePoint } from './fill-predicates.js';

/**
 * Independent brute-force reference implementations of the exact specification
 * (no linked lists, bitsets, waitlists, grids, or AABB culling) so equivalence
 * tests compare against the unoptimised definition directly.
 */
function refPointInTriangle(p: Pt, a: Pt, b: Pt, c: Pt): boolean {
  const s1 = (p.x - c.x) * (a.z - c.z) - (a.x - c.x) * (p.z - c.z);
  const s2 = (p.x - a.x) * (b.z - a.z) - (b.x - a.x) * (p.z - a.z);
  const s3 = (p.x - b.x) * (c.z - b.z) - (c.x - b.x) * (p.z - b.z);
  const hasNeg = s1 < 0 || s2 < 0 || s3 < 0;
  const hasPos = s1 > 0 || s2 > 0 || s3 > 0;
  return !(hasNeg && hasPos);
}

function refEarClip(ring: ReadonlyArray<Pt>): number[][] {
  const n = ring.length;
  if (n < 3) return [];
  const scale = ringScale(ring);
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    area2 += a.x * b.z - b.x * a.z;
  }
  const indices: number[] = [];
  for (let i = 0; i < n; i++) indices.push(area2 > 0 ? i : n - 1 - i);

  const triangles: number[][] = [];
  let safety = indices.length * indices.length;
  while (indices.length > 3 && safety-- > 0) {
    let found = false;
    const m = indices.length;
    for (let i = 0; i < m; i++) {
      const ia = indices[(i + m - 1) % m];
      const ib = indices[i];
      const ic = indices[(i + 1) % m];
      const a = ring[ia];
      const b = ring[ib];
      const c = ring[ic];
      if (orient(a, b, c) <= 0) continue;
      let ear = true;
      for (let j = 0; j < m; j++) {
        const ij = indices[j];
        if (ij === ia || ij === ib || ij === ic) continue;
        const p = ring[ij];
        if (samePoint(p, a, scale) || samePoint(p, b, scale) || samePoint(p, c, scale)) continue;
        if (orient(ring[indices[(j + m - 1) % m]], p, ring[indices[(j + 1) % m]]) > 0) continue;
        if (refPointInTriangle(p, a, b, c)) {
          ear = false;
          break;
        }
      }
      if (!ear) continue;
      triangles.push([ia, ib, ic]);
      indices.splice(i, 1);
      found = true;
      break;
    }
    if (found) continue;
    let deg = -1;
    for (let i = 0; i < m; i++) {
      if (orient(ring[indices[(i + m - 1) % m]], ring[indices[i]], ring[indices[(i + 1) % m]]) === 0) {
        deg = i;
        break;
      }
    }
    if (deg < 0) break;
    indices.splice(deg, 1);
  }
  if (indices.length === 3) triangles.push([indices[0], indices[1], indices[2]]);
  return triangles;
}

function refChooseBridgeAnchor(boundary: readonly Pt[], hole: readonly Pt[], startIdx: number): number {
  if (boundary.length === 0) return -1;
  const start = hole[startIdx];
  if (start === undefined) return -1;
  const ranked = boundary
    .map((p, i) => ({
      i,
      right: p.x > start.x,
      d: (p.x - start.x) ** 2 + (p.z - start.z) ** 2,
    }))
    .sort((a, b) => (a.right === b.right ? a.d - b.d : a.right ? -1 : 1));
  for (const cand of ranked) {
    const a = boundary[cand.i];
    const b = start;
    let clear = true;
    for (let i = 0; i < boundary.length && clear; i++) {
      const j = (i + 1) % boundary.length;
      if (i !== cand.i && j !== cand.i && properlyCross(a, b, boundary[i], boundary[j])) clear = false;
      if (i !== cand.i && pointOnSegment(boundary[i], a, b, false)) clear = false;
    }
    for (let i = 0; i < hole.length && clear; i++) {
      const j = (i + 1) % hole.length;
      if (i !== startIdx && j !== startIdx && properlyCross(a, b, hole[i], hole[j])) clear = false;
      if (i !== startIdx && pointOnSegment(hole[i], a, b, false)) clear = false;
    }
    if (clear) return cand.i;
  }
  return ranked[0].i;
}

function makeCurvedWallRing(segs: number): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i <= segs; i++) {
    const a = (1.8 * Math.PI * i) / segs;
    pts.push({ x: Math.cos(a) * 10, z: Math.sin(a) * 10 });
  }
  for (let i = segs; i >= 0; i--) {
    const a = (1.8 * Math.PI * i) / segs;
    pts.push({ x: Math.cos(a) * 9.5, z: Math.sin(a) * 9.5 });
  }
  return pts;
}

function makeCurvedSlabWithHoles(segs: number, holeCount: number): { outer: Pt[]; holes: Pt[][] } {
  const outer: Pt[] = [];
  for (let i = 0; i < segs; i++) {
    const a = (2 * Math.PI * i) / segs;
    outer.push({ x: Math.cos(a) * 20, z: Math.sin(a) * 20 });
  }
  const holes: Pt[][] = [];
  const hSegs = Math.max(8, Math.floor(segs / (holeCount * 4)));
  for (let h = 0; h < holeCount; h++) {
    const ang = (2 * Math.PI * h) / holeCount;
    const cx = Math.cos(ang) * 10;
    const cz = Math.sin(ang) * 10;
    const hole: Pt[] = [];
    for (let i = 0; i < hSegs; i++) {
      const a = (2 * Math.PI * i) / hSegs;
      hole.push({ x: cx + Math.cos(a) * 2, z: cz + Math.sin(a) * 2 });
    }
    holes.push(hole);
  }
  return { outer, holes };
}

function countHypotCalls(fn: () => void): number {
  const orig = Math.hypot;
  let calls = 0;
  Math.hypot = (...args: number[]) => {
    calls++;
    return orig.apply(Math, args);
  };
  try {
    fn();
  } finally {
    Math.hypot = orig;
  }
  return calls;
}

describe('fill triangulation work-count regressions (no wall-clock)', () => {
  it('earClip performs O(n) orientation calls instead of O(n^3) rescans on curved wall rings', () => {
    const r130 = makeCurvedWallRing(64);
    const r258 = makeCurvedWallRing(128);
    let tris130: number[][] = [];
    let tris258: number[][] = [];
    const calls130 = countHypotCalls(() => {
      tris130 = earClip(r130);
    });
    const calls258 = countHypotCalls(() => {
      tris258 = earClip(r258);
    });

    assert.strictEqual(tris130.length, r130.length - 2);
    assert.strictEqual(tris258.length, r258.length - 2);
    assert.ok(
      calls130 <= 10 * r130.length,
      `expected linear Math.hypot calls (<= ${10 * r130.length}) on 130v ring, got ${calls130}`,
    );
    const ratio = calls258 / calls130;
    assert.ok(
      ratio <= 2.5,
      `expected ~2x linear scaling from 130v to 258v, got ${ratio.toFixed(2)}x (${calls130} -> ${calls258})`,
    );
  });

  it('joinHoles / chooseBridgeAnchor prunes distant edges via segment AABBs on holed slabs', () => {
    const { outer, holes } = makeCurvedSlabWithHoles(256, 8);
    let stitched: Pt[] = [];
    const calls = countHypotCalls(() => {
      stitched = joinHoles(outer, holes);
    });
    assert.strictEqual(stitched.length, outer.length + holes.reduce((s, h) => s + h.length + 2, 0));
    assert.ok(
      calls <= 200,
      `expected AABB-culled bridge checks (<= 200 Math.hypot calls), got ${calls}`,
    );
  });

  it('groupRingsByNesting prunes disjoint ring pairs and distant edges via AABBs', () => {
    const { outer, holes } = makeCurvedSlabWithHoles(128, 16);
    let groups = groupRingsByNesting([]);
    const calls = countHypotCalls(() => {
      groups = groupRingsByNesting([outer, ...holes]);
    });
    assert.strictEqual(groups.length, 1);
    assert.strictEqual(groups[0].holes.length, 16);
    assert.ok(
      calls <= 500,
      `expected AABB-culled nesting checks (<= 500 Math.hypot calls), got ${calls}`,
    );
  });
});

describe('fill triangulation exact byte-for-byte equivalence', () => {
  it('matches the brute-force reference across 20,000+ diverse and combined rings', () => {
    let seed = 0x20261225;
    const rnd = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const rndRange = (lo: number, hi: number): number => lo + rnd() * (hi - lo);

    const kinds = [
      'small', 'convex', 'concave_star', 'spiral', 'comb', 'collinear',
      'repeated', 'holes', 'self_crossing', 'outlier_grid', 'nan', 'combined',
      'tiny', 'huge', 'subnormal', 'micro', 'km', 'slanted',
    ] as const;

    const TOTAL = 21_600;
    for (let iter = 0; iter < TOTAL; iter++) {
      const kind = kinds[iter % kinds.length];
      const cw = rnd() < 0.5;
      const scaleExp = kind === 'tiny' ? -155 + rnd() * 25
        : kind === 'huge' ? 135 + rnd() * 30
        : kind === 'subnormal' ? -306 + rnd() * 12
        : kind === 'micro' ? -8 + rnd() * 4
        : kind === 'km' ? 5 + rnd() * 3
        : 0;
      const mult = Math.pow(10, scaleExp);
      const ox = kind === 'km' ? (rnd() - 0.5) * 1e7 : 0;
      const oz = kind === 'km' ? (rnd() - 0.5) * 1e7 : 0;

      let pts: Pt[] = [];
      if (kind === 'small') {
        const n = Math.floor(rnd() * 13); // 0..12 including degenerate < 3
        for (let i = 0; i < n; i++) {
          const a = (i / Math.max(1, n)) * Math.PI * 2;
          pts.push({ x: Math.cos(a) * rndRange(1, 10), z: Math.sin(a) * rndRange(1, 10) });
        }
      } else if (kind === 'convex') {
        const n = 3 + Math.floor(rnd() * 35);
        const angles = Array.from({ length: n }, () => rnd() * Math.PI * 2).sort((a, b) => a - b);
        pts = angles.map((a) => ({ x: Math.cos(a) * 10, z: Math.sin(a) * 10 }));
      } else if (kind === 'concave_star') {
        const n = 6 + Math.floor(rnd() * 25) * 2;
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2;
          const r = i % 2 === 0 ? 10 : rndRange(1, 9.5);
          pts.push({ x: Math.cos(a) * r, z: Math.sin(a) * r });
        }
      } else if (kind === 'spiral') {
        const n = 10 + Math.floor(rnd() * 35);
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * rndRange(2, 7);
          const r = 10 - (i / n) * 8;
          pts.push({ x: Math.cos(a) * r, z: Math.sin(a) * r });
        }
      } else if (kind === 'comb') {
        const teeth = 3 + Math.floor(rnd() * 16);
        pts.push({ x: 0, z: 0 }, { x: teeth * 2, z: 0 }, { x: teeth * 2, z: 10 });
        for (let i = teeth - 1; i >= 0; i--) {
          pts.push(
            { x: i * 2 + 1.5, z: 10 },
            { x: i * 2 + 1.0, z: rndRange(0.5, 5) },
            { x: i * 2 + 0.5, z: 10 },
          );
        }
        pts.push({ x: 0, z: 10 });
      } else if (kind === 'collinear') {
        const base: Pt[] = [
          { x: 0, z: 0 }, { x: 10, z: 0 }, { x: 10, z: 10 }, { x: 5, z: 5 }, { x: 0, z: 10 },
        ];
        for (let i = 0; i < base.length; i++) {
          const a = base[i];
          const b = base[(i + 1) % base.length];
          const subdiv = 1 + Math.floor(rnd() * 6);
          for (let k = 0; k < subdiv; k++) {
            const t = k / subdiv;
            pts.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
          }
        }
      } else if (kind === 'repeated') {
        const n = 5 + Math.floor(rnd() * 25);
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2;
          const r = rndRange(2, 10);
          const p = { x: Math.cos(a) * r, z: Math.sin(a) * r };
          pts.push(p);
          if (rnd() < 0.35) pts.push({ x: p.x, z: p.z });
          if (rnd() < 0.15) pts.push({ x: p.x + 1e-13, z: p.z - 1e-13 });
        }
      } else if (kind === 'holes') {
        const nOut = 10 + Math.floor(rnd() * 20);
        const outer: Pt[] = [];
        for (let i = 0; i < nOut; i++) {
          const a = (i / nOut) * Math.PI * 2;
          const r = i % 2 === 0 ? 20 : rndRange(14, 20);
          outer.push({ x: Math.cos(a) * r, z: Math.sin(a) * r });
        }
        const hCount = 1 + Math.floor(rnd() * 8);
        const holes: Pt[][] = [];
        for (let h = 0; h < hCount; h++) {
          const ang = (h / hCount) * Math.PI * 2;
          const cx = Math.cos(ang) * 7;
          const cz = Math.sin(ang) * 7;
          const hn = 3 + Math.floor(rnd() * 8);
          const hole: Pt[] = [];
          for (let i = 0; i < hn; i++) {
            const a = (i / hn) * Math.PI * 2;
            const r = rndRange(0.5, 1.6);
            hole.push({ x: cx + Math.cos(a) * r, z: cz + Math.sin(a) * r });
          }
          holes.push(hole);
        }
        pts = joinHoles(outer, holes);
      } else if (kind === 'self_crossing') {
        const n = 4 + Math.floor(rnd() * 30);
        for (let i = 0; i < n; i++) pts.push({ x: rndRange(-10, 10), z: rndRange(-10, 10) });
      } else if (kind === 'outlier_grid') {
        const segs = 24;
        for (let i = 0; i <= segs; i++) {
          const a = (1.6 * Math.PI * i) / segs;
          pts.push({ x: Math.cos(a), z: Math.sin(a) });
        }
        pts.push({ x: 1e6, z: 1e6 });
        for (let i = segs; i >= 0; i--) {
          const a = (1.6 * Math.PI * i) / segs;
          pts.push({ x: Math.cos(a) * 0.9, z: Math.sin(a) * 0.9 });
        }
      } else if (kind === 'nan') {
        const n = 4 + Math.floor(rnd() * 25);
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2;
          const r = rndRange(2, 10);
          const p = { x: Math.cos(a) * r, z: Math.sin(a) * r };
          if (rnd() < 0.15) p.x = NaN;
          if (rnd() < 0.15) p.z = NaN;
          if (rnd() < 0.05) p.x = rnd() < 0.5 ? Infinity : -Infinity;
          pts.push(p);
        }
      } else if (kind === 'slanted') {
        // Slanted rectangle with points a hair apart along its sides: ears so
        // thin that the exact test accepts points outside the triangle.
        const t = rnd() * 6.3, cos = Math.cos(t), sin = Math.sin(t);
        const w = 1 + Math.floor(rnd() * 20), h = 1 + Math.floor(rnd() * 20);
        const corners = [[0, 0], [w, 0], [w, h], [0, h]];
        for (let k = 0; k < 4; k++) {
          const p = corners[k], q = corners[(k + 1) % 4];
          const at = [0];
          for (let i = 2 + Math.floor(rnd() * 7); i > 0; i--) at.push(rnd() < 0.5 ? rnd() : 10 ** (-rnd() * 8));
          for (const u of at.sort((a, b) => a - b)) {
            const x = p[0] + (q[0] - p[0]) * u, z = p[1] + (q[1] - p[1]) * u;
            pts.push({ x: x * cos - z * sin, z: x * sin + z * cos });
          }
        }
      } else if (kind === 'combined') {
        // Concave + collinear + duplicates + near-duplicates + holes in ONE record
        const nOut = 14 + Math.floor(rnd() * 14) * 2;
        const outer: Pt[] = [];
        for (let i = 0; i < nOut; i++) {
          const a = (i / nOut) * Math.PI * 2;
          const r = i % 2 === 0 ? 20 : rndRange(13, 19);
          const p = { x: Math.cos(a) * r, z: Math.sin(a) * r };
          outer.push(p);
          if (i % 5 === 0) outer.push({ x: p.x, z: p.z });
          if (i % 7 === 0) outer.push({ x: p.x + 1e-13, z: p.z });
        }
        outer.splice(1, 0, {
          x: (outer[0].x + outer[1].x) / 2,
          z: (outer[0].z + outer[1].z) / 2,
        });
        const hCount = 1 + Math.floor(rnd() * 4);
        const holes: Pt[][] = [];
        for (let h = 0; h < hCount; h++) {
          const ang = (h / hCount) * Math.PI * 2;
          const cx = Math.cos(ang) * 6;
          const cz = Math.sin(ang) * 6;
          holes.push([
            { x: cx - 1, z: cz - 1 },
            { x: cx, z: cz - 1 },
            { x: cx + 1, z: cz - 1 },
            { x: cx + 1, z: cz + 1 },
            { x: cx - 1, z: cz + 1 },
          ]);
        }
        pts = joinHoles(outer, holes);
      } else {
        const n = 8 + Math.floor(rnd() * 25);
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2;
          pts.push({ x: Math.cos(a) * rndRange(2, 10), z: Math.sin(a) * rndRange(2, 10) });
        }
        if (rnd() < 0.5 && pts.length > 4) {
          pts.splice(2, 0, { x: (pts[1].x + pts[2].x) / 2, z: (pts[1].z + pts[2].z) / 2 });
        }
        if (rnd() < 0.3) pts.push({ x: pts[0].x, z: pts[0].z });
      }

      pts = pts.map((p) => ({ x: ox + p.x * mult, z: oz + p.z * mult }));
      if (cw) pts.reverse();

      const got = earClip(pts);
      const ref = refEarClip(pts);
      assert.deepStrictEqual(
        got,
        ref,
        `earClip diverged from reference at iter=${iter} kind=${kind} n=${pts.length}`,
      );
    }
  });

  it('chooseBridgeAnchor matches brute-force reference on blocking combs, ties, NaN, and extreme scales', () => {
    let seed = 0x7777aaaa;
    const rnd = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let iter = 0; iter < 500; iter++) {
      const teeth = 3 + Math.floor(rnd() * 10);
      const boundary: Pt[] = [
        { x: 0, z: 0 }, { x: teeth * 2, z: 0 }, { x: teeth * 2, z: 10 },
      ];
      for (let t = teeth - 1; t >= 0; t--) {
        boundary.push(
          { x: t * 2 + 1.5, z: 10 },
          { x: t * 2 + 1.0, z: 1 + rnd() * 4 },
          { x: t * 2 + 0.5, z: 10 },
        );
      }
      boundary.push({ x: 0, z: 10 });
      const hx = 0.3 + rnd() * (teeth * 2 - 0.8);
      const hz = 0.5 + rnd() * 9;
      const hole: Pt[] = [
        { x: hx - 0.1, z: hz - 0.1 },
        { x: hx + 0.1, z: hz - 0.1 },
        { x: hx + 0.1, z: hz + 0.1 },
        { x: hx - 0.1, z: hz + 0.1 },
      ];
      if (iter % 40 === 0) boundary[Math.floor(rnd() * boundary.length)] = { x: NaN, z: 1 };
      if (iter % 50 === 0) {
        const mult = iter % 100 === 0 ? 1e145 : 1e-145;
        for (const p of boundary) { p.x *= mult; p.z *= mult; }
        for (const p of hole) { p.x *= mult; p.z *= mult; }
      }
      const startIdx = Math.floor(rnd() * hole.length);
      assert.strictEqual(
        chooseBridgeAnchor(boundary, hole, startIdx),
        refChooseBridgeAnchor(boundary, hole, startIdx),
        `chooseBridgeAnchor diverged at iter=${iter}`,
      );
    }
  });

  it('groupRingsByNesting matches the plain definition on shared vertices, flush edges, mixed scales and non-finite points', () => {
    const inRing = (p: Pt, ring: readonly Pt[]): boolean => {
      let odd = false;
      ring.forEach((a, i) => {
        const b = ring[(i + ring.length - 1) % ring.length];
        if (a.z > p.z !== b.z > p.z && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) odd = !odd;
      });
      return odd;
    };
    const onRing = (p: Pt, ring: readonly Pt[]): boolean =>
      ring.some((a, i) => pointOnSegment(p, a, ring[(i + ring.length - 1) % ring.length], true));
    const within = (inner: readonly Pt[], outer: readonly Pt[]): boolean => {
      const free = inner.find((p) => !onRing(p, outer));
      return free !== undefined && inRing(free, outer);
    };
    const reference = (rings: readonly (readonly Pt[])[]) => {
      const kept = rings.filter((ring) => ring.length >= 3);
      const depth = kept.map((ring, i) => kept.filter((other, j) => j !== i && within(ring, other)).length);
      return kept.flatMap((outer, i) => depth[i] % 2 !== 0 ? [] : [{
        outer, holes: kept.filter((ring, j) => j !== i && depth[j] === depth[i] + 1 && within(ring, outer)),
      }]);
    };

    let seed = 0x2f6e2b1;
    const rnd = (n: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 4294967296) * n);
    };
    const scales = [1, 1, 1e-3, 1e-9, 1e6, 1e12, 1e160];
    let holes = 0, islands = 0, broken = 0;
    for (let round = 0; round < 6000; round++) {
      const scale = scales[rnd(scales.length)];
      const mixed = rnd(4) === 0;
      const shift = [0, 0, 1e5 + 0.1, 5e6][rnd(4)];
      const rings: Pt[][] = [];
      for (let i = 1 + rnd(7); i > 0; i--) {
        // Whole numbers from a small grid: shared corners and flush edges are frequent.
        const x = rnd(8), z = rnd(8), w = 1 + rnd(10), h = 1 + rnd(10);
        const corners: Array<[number, number]> = [
          [[x, z], [x + w, z], [x + w, z + h], [x, z + h]] as Array<[number, number]>,
          [[x, z], [x + w, z], [x, z + h]] as Array<[number, number]>,
          [[x, z], [x + w, z], [x + w, z + h], [x + w / 2, z + h / 3], [x, z + h]] as Array<[number, number]>,
          [[x, z], [x + w, z]] as Array<[number, number]>,
        ][rnd(16) === 0 ? 3 : rnd(3)];
        const own = mixed ? scales[rnd(scales.length)] : scale;
        const ring = corners.map(([px, pz]) => ({ x: (px + shift) * own, z: (pz - shift) * own }));
        if (rnd(2) === 0) ring.reverse();
        if (rnd(12) === 0) {
          const bad = [Number.NaN, Infinity, -Infinity][rnd(3)];
          const at = ring[rnd(ring.length)];
          if (rnd(2) === 0) at.x = bad; else at.z = bad;
          broken++;
        }
        rings.push(ring);
        if (rnd(10) === 0) rings.push(ring.map((p) => ({ ...p })));
      }
      const expected = reference(rings);
      assert.deepStrictEqual(groupRingsByNesting(rings), expected, `round ${round}: ${JSON.stringify(rings)}`);
      for (const group of expected) holes += group.holes.length;
      if (expected.length > 1 && expected.some((group) => group.holes.length > 0)) islands++;
    }
    assert.ok(holes > 1000 && islands > 500 && broken > 500, `${holes} holes, ${islands} mixed, ${broken} broken`);
  });

  it('does not mutate caller rings or point objects in place', () => {
    const ring = makeCurvedWallRing(32);
    const snapshot = ring.map((p) => ({ ...p }));
    const { points, triangles } = triangulateRings([ring]);
    assert.deepStrictEqual(ring, snapshot);
    assert.notStrictEqual(points, ring);
    assert.strictEqual(triangles.length, ring.length - 2);
  });
});
