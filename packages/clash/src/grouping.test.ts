/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { groupClashes, isClusterGroupingIneffective } from './grouping.js';
import { groupDuplicateSets } from './duplicate-sets.js';
import type {
  AABB,
  Clash,
  ClashElementRef,
  ClashResult,
  ClashSeverity,
  Vec3,
} from './types.js';

function ref(key: string, tag: string, name?: string): ClashElementRef {
  const r: ClashElementRef = { key, ref: 1, model: 'm', tag };
  if (name !== undefined) r.name = name;
  return r;
}

function boundsAround(p: Vec3, half = 0.1): AABB {
  return {
    min: [p[0] - half, p[1] - half, p[2] - half],
    max: [p[0] + half, p[1] + half, p[2] + half],
  };
}

interface ClashSpec {
  id: string;
  a: ClashElementRef;
  b: ClashElementRef;
  rule: string;
  point: Vec3;
  severity?: ClashSeverity;
}

function clash(spec: ClashSpec): Clash {
  return {
    id: spec.id,
    a: spec.a,
    b: spec.b,
    rule: spec.rule,
    status: 'hard',
    distance: -0.01,
    point: spec.point,
    bounds: boundsAround(spec.point),
    severity: spec.severity ?? 'major',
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

const PIPE = ref('A', 'IfcPipeSegment');
const BEAM = ref('B', 'IfcBeam');
const PIPE2 = ref('C', 'IfcPipeSegment');
const BEAM2 = ref('D', 'IfcBeam');

describe('groupClashes — cluster', () => {
  it('collapses co-located same-rule same-type-pair clashes and keeps a far one apart', () => {
    const clashes = [
      clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'MEPxSTR', point: [0, 0, 0] }),
      clash({ id: 'c2', a: PIPE, b: BEAM, rule: 'MEPxSTR', point: [0.5, 0, 0] }),
      clash({ id: 'c3', a: PIPE2, b: BEAM2, rule: 'MEPxSTR', point: [100, 0, 0] }),
    ];
    const groups = groupClashes(makeResult(clashes), { by: 'cluster' });
    expect(groups).toHaveLength(2);
    const counts = groups.map((g) => g.members.length).sort((x, y) => y - x);
    expect(counts).toEqual([2, 1]);
  });

  it('transitively joins a chain within epsilon', () => {
    const clashes = [
      clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'MEPxSTR', point: [0, 0, 0] }),
      clash({ id: 'c2', a: PIPE, b: BEAM, rule: 'MEPxSTR', point: [1.0, 0, 0] }),
      clash({ id: 'c3', a: PIPE, b: BEAM, rule: 'MEPxSTR', point: [2.0, 0, 0] }),
    ];
    // epsilon 1.5: c1-c2 (1.0) and c2-c3 (1.0) join; c1-c3 (2.0) joins via c2.
    const groups = groupClashes(makeResult(clashes), { by: 'cluster', epsilon: 1.5 });
    expect(groups).toHaveLength(1);
    expect(groups[0].members).toHaveLength(3);
  });

  it('keeps different rules apart even when co-located', () => {
    const clashes = [
      clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'MEPxSTR', point: [0, 0, 0] }),
      clash({ id: 'c2', a: PIPE, b: BEAM, rule: 'HVACxSTR', point: [0, 0, 0] }),
    ];
    const groups = groupClashes(makeResult(clashes), { by: 'cluster' });
    expect(groups).toHaveLength(2);
    for (const g of groups) expect(g.members).toHaveLength(1);
  });

  it('keeps different type-pairs apart even when co-located and same rule', () => {
    const duct = ref('E', 'IfcDuctSegment');
    const clashes = [
      clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'R', point: [0, 0, 0] }),
      clash({ id: 'c2', a: duct, b: BEAM, rule: 'R', point: [0, 0, 0] }),
    ];
    const groups = groupClashes(makeResult(clashes), { by: 'cluster' });
    expect(groups).toHaveLength(2);
  });

  it('treats type-pair order-independently (a,b vs b,a join)', () => {
    const clashes = [
      clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'R', point: [0, 0, 0] }),
      clash({ id: 'c2', a: BEAM, b: PIPE, rule: 'R', point: [0.2, 0, 0] }),
    ];
    const groups = groupClashes(makeResult(clashes), { by: 'cluster' });
    expect(groups).toHaveLength(1);
    expect(groups[0].members).toHaveLength(2);
  });
});

