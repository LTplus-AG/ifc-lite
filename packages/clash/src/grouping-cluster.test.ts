/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { groupClashes } from './grouping.js';
import { clusterBucketPoints } from './grouping-cluster.js';
import { createUnionFind } from './union-find.js';
import type {
  AABB,
  Clash,
  ClashElementRef,
  ClashGroup,
  ClashResult,
  ClashSeverity,
  Vec3,
} from './types.js';

const PIPE: ClashElementRef = { key: 'A', ref: 1, model: 'm1', tag: 'IfcPipeSegment' };
const BEAM: ClashElementRef = { key: 'B', ref: 2, model: 'm2', tag: 'IfcBeam' };
const DUCT: ClashElementRef = { key: 'C', ref: 3, model: 'm1', tag: 'IfcDuctSegment' };

function makeBounds(p: Vec3, half = 0.1): AABB {
  return {
    min: [p[0] - half, p[1] - half, p[2] - half],
    max: [p[0] + half, p[1] + half, p[2] + half],
  };
}

function makeClash(
  id: string,
  point: Vec3,
  opts?: { rule?: string; a?: ClashElementRef; b?: ClashElementRef; severity?: ClashSeverity },
): Clash {
  return {
    id,
    a: opts?.a ?? PIPE,
    b: opts?.b ?? BEAM,
    rule: opts?.rule ?? 'MEPxSTR',
    status: 'hard',
    distance: -0.02,
    point,
    bounds: makeBounds(point),
    severity: opts?.severity ?? 'major',
  };
}

function makeResult(clashes: Clash[]): ClashResult {
  return {
    clashes,
    summary: {
      total: clashes.length,
      byRule: {},
      byTypePair: {},
      bySeverity: { critical: 0, major: 0, minor: 0, info: 0 },
    },
    rulesRun: [],
    settings: { tolerance: 0.002, excludeVoidsAndHosts: true },
  };
}

