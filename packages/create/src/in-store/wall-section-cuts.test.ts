/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15251: a second, slow answer to how deep a wall is, for thousands of random
 * walls. It cuts the outlines with many lines across the wall and reads faces,
 * gaps and jumps from the cuts. It knows nothing of how wall-profile.ts works,
 * so it must not import from there. The rules it holds the answer to:
 *
 * 1. An opening goes through all of the wall that lies across it.
 * 2. It is deeper than that only near an end of the wall, where the wall only
 *    gets deeper from there on: within 0.5 m of the end, or on a mitre
 *    of at most four times the depth.
 * 3. None goes over a gap of more than 0.5 m, or over a jump of more than 1 cm
 *    away from the ends.
 * 4. In an ordinary wall it is as deep as the bounds, wherever it goes.
 * 5. It is refused only for a reason: a gap, or a face that moves, or a leg that is deeper than it is long.
 *    A gap within one solid is a gap of any width: its other side is a leg, not a leaf.
 * 6. The unit, the side, the direction, the order of the solids and extra points on a line do not matter.
 */
import { describe, expect, it } from 'vitest';
import { wallSectionAcross } from './wall-section.js';

type P = [number, number];
type Span = [number, number];

const SEED = Number(process.env.WALL_SEED ?? 15251), WALLS = Number(process.env.WALL_COUNT ?? 600);
let state = 0;
const random = (): number => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = <T>(...values: T[]): T => values[Math.floor(random() * values.length)];
const upTo = (most: number): number => Math.round(random() * most * 1000) / 1000;
const box = (x0: number, y0: number, x1: number, y1: number): P[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

/** Where the line at `x` lies within the outline, from below. */
function cut(ring: P[], x: number): Span[] {
  const ys: number[] = [];
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length];
    if (a[0] <= x !== b[0] <= x) ys.push(a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0]));
  });
  ys.sort((p, q) => p - q);
  return Array.from({ length: ys.length / 2 }, (_, i): Span => [ys[2 * i], ys[2 * i + 1]]);
}
const hull = (spans: Span[]): Span => [Math.min(...spans.map((s) => s[0])), Math.max(...spans.map((s) => s[1]))];
/** The widest gap between spans that lie over each other. */
function gap(spans: Span[]): number {
  let top = Infinity, widest = 0;
  for (const [lo, hi] of [...spans].sort((p, q) => p[0] - q[0])) {
    widest = Math.max(widest, lo - top);
    top = top === Infinity ? hi : Math.max(top, hi);
  }
  return widest;
}
const HAIR = 1e-7;
/** The places to cut between two points: evenly, and just beside every point of an outline. */
const lines = (rings: P[][], from: number, to: number, count: number): number[] => [
  ...Array.from({ length: count }, (_, i) => from + ((to - from) * (i + 0.5)) / count),
  from + HAIR, to - HAIR,
  ...rings.flat().flatMap(([x]) => [x - HAIR, x + HAIR]),
].filter((x) => x > from && x < to).sort((a, b) => a - b);