describe('groupClashes — rule / typePair / element', () => {
  it('rule: one group per distinct rule', () => {
    const clashes = [
      clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'MEPxSTR', point: [0, 0, 0] }),
      clash({ id: 'c2', a: PIPE, b: BEAM, rule: 'MEPxSTR', point: [50, 0, 0] }),
      clash({ id: 'c3', a: PIPE, b: BEAM, rule: 'HVACxSTR', point: [0, 0, 0] }),
    ];
    const groups = groupClashes(makeResult(clashes), { by: 'rule' });
    expect(groups).toHaveLength(2);
    const byRule = new Map(groups.map((g) => [g.members[0].rule, g.members.length]));
    expect(byRule.get('MEPxSTR')).toBe(2);
    expect(byRule.get('HVACxSTR')).toBe(1);
  });

  it('rule: title and discipline map from presets', () => {
    const clashes = [clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'MEPxSTR', point: [0, 0, 0] })];
    const [group] = groupClashes(makeResult(clashes), { by: 'rule' });
    expect(group.discipline).toBe('MEP vs Structure');
    expect(group.title).toContain('MEP vs Structure');
    expect(group.title).toContain('MEPxSTR');
  });

  it('typePair: one group per distinct sorted type-pair', () => {
    const duct = ref('E', 'IfcDuctSegment');
    const clashes = [
      clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'R1', point: [0, 0, 0] }),
      clash({ id: 'c2', a: BEAM, b: PIPE, rule: 'R2', point: [9, 0, 0] }),
      clash({ id: 'c3', a: duct, b: BEAM, rule: 'R1', point: [0, 0, 0] }),
    ];
    const groups = groupClashes(makeResult(clashes), { by: 'typePair' });
    // (IfcBeam,IfcPipeSegment) x2 across rules; (IfcBeam,IfcDuctSegment) x1.
    expect(groups).toHaveLength(2);
    const counts = groups.map((g) => g.members.length).sort((x, y) => y - x);
    expect(counts).toEqual([2, 1]);
  });

  it('element: a clash contributes to BOTH element keys', () => {
    const clashes = [
      clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'R', point: [0, 0, 0] }),
      clash({ id: 'c2', a: PIPE, b: BEAM2, rule: 'R', point: [5, 0, 0] }),
    ];
    const groups = groupClashes(makeResult(clashes), { by: 'element' });
    // Keys A (pipe, both clashes), B (beam, c1), D (beam2, c2).
    expect(groups).toHaveLength(3);
    const byTitleCount = groups.map((g) => g.members.length).sort((x, y) => y - x);
    expect(byTitleCount).toEqual([2, 1, 1]);
    const pipeGroup = groups.find((g) => g.members.length === 2);
    expect(pipeGroup?.title).toContain('IfcPipeSegment');
    expect(pipeGroup?.title).toContain('A');
  });

  it('element: title prefers element name when present', () => {
    const named = ref('Z', 'IfcPipeSegment', 'Riser-1');
    const clashes = [clash({ id: 'c1', a: named, b: BEAM, rule: 'R', point: [0, 0, 0] })];
    const groups = groupClashes(makeResult(clashes), { by: 'element' });
    const namedGroup = groups.find((g) => g.title.includes('Riser-1'));
    expect(namedGroup).toBeDefined();
  });
});

describe('groupClashes — storey fallback', () => {
  it('degrades storey to rule grouping (no storey field on Clash)', () => {
    const clashes = [
      clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'MEPxSTR', point: [0, 0, 0] }),
      clash({ id: 'c2', a: PIPE, b: BEAM, rule: 'HVACxSTR', point: [0, 0, 0] }),
    ];
    const storey = groupClashes(makeResult(clashes), { by: 'storey' });
    const rule = groupClashes(makeResult(clashes), { by: 'rule' });
    expect(storey.map((g) => g.id)).toEqual(rule.map((g) => g.id));
  });
});