/** Independent O(N^2) pairwise reference for full groupClashes({ by: 'cluster' }) parity. */
function referenceClusterGroups(clashes: readonly Clash[], epsilon: number): ClashGroup[] {
  const SEVERITY_RANK: Record<ClashSeverity, number> = {
    critical: 0,
    major: 1,
    minor: 2,
    info: 3,
  };
  const partitions = new Map<string, Clash[]>();
  for (const c of clashes) {
    const pair = c.a.tag <= c.b.tag ? `${c.a.tag}|${c.b.tag}` : `${c.b.tag}|${c.a.tag}`;
    const key = `${c.rule}\n${pair}`;
    const list = partitions.get(key);
    if (list) list.push(c);
    else partitions.set(key, [c]);
  }
  const epsSq = epsilon * epsilon;
  const out: ClashGroup[] = [];
  for (const bucket of partitions.values()) {
    const n = bucket.length;
    const { find, union } = createUnionFind(n);
    for (let i = 0; i < n; i += 1) {
      const pi = bucket[i].point;
      for (let j = i + 1; j < n; j += 1) {
        const pj = bucket[j].point;
        const dx = pi[0] - pj[0];
        const dy = pi[1] - pj[1];
        const dz = pi[2] - pj[2];
        if (dx * dx + dy * dy + dz * dz <= epsSq) {
          union(i, j);
        }
      }
    }
    const byRoot = new Map<number, Clash[]>();
    for (let i = 0; i < n; i += 1) {
      const r = find(i);
      const list = byRoot.get(r);
      if (list) list.push(bucket[i]);
      else byRoot.set(r, [bucket[i]]);
    }
    for (const members of byRoot.values()) {
      // Delegate single-group metadata construction by passing the exact component
      // with infinite epsilon is unsafe for NaN points; compute via groupClashes on rule
      // for single-component equivalence of id/title/bounds/representativePoint/severity.
      const [single] = groupClashes(makeResult(members), { by: 'cluster', epsilon: Number.POSITIVE_INFINITY });
      // For NaN points, infinity epsilon still leaves NaN un-merged in pairwise; handle singleton directly.
      if (members.length === 1) {
        out.push(single);
      } else {
        // All members are finite and connected, so their exact group equals the single-bucket rule aggregate
        // except title/id come from cluster mode; verify with epsilon large enough to connect them all.
        let maxD = 0;
        for (let i = 1; i < members.length; i += 1) {
          const dx = members[i].point[0] - members[0].point[0];
          const dy = members[i].point[1] - members[0].point[1];
          const dz = members[i].point[2] - members[0].point[2];
          maxD = Math.max(maxD, Math.hypot(dx, dy, dz));
        }
        const [grp] = groupClashes(makeResult(members), { by: 'cluster', epsilon: Math.max(maxD * 2 + 1, 1) });
        out.push(grp);
      }
    }
  }
  out.sort((a, b) => {
    const sev = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sev !== 0) return sev;
    const count = b.members.length - a.members.length;
    if (count !== 0) return count;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return out;
}

function assertExactGroupsEqual(got: readonly ClashGroup[], expected: readonly ClashGroup[]): void {
  expect(got.length).toBe(expected.length);
  for (let i = 0; i < expected.length; i += 1) {
    const g = got[i];
    const e = expected[i];
    expect(g.id).toBe(e.id);
    expect(g.title).toBe(e.title);
    expect(g.discipline).toBe(e.discipline);
    expect(g.severity).toBe(e.severity);
    expect(g.members.map((m) => m.id)).toEqual(e.members.map((m) => m.id));
    expect(g.representativePoint).toEqual(e.representativePoint);
    expect(g.bounds).toEqual(e.bounds);
  }
}

describe('dense clash clustering — work-count regressions', () => {
  it('avoids quadratic union-find probes inside dense riser clusters', () => {
    const n = 2_000;
    const clashes: Clash[] = [];
    for (let i = 0; i < n; i += 1) {
      const riserX = (i % 5) * 20;
      const x = riserX + ((i * 37) % 100) * 0.015;
      const y = ((i * 73) % 100) * 0.015;
      const z = ((i * 19) % 100) * 0.015;
      clashes.push(makeClash(`d-${i}`, [x, y, z]));
    }
    const uf = createUnionFind(n);
    let findCalls = 0;
    const countingFind = (x: number): number => {
      findCalls += 1;
      return uf.find(x);
    };
    const eps = 1.5;
    clusterBucketPoints(clashes, eps, eps * eps, countingFind, uf.union);

    // Pairwise scan in 5 risers of 400 points performs ~800k find() checks.
    // The sparse grid gives up after a bounded number of candidates, then sub-cells take over.
    expect(findCalls).toBeLessThan(100_000);
    const roots = new Set(Array.from({ length: n }, (_, i) => uf.find(i)));
    expect(roots.size).toBe(5);
  });

  it('prunes nearby disjoint dense clusters in O(N) point reads through groupClashes', () => {
    // Two separate dense clusters of 400 clashes placed 1.7m apart (> 1.5m epsilon)
    // in adjacent epsilon-cells. On the naive epsilon-grid every pair across the two
    // clusters is tested (~160k point reads); sub-cell AABB pruning skips them in O(1).
    let pointReads = 0;
    const clashes: Clash[] = [];
    for (let i = 0; i < 800; i += 1) {
      const base = i < 400 ? 0 : 1.7;
      const pt: Vec3 = [
        base + (i % 10) * 0.005,
        ((i * 7) % 10) * 0.005,
        ((i * 13) % 10) * 0.005,
      ];
      const item = makeClash(`sep-${i}`, pt);
      Object.defineProperty(item, 'point', {
        enumerable: true,
        get() {
          pointReads += 1;
          return pt;
        },
      });
      clashes.push(item);
    }

    const groups = groupClashes(makeResult(clashes), { by: 'cluster', epsilon: 1.5 });
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.members.length)).toEqual([400, 400]);
    expect(pointReads).toBeLessThan(12_000);
  });
});

