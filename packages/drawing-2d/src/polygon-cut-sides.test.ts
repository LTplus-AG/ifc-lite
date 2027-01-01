/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** When the cut lines of a part agree on which side of them it is (#16118). */

import { describe, it, expect } from 'vitest';
import { looseArea, type SidedCutSegment } from './polygon-cut-sides.js';

type XY = [number, number];

const TOLERANCE = 1e-4;

/** A line with the part on its left. Every second one is stored the other way round, as the cutter does. */
const line = ([x0, y0]: XY, [x1, y1]: XY, i = 0): SidedCutSegment => {
  const a = { x: x0, y: y0 }, b = { x: x1, y: y1 }, reversed = i % 2 === 1;
  const [p, q] = reversed ? [b, a] : [a, b];
  return { p0: { ...p, z: 0 }, p1: { ...q, z: 0 }, p0_2d: p, p1_2d: q, entityId: 7, ifcType: 'IfcWall', modelIndex: 0, reversed };
};
/** A closed body with its corners counter-clockwise. */
const body = (x0: number, x1: number, y0: number, y1: number): SidedCutSegment[] =>
  ([[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as XY[]).map((p, i, all) => line(p, all[(i + 1) % 4], i));
/** The same with its faces turned round: a hole, or a mirrored body. */
const turned = (...at: [number, number, number, number]): SidedCutSegment[] => body(...at).map((s) => ({ ...s, reversed: !s.reversed }));

const agree = (segments: SidedCutSegment[], most = 100_000): boolean => looseArea(segments, TOLERANCE, { left: most }) !== null;

describe('looseArea', () => {
  it.each<[string, SidedCutSegment[]]>([
    ['one body', body(0, 1, 0, 1)],
    ['one mirrored as a whole', turned(0, 1, 0, 1)],
    ['two apart', [...body(0, 1, 0, 1), ...body(2, 3, 0, 1)]],
    ['a hole, and a body in the hole', [...body(0, 9, 0, 9), ...turned(1, 8, 1, 8), ...body(2, 3, 2, 3)]],
    ['two touching at a corner', [...body(0, 1, 0, 1), ...body(1, 2, 1, 2)]],
    ['two sharing a side', [...body(0, 1, 0, 1), ...body(1, 2, 0, 1)]],
    ['two lying over each other', [...body(0, 2, 0, 2), ...body(1, 3, 1, 3)]],
    ['corners that rounding sets 0.05 mm apart', [line([0, 0], [1, 0]), line([1.00005, 0], [1, 1]), line([1, 1], [0, 0])]],
    ['lines shorter than the tolerance', [line([0, 0], [1, 0]), line([1, 0], [1, 9e-5]), line([1, 9e-5], [1, 1]), line([1, 1], [0, 0])]],
  ])('%s: yes', (_, segments) => {
    expect(agree(segments)).toBe(true);
    const far = (p: { x: number; y: number }) => ({ x: p.x + 2_600_000, y: p.y + 1_200_000 });
    expect(agree(segments.map((s) => ({ ...s, p0_2d: far(s.p0_2d), p1_2d: far(s.p1_2d) })))).toBe(true);
  });

  it.each<[string, SidedCutSegment[]]>([
    ['a line turned round', body(0, 1, 0, 1).map((s, i) => (i === 2 ? { ...s, reversed: !s.reversed } : s))],
    ['two parallel lines turned round', body(0, 1, 0, 1).map((s, i) => (i % 2 ? { ...s, reversed: !s.reversed } : s))],
    ['a line missing', body(0, 1, 0, 1).slice(1)],
    ['a gap of 0.3 mm', [line([0, 0], [1, 0]), line([1.0003, 0], [1, 1]), line([1, 1], [0, 0])]],
    ['a mirrored body beside one that is not', [...body(0, 2, 0, 1), ...turned(3, 4, 0, 1)]],
    ['one that it touches at a corner', [...body(0, 2, 0, 1), ...turned(2, 3, 1, 2)]],
    ['one in its hole', [...body(0, 9, 0, 9), ...turned(1, 8, 1, 8), ...turned(2, 3, 2, 3)]],
  ])('%s: no', (_, segments) => {
    expect(agree(segments)).toBe(false);
  });

  it('does not ask every line where long outlines meet in a point, as in a wall cut lengthwise', () => {
    // Seven bodies corner to corner, each side in 20 pieces.
    const fine = (segments: SidedCutSegment[]): SidedCutSegment[] => segments.flatMap(({ p0_2d: p, p1_2d: q, reversed }) =>
      Array.from({ length: 20 }, (_, k) => {
        const at = (s: number): XY => [p.x + (q.x - p.x) * s, p.y + (q.y - p.y) * s];
        const [from, to] = [at(k / 20), at((k + 1) / 20)];
        return reversed ? line(to, from) : line(from, to);
      }));
    const bodies = Array.from({ length: 7 }, (_, i) => fine(body(i, i + 1, i, i + 1)));
    expect(agree(bodies.flat())).toBe(true);
    bodies[3] = fine(turned(3, 4, 3, 4));
    expect(agree(bodies.flat())).toBe(false);
  });

  it('tells how much a line too short to have a side adds when it is turned round', () => {
    // 0.05 mm of the right side, 2 m from the first point.
    const split = (turn: boolean): SidedCutSegment[] => [line([0, 0], [2, 0]), line([2, 0], [2, 0.5]), { ...line([2, 0.5], [2, 0.50005]), reversed: turn }, line([2, 0.50005], [2, 1]), line([2, 1], [0, 1]), line([0, 1], [0, 0])];
    expect(looseArea(split(false), TOLERANCE, { left: 1000 })).toBeCloseTo(0, 12);
    expect(looseArea(split(true), TOLERANCE, { left: 1000 })).toBeCloseTo(1e-4, 9);
  });

  it('gives up when the work runs out', () => {
    const many = Array.from({ length: 50 }, (_, i) => body(i * 2, i * 2 + 1, 0, 1)).flat();
    const work = { left: 100_000 };
    expect(looseArea(many, TOLERANCE, work)).toBe(0);
    const used = 100_000 - work.left;
    expect(agree(many, used)).toBe(true);
    expect(agree(many, used - 1)).toBe(false);
    expect(agree(many, 10)).toBe(false);
  });
});