/** What is wrong with the answer for an opening, or null. */
function wrong(rings: P[][], from: number, to: number, answer: unknown): string | null {
  const xs = rings.flat().map(([x]) => x), start = Math.min(...xs), end = Math.max(...xs);
  const here = lines(rings, Math.max(from, start), Math.min(to, end), 60)
    .map((x) => ({ x, spans: rings.flatMap((ring) => cut(ring, x)) })).filter(({ spans }) => spans.length > 0);
  if (here.length === 0) return null;
  const live = hull(here.map(({ spans }) => hull(spans)));
  if (answer === 'empty') return 'refuses a gap where a cut found material';
  if (answer === null) return 'is no answer, although there is wall';
  if (answer === 'split') {
    const parted = here.some(({ x, spans }) => gap(spans) > 0.48 || rings.some((ring) => gap(cut(ring, x)) > 0.0009));
    return parted ? null : 'has no gap';
  }
  if (answer === 'uneven') {
    if (here.some(({ spans }) => Math.abs(hull(spans)[0] - live[0]) > 0.0099 || Math.abs(hull(spans)[1] - live[1]) > 0.0099)) return null;
    // How long the wall is about as deep as here, without a gap.
    let run = here.at(-1)!.x - here[0].x;
    const beside = lines(rings, start, end, 200);
    for (const [edge, places] of [[here[0].x, beside.filter((x) => x < here[0].x).reverse()], [here.at(-1)!.x, beside.filter((x) => x > here.at(-1)!.x)]] as const) {
      let reached = edge;
      for (const x of places) {
        const spans = rings.flatMap((ring) => cut(ring, x)), [lo, hi] = hull(spans);
        if (!(hi - lo >= 0.76 * (live[1] - live[0])) || gap(spans) > 0.499 || rings.some((ring) => gap(cut(ring, x)) > 0.0009)) break;
        reached = x;
      }
      run += Math.abs(reached - edge);
    }
    return run > live[1] - live[0] + 0.03 ? `is as deep all over the opening, and for ${run}` : null;
  }
  const [low, high] = answer as Span;
  if (live[0] < low - 1e-5 || live[1] > high + 1e-5) return `leaves some of the wall, which is ${live} there`;

  const inner = (x: number, by: number) => x > start + by && x < end - by;
  const wide = here.filter(({ x, spans }) => inner(x, 0.151) && gap(spans) > 0.5015);
  if (wide.length > 1 && wide.at(-1)!.x - wide[0].x > 0.006) return `goes over a gap of ${gap(wide[0].spans)} at ${wide[0].x}`;

  // How far in the end can reach: 0.5 m, and on a mitre four times as far as the wall is deep.
  const square = rings.every((ring) => ring.every(([x, y], i) => { const [u, v] = ring[(i + 1) % ring.length]; return x === u || y === v; }));
  const reach = 0.5 + (square ? 0 : 4 * (high - low));
  for (const x of rings.flat().map(([v]) => v)) {
    if (!inner(x, reach + 0.01) || x <= from + 2 * HAIR || x >= to - 2 * HAIR) continue;
    const [before, after] = [x - HAIR, x + HAIR].map((v) => hull(rings.flatMap((ring) => cut(ring, v))));
    if (before[0] > before[1] || after[0] > after[1]) continue; // nothing of the wall on one side
    if (Math.max(Math.abs(before[0] - after[0]), Math.abs(before[1] - after[1])) > 0.0101) return `goes over a jump at ${x}`;
  }

  if (live[0] - low <= 0.0101 && high - live[1] <= 0.0101) return null;
  // Deeper than the wall there. From one of its edges on, away from the nearer end, the wall must only get deeper.
  const inwards = (mirror: boolean): string | null => {
    const turned = mirror ? rings.map((ring) => ring.map(([x, y]): P => [-x, y])) : rings;
    const [first, last, edge] = mirror ? [-end, -start, -to] : [start, end, from];
    let widest: Span | null = null;
    const began = turned.map((ring) => Math.min(...ring.map(([x]) => x)));
    for (const x of lines(turned, Math.max(edge, first), Math.min(last, first + reach + 0.02), 150)) {
      const spans = turned.map((ring) => cut(ring, x));
      if (!spans.some((s) => s.length)) continue;
      const now = hull(spans.flat());
      if (widest && x > first + 0.151 && (now[0] > widest[0] + 0.0205 || now[1] < widest[1] - 0.0205)) return `is deeper than the wall, which gets thinner at ${x}`;
      widest = widest ? hull([widest, now]) : now;
      if (widest[0] <= low + 0.0205 && widest[1] >= high - 0.0205) break;
      if (x > first + reach) return 'is deeper than the wall, far from its ends';
    }
    if (!widest || widest[0] > low + 0.0205 || widest[1] < high - 0.0205) return 'is deeper than the wall anywhere near';
    // What makes it deeper and starts later than 0.5 m from the end must lie on a mitre: it is slanted, and so is what is at the end.
    const slanted = (ring: P[], x0: number): boolean => {
      const [, y0] = hull(cut(ring, x0 + 1e-5)), own = hull(ring.map(([, y]): Span => [y, y]));
      return y0 - hull(cut(ring, x0 + 1e-5))[0] < 0.7 * (own[1] - own[0]);
    };
    for (const [i, ring] of turned.entries()) {
      const own = hull(ring.map(([, y]): Span => [y, y]));
      // The lowest or highest solid of the answer, with none beside it that starts earlier.
      const outer = ([[0, low], [1, high]] as const).some(([face, y]) => Math.abs(own[face] - y) < 0.02 && Math.abs(live[face] - y) > 0.02
        && !turned.some((r, k) => began[k] <= first + 0.502 && Math.abs(hull(r.map(([, v]): Span => [v, v]))[face] - y) < 0.02));
      if (!outer || began[i] <= first + 0.502 || began[i] > first + reach) continue;
      if (!slanted(ring, began[i]) || !turned.some((r, k) => began[k] < first + 0.502 && slanted(r, began[k]))) return `counts on a solid that starts only at ${began[i]}`;
    }
    return null;
  };
  const [left, right] = [inwards(false), inwards(true)];
  return left && right ? `${left}; from the right: ${right}` : null;
}