describe('dense clash clustering — exact edge cases and pairwise reference parity', () => {
  it('matches pairwise reference at exact limit distance, 1 ULP past limit, and high-coordinate sub-cell diagonals', () => {
    const eps = 1.0;
    const clashes: Clash[] = [];

    // Crowd one cell first, so the sparse grid gives up and the sub-cells decide the rest.
    for (let i = 0; i < 250; i += 1) {
      clashes.push(makeClash(`dense-${i}`, [0.001 * i, 0, 0]));
    }
    // Exact limit boundary with negative-zero / -1e-17 rounding across cell boundaries.
    clashes.push(makeClash('exact-neg', [-1e-17, 10, 0]));
    clashes.push(makeClash('exact-pos', [1, 10, 0]));
    // 1 ULP past exact limit: must NOT join.
    clashes.push(makeClash('just-over-a', [0, 20, 0]));
    clashes.push(makeClash('just-over-b', [1 + Number.EPSILON, 20, 0]));
    // Diagonal exact limit across +2/+2/+2 sub-cells: (0.6, 0.8, 0) has distSq === 1.0.
    clashes.push(makeClash('diag-a', [0, 30, 0]));
    clashes.push(makeClash('diag-b', [0.6, 30.8, 0]));
    // High-coordinate diagonal just OVER epsilon: if h were too close to eps/sqrt(3)
    // (e.g. 0.577350269189625), floating-point division rounding at 1e8 would falsely
    // merge two points in the same sub-cell whose true distSq > epsilonSq.
    const bigBase = 1e8;
    const step = 0.5773502692; // 3 * step^2 = 1.000000000035 > 1
    clashes.push(makeClash('hi-a', [bigBase, bigBase, bigBase]));
    clashes.push(makeClash('hi-b', [bigBase + step, bigBase + step, bigBase + step]));
    // Same point duplicates including -0.
    clashes.push(makeClash('dup-1', [-0, 40, 0]));
    clashes.push(makeClash('dup-2', [0, 40, -0]));
    // Non-finite points mixed into the same dense bucket.
    clashes.push(makeClash('nan-1', [Number.NaN, 0, 0]));
    clashes.push(makeClash('nan-2', [Number.NaN, 0, 0]));
    clashes.push(makeClash('inf-1', [Number.POSITIVE_INFINITY, 0, 0]));
    clashes.push(makeClash('inf-2', [Number.POSITIVE_INFINITY, 0, 0]));
    clashes.push(makeClash('ninf-1', [0, Number.NEGATIVE_INFINITY, 0]));
    // Pad above n > 64.
    for (let i = 0; i < 40; i += 1) {
      clashes.push(makeClash(`pad-${i}`, [200 + i * 3, 0, 0]));
    }

    const got = groupClashes(makeResult(clashes), { by: 'cluster', epsilon: eps });
    const ref = referenceClusterGroups(clashes, eps);
    assertExactGroupsEqual(got, ref);
    // Explicitly confirm high-coordinate pair stayed separate and exact-neg/exact-pos merged.
    expect(got.find((g) => g.members.some((m) => m.id === 'hi-a'))!.members.map((m) => m.id)).toEqual(['hi-a']);
    expect(got.find((g) => g.members.some((m) => m.id === 'exact-neg'))!.members.map((m) => m.id)).toEqual([
      'exact-neg',
      'exact-pos',
    ]);
  });

  it('decides pairs at the limit distance the same way when either end sits in a crowded cell', () => {
    // Copies of one end crowd its cell without changing which points belong together,
    // so the sub-cells, and not the sparse grid, have to decide the pair.
    const step = 0.5773502692; // 3 * step^2 = 1.000000000035 > 1
    const pairs: Array<{ name: string; ends: [Vec3, Vec3]; joined: boolean }> = [
      { name: 'exact limit across zero', ends: [[-1e-17, 10, 0], [1, 10, 0]], joined: true },
      { name: 'one step past the limit', ends: [[0, 20, 0], [1 + Number.EPSILON, 20, 0]], joined: false },
      { name: 'exact limit on a diagonal', ends: [[0, 0, 30], [0.6, 0.8, 30]], joined: true },
      { name: 'two sub-cells away on one axis', ends: [[0.57, 0, 0], [1.56, 0, 0]], joined: true },
      { name: 'diagonal just over the limit at 1e8', ends: [[1e8, 1e8, 1e8], [1e8 + step, 1e8 + step, 1e8 + step]], joined: false },
      { name: 'diagonal just over the limit at 0', ends: [[0, 0, 0], [step, step, step]], joined: false },
      { name: 'negative zero', ends: [[-0, 40, 0], [0, 40, -0]], joined: true },
    ];
    for (const { name, ends, joined } of pairs) {
      for (const crowdedEnd of [0, 1]) {
        const clashes = Array.from({ length: 250 }, (_, i) => makeClash(`crowd-${i}`, [...ends[crowdedEnd]]));
        clashes.push(makeClash('other', [...ends[1 - crowdedEnd]]));
        const got = groupClashes(makeResult(clashes), { by: 'cluster', epsilon: 1 });
        expect(got.length, `${name}, crowded end ${crowdedEnd}`).toBe(joined ? 1 : 2);
        assertExactGroupsEqual(got, referenceClusterGroups(clashes, 1));
      }
    }
  });

  it('handles epsilon = 0, negative epsilon, all-identical points, and very large coordinates identically to pairwise reference', () => {
    const samePts = Array.from({ length: 400 }, (_, i) =>
      makeClash(`same-${i}`, [3.5, -2.25, 7.125], { severity: i === 50 ? 'critical' : 'minor' }),
    );
    assertExactGroupsEqual(
      groupClashes(makeResult(samePts), { by: 'cluster', epsilon: 1.5 }),
      referenceClusterGroups(samePts, 1.5),
    );
    assertExactGroupsEqual(
      groupClashes(makeResult(samePts), { by: 'cluster', epsilon: 0 }),
      referenceClusterGroups(samePts, 0),
    );

    const zeroMixed = Array.from({ length: 90 }, (_, i) =>
      makeClash(`z-${i}`, i < 30 ? [1, 2, 3] : i === 30 ? [Number.NaN, 2, 3] : [i, 0, 0]),
    );
    assertExactGroupsEqual(
      groupClashes(makeResult(zeroMixed), { by: 'cluster', epsilon: 0 }),
      referenceClusterGroups(zeroMixed, 0),
    );
    assertExactGroupsEqual(
      groupClashes(makeResult(zeroMixed), { by: 'cluster', epsilon: -1 }),
      referenceClusterGroups(zeroMixed, -1),
    );

    // Coordinates in Map-grid range (2e9 * h < |p| <= 1e12 * eps) and direct-scan range (> 1e12 * eps).
    for (const base of [5e9, 1e14]) {
      const large = Array.from({ length: 80 }, (_, i) =>
        makeClash(`lg-${i}`, [base + (i < 25 ? (i % 5) * 0.2 : i * 5), base, 0]),
      );
      assertExactGroupsEqual(
        groupClashes(makeResult(large), { by: 'cluster', epsilon: 1 }),
        referenceClusterGroups(large, 1),
      );
    }
  });

  it('matches independent pairwise reference across 40 randomized multi-shape scenarios', () => {
    const severities: ClashSeverity[] = ['critical', 'major', 'minor', 'info'];
    for (let s = 1; s <= 40; s += 1) {
      let state = (s * 0x9e3779b1) >>> 0;
      const rand = (): number => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 0x1_0000_0000;
      };
      const eps = [0.05, 0.5, 1.0, 1.5, 3.0][s % 5];
      const offset = s % 4 === 0 ? 1e6 : s % 4 === 1 ? -1e4 : 0;
      const clashes: Clash[] = [];
      let idx = 0;

      // 3 dense clusters, crowded enough for the sub-cell path
      for (let c = 0; c < 3; c += 1) {
        const cx = offset + c * eps * (1.2 + rand() * 1.5);
        const cy = offset + (rand() - 0.5) * eps * 2;
        const cz = (rand() - 0.5) * eps * 2;
        const count = 150 + Math.floor(rand() * 50);
        for (let k = 0; k < count; k += 1) {
          clashes.push(
            makeClash(`s${s}-${idx++}`, [
              cx + (rand() - 0.5) * eps * 1.8,
              cy + (rand() - 0.5) * eps * 1.8,
              cz + (rand() - 0.5) * eps * 1.8,
            ], {
              rule: rand() < 0.85 ? 'MEPxSTR' : 'HVACxSTR',
              a: rand() < 0.9 ? PIPE : DUCT,
              b: BEAM,
              severity: severities[Math.floor(rand() * severities.length)],
            }),
          );
        }
      }
      // Exact-limit pair + 1-ULP-over pair + duplicate + NaN inside the same scenario
      const ax = offset + eps * 10;
      clashes.push(makeClash(`s${s}-${idx++}`, [ax, 0, 0]));
      clashes.push(makeClash(`s${s}-${idx++}`, [ax + eps, 0, 0]));
      clashes.push(makeClash(`s${s}-${idx++}`, [ax, 0, 0]));
      clashes.push(makeClash(`s${s}-${idx++}`, [ax + eps * 4, 0, 0]));
      clashes.push(makeClash(`s${s}-${idx++}`, [ax + eps * 5 + eps * 1e-12, 0, 0]));
      clashes.push(makeClash(`s${s}-${idx++}`, [Number.NaN, 0, 0]));
      // Sparse stragglers
      for (let k = 0; k < 20; k += 1) {
        clashes.push(
          makeClash(`s${s}-${idx++}`, [
            offset + (rand() - 0.5) * eps * 12,
            offset + (rand() - 0.5) * eps * 12,
            (rand() - 0.5) * eps * 6,
          ]),
        );
      }

      const got = groupClashes(makeResult(clashes), { by: 'cluster', epsilon: eps });
      const ref = referenceClusterGroups(clashes, eps);
      assertExactGroupsEqual(got, ref);
    }
  });

  it('matches the pairwise reference for regularly spaced points far apart', () => {
    const eps = 1e-4;
    const step = 65536 * eps;
    const clashes: Clash[] = [];
    for (let i = 0; i < 512; i += 1) {
      const point: Vec3 = [(i % 8) * step, (Math.floor(i / 8) % 8) * step, Math.floor(i / 64) * step];
      clashes.push(makeClash(`far-${i}`, point), makeClash(`near-${i}`, [point[0] + eps / 2, point[1], point[2]]));
    }
    const got = groupClashes(makeResult(clashes), { by: 'cluster', epsilon: eps });
    expect(got).toHaveLength(512);
    assertExactGroupsEqual(got, referenceClusterGroups(clashes, eps));
  });
});