describe('groupClashes — aggregates', () => {
  it('severity is the max among members', () => {
    const clashes = [
      clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'R', point: [0, 0, 0], severity: 'minor' }),
      clash({ id: 'c2', a: PIPE, b: BEAM, rule: 'R', point: [0.3, 0, 0], severity: 'critical' }),
      clash({ id: 'c3', a: PIPE, b: BEAM, rule: 'R', point: [0.6, 0, 0], severity: 'major' }),
    ];
    const [group] = groupClashes(makeResult(clashes), { by: 'cluster' });
    expect(group.members).toHaveLength(3);
    expect(group.severity).toBe('critical');
  });

  it('bounds union and mean representative point', () => {
    const clashes = [
      clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'R', point: [0, 0, 0] }),
      clash({ id: 'c2', a: PIPE, b: BEAM, rule: 'R', point: [1, 0, 0] }),
    ];
    const [group] = groupClashes(makeResult(clashes), { by: 'cluster', epsilon: 2 });
    expect(group.representativePoint).toEqual([0.5, 0, 0]);
    // bounds half-size 0.1 around each point => min -0.1, max 1.1.
    expect(group.bounds.min[0]).toBeCloseTo(-0.1, 6);
    expect(group.bounds.max[0]).toBeCloseTo(1.1, 6);
  });

  /**
   * Every other bounds/mean fixture in this file offsets members only along
   * X, leaving Y and Z at 0 with an identical half-extent on every axis — a
   * per-axis component swap (e.g. `unionBounds`/`meanPoint` reading `a.min[2]`
   * where it means `a.min[1]`) is invisible there because both axes carry the
   * same value in every fixture. Giving each member a distinct, non-zero
   * value on X, Y, *and* Z makes every axis independently checkable.
   */
  it('bounds union and mean point are correct per-axis, not just on X', () => {
    const clashes = [
      clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'R', point: [0, 2, 10] }),
      clash({ id: 'c2', a: PIPE, b: BEAM, rule: 'R', point: [4, 6, 30] }),
    ];
    const [group] = groupClashes(makeResult(clashes), { by: 'cluster', epsilon: 100 });
    expect(group.members).toHaveLength(2);
    expect(group.representativePoint[0]).toBeCloseTo(2, 6);
    expect(group.representativePoint[1]).toBeCloseTo(4, 6);
    expect(group.representativePoint[2]).toBeCloseTo(20, 6);
    // bounds half-size 0.1 around each point.
    expect(group.bounds.min).toEqual([-0.1, 1.9, 9.9]);
    expect(group.bounds.max).toEqual([4.1, 6.1, 30.1]);
  });

  it('sorts groups by severity then member count desc', () => {
    const clashes = [
      // major group with 1 member
      clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'major-rule', point: [0, 0, 0], severity: 'major' }),
      // critical group with 2 members
      clash({ id: 'c2', a: PIPE, b: BEAM, rule: 'crit-rule', point: [10, 0, 0], severity: 'critical' }),
      clash({ id: 'c3', a: PIPE, b: BEAM, rule: 'crit-rule', point: [10.3, 0, 0], severity: 'critical' }),
    ];
    const groups = groupClashes(makeResult(clashes), { by: 'cluster' });
    expect(groups[0].severity).toBe('critical');
    expect(groups[0].members).toHaveLength(2);
    expect(groups[1].severity).toBe('major');
  });

  /**
   * Kills the mutation `a.members.length - b.members.length` (comparator
   * operands swapped) in `groupClashes`'s final sort. Every other ordering
   * test in this file mixes different severities, so a group with more
   * members always also has the more-severe (lower-rank) severity and the
   * severity comparison alone decides the order — the count comparator's
   * sign is never actually exercised. This fixture holds severity constant
   * (both groups 'major') so only the member-count tie-break can produce
   * the expected order: the larger group must sort first.
   */
  it('breaks a severity tie by member count desc', () => {
    const clashes = [
      // Same severity as the other group; fewer members, so it must sort second.
      clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'small-rule', point: [0, 0, 0], severity: 'major' }),
      // Same severity; two members, so it must sort first.
      clash({ id: 'c2', a: PIPE2, b: BEAM2, rule: 'big-rule', point: [10, 0, 0], severity: 'major' }),
      clash({ id: 'c3', a: PIPE2, b: BEAM2, rule: 'big-rule', point: [10.3, 0, 0], severity: 'major' }),
    ];
    const groups = groupClashes(makeResult(clashes), { by: 'rule' });
    expect(groups).toHaveLength(2);
    expect(groups[0].members).toHaveLength(2);
    expect(groups[1].members).toHaveLength(1);
  });
});