/** An ordinary wall: layers that end together, or up to 0.4 m one after another, or on a mitre. */
function ordinary(): P[][] {
  const count = Math.floor(random() * 4) + 1;
  let top = 0;
  const layers = Array.from({ length: count }, (_, i): Span => {
    const from = i ? top + pick(0, 0, 0.04, 0.15, 0.3) : 0;
    top = from + pick(0.0008, 0.012, 0.1, 0.175, 0.24, 0.36);
    return [from, top];
  });
  const [left, right] = [0, 1].map(() => pick(0, 0, 0.577, 1, 1.732, 3, -1));
  const length = top * (Math.abs(left) + Math.abs(right)) + 1.7 + upTo(6);
  const late = [0, 1].map((side) => layers.map(() => ([left, right][side] === 0 ? pick(0, 0, 0.1, 0.25, 0.4) : 0)).sort((a, b) => a - b));
  const at = (slope: number, y: number) => (slope < 0 ? -slope * (top - y) : slope * y);
  return layers.map(([y0, y1], i): P[] => {
    const [a, b] = [late[0][i], length - late[1][i]];
    const ring: P[] = [[a + at(left, y0), y0], [b - at(right, y0), y0], [b - at(right, y1), y1], [a + at(left, y1), y1]];
    // A shallow notch in the upper face.
    const middle = (ring[2][0] + ring[3][0]) / 2;
    if (y1 - y0 > 0.05 && random() < 0.2) ring.splice(3, 0, [middle + 0.05, y1], [middle + 0.05, y1 - 0.005], [middle - 0.05, y1 - 0.009], [middle - 0.05, y1]);
    return ring;
  });
}

