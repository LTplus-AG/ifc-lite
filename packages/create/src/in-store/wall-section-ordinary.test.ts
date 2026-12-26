/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15251 changed how deep an opening is in walls with a corner, leg or step. In
 * ordinary walls nothing changes: an opening is as deep as the bounds of the
 * wall, as it was before, wherever it goes. Every difference is in DIFFERENT.
 */
import { describe, expect, it } from 'vitest';
import { wallSectionAcross } from './wall-section.js';

type P = [number, number];
const box = (x0: number, y0: number, x1: number, y1: number): P[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
/** A layer from `y0` to `y1` whose ends run in by `left` and `right` for each metre across the wall. */
const layer = (length: number, y0: number, y1: number, left: number, right: number): P[] =>
  [[left * y0, y0], [length - right * y0, y0], [length - right * y1, y1], [left * y1, y1]];

/** Layers from inside to outside: [depth, cavity before it]. */
const BUILDS: Record<string, readonly (readonly [number, number])[]> = {
  '0.1 m': [[0.1, 0]], '0.2 m': [[0.2, 0]], '0.45 m': [[0.45, 0]], '1 m': [[1, 0]],
  'two layers': [[0.2, 0], [0.16, 0]], 'three layers': [[0.115, 0], [0.16, 0], [0.2, 0]], 'a membrane outside': [[0.36, 0], [0.0008, 0]],
  'a cavity': [[0.12, 0], [0.18, 0.15]], 'a cavity of 0.5 m': [[0.12, 0], [0.12, 0.5]], 'two cavities': [[0.1, 0], [0.1, 0.1], [0.1, 0.3]],
  '1.1 m in two leaves': [[0.5, 0], [0.5, 0.1]],
  'a cavity of 0.6 m': [[0.12, 0], [0.12, 0.6]],
};
/** How the ends of the wall are cut: how far they run in for each metre across it, or by how much each layer starts later. */
const ENDS: Record<string, { left: number; right: number; late?: number }> = {
  square: { left: 0, right: 0 }, 'mitred left': { left: 1, right: 0 }, 'mitred right': { left: 0, right: 1 }, 'mitred both': { left: 1, right: 1 },
  'mitred to a parallelogram': { left: 1, right: -1 }, 'mitred at 60 degrees': { left: 1.732, right: 0.577 },
  'mitred three to one': { left: 3, right: 0 }, 'mitred the other way': { left: -1, right: 0 },
  'each layer later': { left: 0, right: 0, late: 0.2 },
};

/** Walls as they are in real models, and ends and faces that are not quite straight. */
const SHAPES: Record<string, P[][]> = {
  'a shallow notch near its end': [[[0, 0.049], [0.012, -0.049], [0.515, -0.049], [0.546, -0.0443], [0.5462, -0.049], [0.6, -0.049], [0.6, 0.049]]],
  'plaster on both sides, longer than the wall on one': [
    [[2.938, 0.162], [0, 0.162], [0, 0.15], [2.95, 0.15], [2.95, 0.162]],
    [[3.062, -0.162], [3.062, -0.15], [0, -0.15], [0, -0.151], [0.02, -0.151], [0.02, -0.162]], box(0, -0.15, 3.05, 0.15),
  ],
  'a rebate and a groove in its ends': [[[0, 0], [4, 0], [4, 0.1], [3.9, 0.1], [3.9, 0.3], [0, 0.3], [0, 0.2], [0.05, 0.2], [0.05, 0.1], [0, 0.1]]],
  'an arrow for an end': [[[0, 0.15], [0.15, 0], [4, 0], [4, 0.3], [0.15, 0.3]]],
  'an end cut off half square and half mitred': [[[0, 0], [4, 0], [4, 0.4], [0.2, 0.4], [0, 0.2]]],
  'a recess of 2 cm': [[[0, 0], [4, 0], [4, 0.3], [2.5, 0.3], [2.5, 0.28], [1.5, 0.28], [1.5, 0.3], [0, 0.3]]],
  'a leaf that starts 0.6 m later': [box(0, 0, 4, 0.12), box(0.6, 0.27, 4, 0.45)],
  'a layer over half of it': [box(0, 0, 4, 0.2), box(2, 0.2, 4, 0.3)],
  'a taper all along': [[[0, 0], [4, 0], [4, 0.3], [0, 0.2]]],
};

/** What is not as before, and why. Shapes that are no ordinary walls are tested in wall-section.test.ts. */
const DIFFERENT: Record<string, string> = {
  'a cavity of 0.6 m': 'solids more than 0.5 m apart are two walls: an opening through both is refused as split',
  'a recess of 2 cm': 'a face that moves by more than 1 cm is a step: refused across it, and as deep as the wall is beside it',
  'a leaf that starts 0.6 m later': 'from more than 0.5 m on it is a step: beside it the opening is as deep as the wall is there',
  'a layer over half of it': 'the layer is a step: refused across its end, and as deep as the wall is beside it',
  'a taper all along': 'the opening is as deep as the wall is there, not as at the thick end',
};

function wall(build: string, end: string, length: number): P[][] {
  const { left, right, late = 0 } = ENDS[end];
  const shift = Math.max(0, -left, -right) * 2;
  let y = 0;
  return BUILDS[build].map(([depth, cavity], i) => {
    const y0 = y + cavity;
    y = y0 + depth;
    return layer(length, y0, y, left, right).map(([x, v]): P => [x + shift + (x < length / 2 ? late * i : 0), v]);
  });
}

/** Every 7 cm along the wall, over both of its ends, for a slit, a window and a door. */
function* openings(rings: P[][]): Generator<[number, number]> {
  const xs = rings.flat().map(([x]) => x);
  const from = Math.min(...xs), to = Math.max(...xs);
  for (const width of [0.08, 0.6, 0.9]) {
    for (let x = from - width + 0.01; x < to - 0.005; x += 0.07) yield [x, x + width];
    yield [from, from + width];
    yield [to - width, to];
  }
}

/** The places where the section is not the bounds of the wall, which it was before. */
function differences(rings: P[][], metre: number): { asked: number; other: string[] } {
  const native = rings.map((ring) => ring.map(([x, y]): P => [x * metre, y * metre]));
  const ys = native.flat().map(([, y]) => y);
  const before = [Math.min(...ys), Math.max(...ys)];
  const other: string[] = [];
  let asked = 0;
  for (const [from, to] of openings(rings)) {
    const now = wallSectionAcross(native, from * metre, to * metre, metre);
    asked++;
    if (!Array.isArray(now) || now[0] !== before[0] || now[1] !== before[1]) other.push(`${from.toFixed(2)} to ${to.toFixed(2)}: ${JSON.stringify(now)}`);
  }
  return { asked, other };
}

describe('an opening in an ordinary wall is as deep as before #15251', () => {
  const walls: [name: string, all: (readonly [string, P[][]])[]][] = [
    ...Object.entries(BUILDS).map(([build, layers]): [string, (readonly [string, P[][]])[]] => {
      const deep = layers.reduce((sum, [d, c]) => sum + d + c, 0);
      return [build, Object.entries(ENDS).flatMap(([end, { left, right }]) => [1.2, 3, 10]
        // A wall must be longer than its ends run in.
        .filter((length) => length >= deep * (Math.max(0, left) + Math.max(0, right)) + 0.1)
        .map((length) => [`${end}, ${length} m`, wall(build, end, length)] as const))];
    }),
    ...Object.entries(SHAPES).map(([name, rings]): [string, (readonly [string, P[][]])[]] => [name, [
      ['as drawn', rings], ['the other way round', rings.map((ring) => ring.map(([x, y]): P => [-x, -y]))],
    ]]),
  ];
  for (const [unit, metre] of [['m', 1], ['mm', 1000], ['ft', 1 / 0.3048]] as const) for (const [name, all] of walls) {
    it(`${name} (${unit})${DIFFERENT[name] ? `, but: ${DIFFERENT[name]}` : ''}`, () => {
      const results = all.map(([which, rings]) => [which, differences(rings, metre)] as const);
      for (const [, { asked }] of results) expect(asked).toBeGreaterThan(20);
      if (DIFFERENT[name]) for (const [, { other }] of results) expect(other).not.toEqual([]);
      else expect(results.flatMap(([which, { other }]) => other.map((o) => `${which}: ${o}`))).toEqual([]);
    });
  }

  it('judges every wall alike in metres, millimetres and feet, mirrored and turned over', () => {
    // Layers that begin, end and lie apart exactly on the limits, or anywhere.
    let seed = 15251;
    const random = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
    const pick = (...values: number[]) => values[Math.floor(random() * values.length)];
    const other: string[] = [];
    for (let i = 0; i < 1500; i++) {
      const length = 1 + Math.round(random() * 5000) / 1000;
      let y = 0;
      const rings = Array.from({ length: 1 + Math.floor(random() * 4) }, (_, k): P[] => {
        const y0 = k ? y + pick(0, 0.001, 0.1, 0.461, 0.5, 0.501, 0.7) : 0;
        y = y0 + pick(0.012, 0.079, 0.129, 0.3, 0.5, 0.6);
        const [from, to] = [pick(0, 0, 0.2, 0.5, 0.501, y0, 2 * y0), pick(0, 0, 0.2, 0.5, 0.501, y0, 2 * y0)];
        const slant = pick(0, 0, 0, 1, 1.732);
        return [[from, y0], [length - to, y0], [length - to, y], [from + slant * (y - y0), y]];
      }).filter(([a, b, , d]) => b[0] - Math.max(a[0], d[0]) > 0.05);
      if (rings.length === 0) continue;
      const from = pick(0, 0.2, 0.5, length / 2, random() * length), to = from + pick(0.1, 0.6, 0.9);
      const ask = (kx: number, ky: number): string => {
        const metre = Math.abs(ky), ends = [from * kx, to * kx].sort((a, b) => a - b);
        const now = wallSectionAcross(rings.map((ring) => ring.map(([x, v]): P => [x * kx, v * ky])), ends[0], ends[1], metre);
        return Array.isArray(now) ? now.map((v) => (v / ky).toFixed(6)).sort().join(' ') : String(now);
      };
      const metres = ask(1, 1);
      for (const [kx, ky] of [[1000, 1000], [1 / 0.3048, 1 / 0.3048], [-1, 1], [1, -1]]) {
        if (ask(kx, ky) !== metres) other.push(`${JSON.stringify(rings)}, ${from} to ${to}: ${metres}, but ${ask(kx, ky)} at ${kx}, ${ky}`);
      }
    }
    expect(other).toEqual([]);
  }, 60_000);

  it('lists no difference that is none', () => {
    expect(Object.keys(DIFFERENT).filter((name) => !(name in BUILDS || name in SHAPES))).toEqual([]);
  });

  it('also where the outline has points in line, starts anywhere and turns either way', () => {
    const extra = box(0, 0, 10, 0.2).flatMap(([x, y], i, ring): P[] => {
      const [nx, ny] = ring[(i + 1) % 4];
      return [[x, y], [(2 * x + nx) / 3, (2 * y + ny) / 3], [(x + 2 * nx) / 3, (y + 2 * ny) / 3]];
    });
    for (let start = 0; start < extra.length; start++) {
      const ring = [...extra.slice(start), ...extra.slice(0, start)];
      for (const outline of [ring, [...ring].reverse()]) for (const at of [-0.4, 0, 3.1, 9.4]) {
        const section = wallSectionAcross([outline], at, at + 0.9, 1) as readonly number[];
        expect(section[0]).toBe(0);
        expect(section[1]).toBeCloseTo(0.2, 12);
      }
    }
  });
});