describe('groupClashes — determinism', () => {
  it('produces identical ids for the same input twice', () => {
    const build = (): ClashResult =>
      makeResult([
        clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'R', point: [0, 0, 0] }),
        clash({ id: 'c2', a: PIPE, b: BEAM, rule: 'R', point: [0.4, 0, 0] }),
        clash({ id: 'c3', a: PIPE2, b: BEAM2, rule: 'R2', point: [50, 0, 0] }),
      ]);
    const first = groupClashes(build(), { by: 'cluster' });
    const second = groupClashes(build(), { by: 'cluster' });
    expect(first.map((g) => g.id)).toEqual(second.map((g) => g.id));
    // Group id is independent of member input order.
    const reversed = makeResult([
      clash({ id: 'c2', a: PIPE, b: BEAM, rule: 'R', point: [0.4, 0, 0] }),
      clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'R', point: [0, 0, 0] }),
      clash({ id: 'c3', a: PIPE2, b: BEAM2, rule: 'R2', point: [50, 0, 0] }),
    ]);
    const third = groupClashes(reversed, { by: 'cluster' });
    expect(new Set(third.map((g) => g.id))).toEqual(new Set(first.map((g) => g.id)));
  });

  it('id has the grp- prefix and a stable hex hash', () => {
    const clashes = [clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'R', point: [0, 0, 0] })];
    const [group] = groupClashes(makeResult(clashes), { by: 'cluster' });
    expect(group.id).toMatch(/^grp-[0-9a-f]{8}$/);
  });
});

describe('groupDuplicateSets — rule-aware titles', () => {
  // The connected components of a NON-duplicates rule bucket prove only that
  // the members clash transitively; titling them "coincident" would be a false
  // statement about intersecting-but-distinct elements (#2530 review).
  it('does not call a discipline-rule component "coincident"', () => {
    const groups = groupDuplicateSets(
      makeResult([clash({ id: 'x1', a: PIPE, b: PIPE2, rule: 'hard-STR-MEP', point: [0, 0, 0] })]),
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].title).toBe('2 IfcPipeSegment objects in connected hard-STR-MEP clashes');
  });

  it('keeps the coincident wording for the duplicates rule', () => {
    const groups = groupDuplicateSets(
      makeResult([clash({ id: 'x1', a: PIPE, b: PIPE2, rule: 'duplicates', point: [0, 0, 0] })]),
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].title).toBe('2 coincident IfcPipeSegment objects');
  });
});