/** Any wall: layers that end anywhere, with pilasters, legs, and faces that go in and out. */
function any(): P[][] {
  const length = 1 + upTo(6);
  if (random() < 0.15) {
    // An L, T or C of one solid, with or without something in the angle.
    const thick = 0.1 + upTo(0.3), leg = 0.1 + upTo(0.4), deep = thick + 0.1 + upTo(2), at = pick(0, 0, upTo(length - leg - 0.1));
    const back: P[] = random() < 0.4 && deep > 2 * thick + 0.05 ? [[at + leg + upTo(length), deep - thick], [0, deep]] : [];
    const arm: P[] = back.length ? [[at + leg, deep - thick], back[0], [back[0][0], deep]] : [[at + leg, deep]];
    const ring: P[] = [[0, 0], [length, 0], [length, thick], [at + leg, thick], ...arm, [at, deep], ...(at > 0 ? [[at, thick], [0, thick]] as P[] : [])];
    return random() < 0.3 ? [ring, box(at + leg, thick, length, thick + pick(0.05, 0.2))] : [ring];
  }
  if (random() < 0.4) {
    const thick = 0.1 + upTo(0.6);
    const face = (base: number, out: number): P[] => {
      const xs = Array.from({ length: Math.floor(random() * 5) }, () => pick(upTo(0.6), length - upTo(0.6), upTo(length))).filter((x) => x > 0 && x < length).sort((a, b) => a - b);
      let depth = pick(0, 0, upTo(thick / 2.2));
      const points: P[] = [[0, base + out * depth]];
      for (const x of xs) {
        if (random() < 0.5) points.push([x, base + out * depth]);
        depth = pick(0, 0, upTo(thick / 2.2));
        points.push([x, base + out * depth]);
      }
      return [...points, [length, base + out * pick(depth, 0)]];
    };
    return [[...face(0, 1), ...face(thick, -1).reverse()]];
  }
  let top = 0;
  const rings = Array.from({ length: Math.floor(random() * 4) + 1 }, (_, i): P[] => {
    const y0 = i ? top + pick(0, 0, 0.1, 0.3, 0.45, upTo(0.8)) : 0;
    top = y0 + pick(0.012, 0.1, 0.25, upTo(0.6));
    const [a, b] = [0, 1].map(() => pick(0, 0, y0, upTo(0.6), upTo(length / 2)));
    const [s, t] = [0, 1].map(() => pick(0, 0, 1, 3, upTo(3), upTo(20)) * (top - y0));
    const flat = length - b - a > s + t + 0.1;
    return flat ? [[a, y0], [length - b, y0], [length - b - t, top], [a + s, top]] : box(a, y0, Math.max(a + 0.1, length - b), top);
  });
  if (random() < 0.25) { const x = upTo(length - 0.4); rings.push(box(x, top, x + pick(0.1, 0.3, 0.4, 0.9), top + pick(0.1, 0.4, 0.8, 2))); }
  return rings;
}

/** Layers, thin and thick, that end on about the same mitre, each with a slant of its own. */
function mitred(): P[][] {
  const slope = pick(0.577, 1, 1.732, 3), length = 6 + upTo(4);
  let top = 0;
  return Array.from({ length: 2 + Math.floor(random() * 3) }, (_, i): P[] => {
    const y0 = i ? top + pick(0, 0.1, 0.4, upTo(0.5)) : 0;
    top = y0 + pick(0.1, 0.4, 0.6, upTo(0.8) + 0.01);
    const own = slope * (0.6 + upTo(0.9)), start = slope * y0 + pick(0, upTo(0.3), upTo(0.6));
    const end = Math.min(length - pick(0, 0, upTo(0.6)), 20);
    return start + own * (top - y0) < end - 0.1 ? [[start, y0], [end, y0], [end, top], [start + own * (top - y0), top]] : box(Math.min(start, end - 0.1), y0, end, top);
  });
}

/** Any wall with all sizes on a grid, so that they often lie exactly on a limit, or tie. */
function grid(): P[][] {
  const size = pick(0.05, 0.1), on = (v: number) => Math.round(v / size) * size;
  const rings = any().map((ring) => ring.map(([x, y]): P => [Number(on(x).toFixed(2)), Number(on(y).toFixed(2))]));
  const area = (ring: P[]) => ring.reduce((sum, [x, y], i) => { const [u, v] = ring[(i + 1) % ring.length]; return sum + x * v - u * y; }, 0);
  const sound = rings.filter((ring) => area(ring) > 0.001);
  return sound.length ? sound : [box(0, 0, 1, 0.1)];
}

/** The same solids in another order, each from another point on, and some the other way round. */
const shuffled = (rings: P[][]): P[][] => rings.map((ring): [number, P[]] => {
  const first = Math.floor(random() * ring.length), turned = [...ring.slice(first), ...ring.slice(0, first)];
  return [random(), random() < 0.5 ? turned.reverse() : turned];
}).sort((a, b) => a[0] - b[0]).map(([, ring]) => ring);

/** The same outlines with more points on their lines, and with the first point again at the end, as files have it. */
const denser = (rings: P[][]): P[][] => rings.map((ring) => [...ring, ring[0]]).map((ring) => ring.flatMap((a, i): P[] => {
  const b = ring[(i + 1) % ring.length], t = pick(0.1, 0.25, 0.5, 0.75, 0.9);
  return random() < 0.5 ? [a] : [a, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]];
}));

