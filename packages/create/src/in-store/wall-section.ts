/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How deep a wall is where an opening goes (#15251). The bounds of the whole
 * body are not that: in an L-shaped, stepped or curved wall they reach from one
 * end of the shape to the other, so a door centred in them stands beside the
 * wall and its cut runs through whatever else is there.
 *
 * The wall is read as its plan outlines, one ring per extruded solid, in the
 * wall's own frame: `x` along, `y` across. Lengths are in any one unit; `metre`
 * says how many of it a metre is.
 */

import type { HostAnchor } from './anchor.js';
import { toNativeLength } from './anchor.js';

export type PlanRing = ReadonlyArray<readonly [number, number]>;

/**
 * The wall across a stretch of its length: its extent in `y`, or why it has no
 * single one there. `uneven`: a corner, leg or step. `split`: a second part of
 * the wall in line with the stretch.
 */
export type WallSection = readonly [number, number] | 'uneven' | 'split';

type Interval = readonly [number, number];
interface Sample { readonly x: number; readonly parts: readonly Interval[] }

/** Solids this close across the wall are its layers, with or without a cavity, metres. */
const MAX_CAVITY = 0.3;
/** A face that moves by more than this at one point of the length is a step, metres. */
const STEP = 1e-3;
/** Shorter stretches between two outline points are drawing noise, metres. */
const NOISE = 1e-6;
/** The wall counts as thicker than usual from this factor on: a slanted leg has no step. */
const THICKER = 1.5;
/** More outline points than this are not worth a look on every pointer move. */
const MAX_POINTS = 2000;

/** The wall's parts across `x`, which no outline point may lie on. */
function partsAt(rings: readonly PlanRing[], x: number, metre: number): Interval[] {
  const pieces = rings.flatMap((ring, id) => {
    const ys: number[] = [];
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length];
      if ((a[0] < x) !== (b[0] < x)) ys.push(a[1] + (b[1] - a[1]) * ((x - a[0]) / (b[0] - a[0])));
    });
    ys.sort((p, q) => p - q);
    return Array.from({ length: ys.length >> 1 }, (_, i) => ({ id, lo: ys[2 * i], hi: ys[2 * i + 1] }));
  }).sort((p, q) => p.lo - q.lo);
  const parts: { id: number; lo: number; hi: number }[] = [];
  for (const piece of pieces) {
    const last = parts.at(-1);
    if (last && piece.lo - last.hi <= (piece.id === last.id ? STEP : MAX_CAVITY) * metre) {
      if (piece.hi > last.hi) { last.hi = piece.hi; last.id = piece.id; }
    } else parts.push({ ...piece });
  }
  return parts.map(({ lo, hi }) => [lo, hi]);
}

/** Both ends of every stretch of `[from, to]` on which all outlines run straight. */
function stretches(rings: readonly PlanRing[], from: number, to: number, metre: number): [Sample, Sample][] {
  const xs = [from, ...rings.flatMap((ring) => ring.map(([x]) => x)).filter((x) => x > from && x < to).sort((a, b) => a - b), to];
  const out: [Sample, Sample][] = [];
  let start = xs[0];
  for (const x of xs.slice(1)) {
    if (x - start <= NOISE * metre) continue;
    const inset = (x - start) * 1e-6;
    out.push([start + inset, x - inset].map((at): Sample => ({ x: at, parts: partsAt(rings, at, metre) })) as [Sample, Sample]);
    start = x;
  }
  return out;
}

const depth = ([lo, hi]: Interval): number => hi - lo;
const depthOf = ({ parts }: Sample): number => Math.max(0, ...parts.map(depth));

/** The wall's usual thickness: half of its length is no thicker. */
function usualThickness(all: readonly [Sample, Sample][]): number {
  const runs = all.map(([a, b]) => ({ length: b.x - a.x, depth: (depthOf(a) + depthOf(b)) / 2 })).filter((r) => r.depth > 0)
    .sort((a, b) => a.depth - b.depth);
  let left = runs.reduce((sum, r) => sum + r.length, 0) / 2;
  return runs.find((r) => (left -= r.length) <= 0)?.depth ?? 0;
}

/** The wall across `[from, to]` of its length, or null when the outlines say nothing about it. */
export function wallSectionAcross(rings: readonly PlanRing[], from: number, to: number, metre: number): WallSection | null {
  const points = rings.reduce((sum, ring) => sum + ring.length, 0);
  if (points === 0 || points > MAX_POINTS || !(to > from)) return null;
  const here = stretches(rings, from, to, metre);
  const samples = here.flat().filter(({ parts }) => parts.length > 0);
  if (samples.length === 0) return null;
  if (samples.some(({ parts }) => parts.length > 1)) return 'split';

  const middle = (from + to) / 2, deepest = Math.max(...samples.map(depthOf));
  const xs = rings.flatMap((ring) => ring.map(([x]) => x)), first = Math.min(...xs), last = Math.max(...xs);
  for (let i = 1; i < here.length; i++) {
    const [before, after] = [here[i - 1][1], here[i][0]];
    if (!before.parts.length || !after.parts.length) continue;
    const [inner, outer] = before.x < middle ? [after.parts[0], before.parts[0]] : [before.parts[0], after.parts[0]];
    const [lo, hi] = [inner[0] - outer[0], outer[1] - inner[1]]; // how far the wall grows away from the middle
    // At the end of a wall made of several solids, its layers may end one after another.
    const layersEnd = rings.length > 1 && Math.min(before.x - first, last - after.x) <= deepest;
    if (Math.max(lo, hi) > STEP * metre || (!layersEnd && Math.min(lo, hi) < -STEP * metre)) return 'uneven';
  }

  const all = stretches(rings, first, last, metre);
  const thick = usualThickness(all) * THICKER;
  if (deepest > thick) {
    // A thicker stretch of the wall takes an opening; a leg, deeper than it is long, does not.
    let run = 0, holds = false, longest = 0;
    for (const [a, b] of all) {
      if (Math.min(depthOf(a), depthOf(b)) <= thick) { run = 0; holds = false; continue; }
      run += b.x - a.x;
      holds ||= a.x <= middle && b.x >= middle;
      if (holds) longest = run;
    }
    if (longest < deepest) return 'uneven';
  }
  return [Math.min(...samples.map(({ parts }) => parts[0][0])), Math.max(...samples.map(({ parts }) => parts[0][1]))];
}

/** Why an opening cannot go where the wall has no single section. */
export const SECTION_REFUSAL: Readonly<Record<'uneven' | 'split', string>> = {
  uneven: 'The wall has a corner, leg or step here: move the opening to a straight stretch of the wall',
  split: 'Another part of this wall lies in line with the opening: move the opening clear of it',
};

/**
 * The host wall across `[from, to]` of its length, in the file's native unit.
 * The bounds of the body where it has no plan outline to read, such as a mesh;
 * null where it has no readable body at all.
 */
export function hostSection(host: Pick<HostAnchor, 'hostBounds' | 'hostOutlines' | 'lengthUnitScale'>, from: number, to: number): WallSection | null {
  const { hostBounds: bounds, hostOutlines } = host;
  if (!bounds) return null;
  const whole: Interval = [bounds.min[1], bounds.max[1]];
  const metre = toNativeLength(host, 1);
  const section = hostOutlines ? wallSectionAcross(hostOutlines, from, to, metre) : null;
  if (section === null || typeof section === 'string') return section ?? whole;
  // A plain wall gives exactly its bounds, without the rounding of the way there.
  return [0, 1].map((i) => (Math.abs(section[i] - whole[i]) <= NOISE * metre ? whole[i] : section[i])) as [number, number];
}