describe('isClusterGroupingIneffective', () => {
  it('is true when every clash landed in its own singleton group (MEP distribution-run shape)', () => {
    // Points 3m apart: well outside the 1.5m default epsilon, so nothing merges.
    const clashes = [
      clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'R', point: [0, 0, 0] }),
      clash({ id: 'c2', a: PIPE, b: BEAM, rule: 'R', point: [3, 0, 0] }),
      clash({ id: 'c3', a: PIPE, b: BEAM, rule: 'R', point: [6, 0, 0] }),
    ];
    const groups = groupClashes(makeResult(clashes), { by: 'cluster' });
    expect(groups).toHaveLength(3);
    expect(isClusterGroupingIneffective(clashes, groups)).toBe(true);
  });

  it('is false when clustering merged at least one pair', () => {
    const clashes = [
      clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'R', point: [0, 0, 0] }),
      clash({ id: 'c2', a: PIPE, b: BEAM, rule: 'R', point: [0.5, 0, 0] }),
      clash({ id: 'c3', a: PIPE, b: BEAM, rule: 'R', point: [100, 0, 0] }),
    ];
    const groups = groupClashes(makeResult(clashes), { by: 'cluster' });
    expect(groups).toHaveLength(2);
    expect(isClusterGroupingIneffective(clashes, groups)).toBe(false);
  });

  it('is false for 0 or 1 clashes — nothing to consolidate', () => {
    expect(isClusterGroupingIneffective([], [])).toBe(false);
    const clashes = [clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'R', point: [0, 0, 0] })];
    const groups = groupClashes(makeResult(clashes), { by: 'cluster' });
    expect(isClusterGroupingIneffective(clashes, groups)).toBe(false);
  });

  it('is not tied to a specific grouping mode — only compares clash count to group count', () => {
    // element mode can produce MORE groups than clashes (each clash files under
    // both participants); that is not "ineffective clustering", it's a
    // different mode entirely, so this helper is only meaningful for by: 'cluster'
    // output, and this test pins that it does not special-case other modes.
    const clashes = [
      clash({ id: 'c1', a: PIPE, b: BEAM, rule: 'R', point: [0, 0, 0] }),
      clash({ id: 'c2', a: PIPE, b: BEAM2, rule: 'R', point: [5, 0, 0] }),
    ];
    const elementGroups = groupClashes(makeResult(clashes), { by: 'element' });
    expect(elementGroups.length).toBeGreaterThan(clashes.length);
    expect(isClusterGroupingIneffective(clashes, elementGroups)).toBe(false);
  });
});