/** The answer in metres and to a micrometre, asked in another unit, mirrored or turned over. */
function ask(rings: P[][], from: number, to: number, kx = 1, ky = 1): unknown {
  const [a, b] = [from * kx, to * kx].sort((p, q) => p - q);
  const answer = wallSectionAcross(rings.map((ring) => ring.map(([x, y]): P => [x * kx, y * ky])), a, b, Math.abs(ky));
  return Array.isArray(answer) ? answer.map((y) => y / ky).sort((p, q) => p - q) : answer;
}
const same = (a: unknown, b: unknown): boolean => (Array.isArray(a) && Array.isArray(b) ? a.every((v, i) => Math.abs(v - b[i]) < 2e-5) : a === b);

describe('the wall at an opening, against cuts through its outlines (#15251)', () => {
  for (const direction of [1, -1]) {
    it(`counts only material touching the short leg of an L (X direction ${direction})`, () => {
      const leg: P[] = [[0, 0], [20, 0], [20, 1], [1, 1], [1, 4], [0, 4]];
      expect(ask([leg], 0, 1, direction)).toBe('uneven');
      expect(ask([leg, box(-10, 0, -5, 4)], 0, 1, direction)).toBe('uneven');
      expect(ask([leg, box(-5, 0, 0, 4)], 0, 1, direction)).toEqual([0, 4]);
      // The shallower neighbour stays a separate stretch, but still supports the leg.
      expect(ask([leg, box(-5, 0, 0, 3.5)], 0.2, 0.8, direction)).toEqual([0, 4]);
    });
  }

  for (const [name, make] of [['ordinary walls', ordinary], ['any walls', any], ['walls on a grid', grid], ['walls on a rough mitre', mitred]] as const) {
    it(`${name}: every rule holds`, () => {
      state = SEED;
      const faults: string[] = [];
      const answers = new Map<string, number>();
      for (let n = 0; n < WALLS && faults.length < 8; n++) {
        const rings = make(), more = denser(rings), other = shuffled(rings);
        const xs = rings.flat().map(([x]) => x), start = Math.min(...xs), end = Math.max(...xs);
        const bounds = hull(rings.flat().map(([, y]): Span => [y, y]));
        for (let k = 0; k < 4; k++) {
          const width = pick(0.1, 0.3, 0.6, 0.9);
          const place = pick(start - upTo(width * 0.9), start + upTo(1.5), end - width - upTo(1.5), start + upTo(end - start));
          const from = make === grid ? Number((Math.round(place * 10) / 10).toFixed(2)) : place, to = from + width;
          if (to <= start + 0.01 || from >= end - 0.01) continue;
          const answer = ask(rings, from, to);
          answers.set(Array.isArray(answer) ? 'depth' : String(answer), (answers.get(Array.isArray(answer) ? 'depth' : String(answer)) ?? 0) + 1);
          const say = (what: string) => faults.push(`${JSON.stringify(rings)}, ${from} to ${to}: ${JSON.stringify(answer)} ${what}`);
          const why = wrong(rings, from, to, answer);
          if (why) say(why);
          if (make === ordinary && !same(answer, bounds)) say(`is not the bounds ${bounds}`);
          for (const [kx, ky] of [[1000, 1000], [1 / 0.3048, 1 / 0.3048], [-1, 1], [1, -1]]) if (!same(ask(rings, from, to, kx, ky), answer)) say(`but ${JSON.stringify(ask(rings, from, to, kx, ky))} at ${kx}, ${ky}`);
          if (!same(ask(more, from, to), answer)) say(`but ${JSON.stringify(ask(more, from, to))} with more points: ${JSON.stringify(more)}`);
          if (!same(ask(other, from, to), answer)) say(`but ${JSON.stringify(ask(other, from, to))} in another order: ${JSON.stringify(other)}`);
        }
      }
      expect(faults).toEqual([]);
      expect(answers.get('depth')).toBeGreaterThan(WALLS);
      if (make === any || make === grid) for (const refusal of ['uneven', 'split']) expect(answers.get(refusal)).toBeGreaterThan(WALLS / 20);
    }, 60_000);
  }
});