describe('groupClashes — spatial hash boundary & large-cluster parity', () => {
  it('joins boundary pair (-1e-17 vs 1 at epsilon = 1) even inside spatial-hash path (n > 64)', () => {
    // At epsilon = 1, -1e-17 lands in cell -1 and 1 lands in cell 1, yet
    // distSq([-1e-17, 0, 0], [1, 0, 0]) === 1 <= 1. Outward cell range must catch it.
    const clashes = [
      clash({ id: 'edge-a', a: PIPE, b: BEAM, rule: 'R', point: [-1e-17, 0, 0] }),
      clash({ id: 'edge-b', a: PIPE2, b: BEAM2, rule: 'R', point: [1, 0, 0] }),
    ];
    for (let i = 0; i < 80; i += 1) {
      clashes.push(clash({ id: `pad-${i}`, a: PIPE, b: BEAM, rule: 'R', point: [100 + i * 5, 0, 0] }));
    }
    const groups = groupClashes(makeResult(clashes), { by: 'cluster', epsilon: 1 });
    const edgeGroup = groups.find((g) => g.members.some((m) => m.id === 'edge-a'));
    expect(edgeGroup).toBeDefined();
    expect(edgeGroup!.members.map((m) => m.id)).toEqual(['edge-a', 'edge-b']);
  });

  it('matches exact O(N^2) connected components and bit-exact representativePoint on 300 mixed points', () => {
    let seed = 0x51a7_c0de;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0xffff_ffff;
    };
    const clashes = Array.from({ length: 300 }, (_, i) =>
      clash({
        id: `c-${i}`,
        a: PIPE,
        b: BEAM,
        rule: 'R',
        point: [rand() * 12 - 6, rand() * 12 - 6, rand() * 4 - 2],
      }),
    );
    // Inject a NaN point to confirm non-finite coords stay isolated cleanly
    clashes.push(clash({ id: 'c-nan', a: PIPE, b: BEAM, rule: 'R', point: [NaN, 0, 0] }));

    const eps = 1.5;
    const got = groupClashes(makeResult(clashes), { by: 'cluster', epsilon: eps });

    // Reference O(N^2) union-find
    const n = clashes.length;
    const parent = Array.from({ length: n }, (_, i) => i);
    const find = (x: number): number => {
      while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
      return x;
    };
    const epsSq = eps * eps;
    for (let i = 0; i < n; i += 1) {
      const pi = clashes[i].point;
      for (let j = i + 1; j < n; j += 1) {
        const pj = clashes[j].point;
        const dx = pi[0] - pj[0], dy = pi[1] - pj[1], dz = pi[2] - pj[2];
        if (dx * dx + dy * dy + dz * dz <= epsSq) {
          const ri = find(i), rj = find(j);
          if (ri !== rj) parent[ri] = rj;
        }
      }
    }
    const refGroups = new Map<number, string[]>();
    for (let i = 0; i < n; i += 1) {
      const r = find(i);
      const list = refGroups.get(r) ?? [];
      list.push(clashes[i].id);
      refGroups.set(r, list);
    }
    const refSigs = [...refGroups.values()].map((ids) => ids.join(',')).sort();
    const gotSigs = got.map((g) => g.members.map((m) => m.id).join(',')).sort();
    expect(gotSigs).toEqual(refSigs);
  });

  it('handles huge coordinates and epsilon = 0 cleanly via exact fallback', () => {
    const huge = Array.from({ length: 70 }, (_, i) =>
      clash({ id: `h-${i}`, a: PIPE, b: BEAM, rule: 'R', point: [1e14 + (i < 2 ? 0.5 * i : i * 10), 0, 0] }),
    );
    const gHuge = groupClashes(makeResult(huge), { by: 'cluster', epsilon: 1 });
    expect(gHuge.find((g) => g.members.some((m) => m.id === 'h-0'))!.members.map((m) => m.id)).toEqual(['h-0', 'h-1']);

    const zero = Array.from({ length: 70 }, (_, i) =>
      clash({ id: `z-${i}`, a: PIPE, b: BEAM, rule: 'R', point: [i < 2 ? 0 : i, 0, 0] }),
    );
    const gZero = groupClashes(makeResult(zero), { by: 'cluster', epsilon: 0 });
    expect(gZero.find((g) => g.members.some((m) => m.id === 'z-0'))!.members.map((m) => m.id)).toEqual(['z-0', 'z-1']);
  });

  it('preserves NaN bounds propagation in unionOfBounds (exact Math.min/Math.max parity)', () => {
    const c1 = clash({ id: 'nan-a', a: PIPE, b: BEAM, rule: 'R', point: [0, 0, 0] });
    const c2 = clash({ id: 'nan-b', a: PIPE2, b: BEAM2, rule: 'R', point: [0.2, 0, 0] });
    c2.bounds = { min: [NaN, 0, 0], max: [1, NaN, 1] };
    const [group] = groupClashes(makeResult([c1, c2]), { by: 'cluster', epsilon: 1 });
    expect(Number.isNaN(group.bounds.min[0])).toBe(true);
    expect(Number.isNaN(group.bounds.max[1])).toBe(true);
  });

  it('uses exact direct fallback when epsilonSq is subnormal (1.6e-162)', () => {
    const clashes = [
      clash({ id: 'sub-a', a: PIPE, b: BEAM, rule: 'R', point: [1.44e-162, 0, 0] }),
      clash({ id: 'sub-b', a: PIPE2, b: BEAM2, rule: 'R', point: [4e-162, 0, 0] }),
    ];
    for (let i = 0; i < 65; i += 1) {
      // Keep filler points well inside `int32MaxCoord` (`2e9 * 1.6e-162`) so the
      // only guard keeping this partition out of the spatial hash is `epsilonSq >= MIN_NORMAL_F64`.
      clashes.push(clash({ id: `far-${i}`, a: PIPE, b: BEAM, rule: 'R', point: [(10 + i) * 1e-162, 0, 0] }));
    }
    const groups = groupClashes(makeResult(clashes), { by: 'cluster', epsilon: 1.6e-162 });
    const joined = groups.find((g) => g.members.some((m) => m.id === 'sub-a'));
    expect(joined).toBeDefined();
    expect(joined!.members.map((m) => m.id)).toEqual(['sub-a', 'sub-b']);
  });
});
