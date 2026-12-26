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
/** A part of the wall over one stretch: its faces run straight from `at[0]` to `at[1]`. */
interface Part { readonly at: readonly [Interval, Interval] }
interface Stretch { readonly x: Interval; readonly parts: readonly Part[] }
/** The whole wall along its length, and how far in its two ends reach. */
interface Profile { readonly stretches: readonly Stretch[]; readonly ends: Interval }

/** Shorter stretches between two outline points are drawing noise, metres. The limits below include it, so that a size
 * exactly on a limit is judged alike in every unit. */
export const NOISE = 1e-6;
/** Solids this close across the wall are its layers, with or without a cavity, metres. */
const MAX_CAVITY = 0.5 + NOISE;
/** A face that moves by more than this at one point of the length is a step, metres. */
const STEP = 1e-3 + NOISE;
/** A gap in the wall over no more of its length than this is an overhang at an edge, not a gap, metres. */
const SLIVER = 5e-3 + NOISE;
/** A face that turns by more than this over the opening goes round a corner, and one this far off the wall's length is a leg at an angle. */
const CORNER = (40 * Math.PI) / 180;
/** The layers of a wall may end one after another, this far from its end and by this much, metres. */
const END = 0.5 + NOISE, LAYERS = 0.3 + NOISE;
/** What is this much thinner than the wall at the opening is not the same piece of wall. */
const SAME = 0.75;
/** More outline points than this are left to the bounds. */
const MAX_POINTS = 2000;

const depth = ([lo, hi]: Interval): number => hi - lo;
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const cross = ({ at: [a, b] }: Part, t: number): Interval => [mix(a[0], b[0], t), mix(a[1], b[1], t)];

/** The wall between two neighbouring outline points, where all outlines run straight; or the point between
 * them where two of its pieces come too far apart, or close enough, to be one part. */
function partsOver(edges: readonly (readonly [id: number, ax: number, ay: number, bx: number, by: number])[], [from, to]: Interval, metre: number): Part[] | number {
  const middle = (from + to) / 2;
  const faces = new Map<number, Interval[]>();
  for (const [id, ax, ay, bx, by] of edges) {
    if (ax > middle || bx < middle) continue;
    const y = (x: number) => mix(ay, by, Math.min(1, Math.max(0, (x - ax) / (bx - ax))));
    const face: Interval = [y(from), y(to)];
    const own = faces.get(id);
    if (own) own.push(face); else faces.set(id, [face]);
  }
  const pieces = [...faces].flatMap(([id, own]) => {
    own.sort((p, q) => p[0] + p[1] - q[0] - q[1]);
    return Array.from({ length: own.length >> 1 }, (_, i) => {
      const [lo, hi] = [own[2 * i], own[2 * i + 1]];
      return { id, at: [[lo[0], hi[0]], [lo[1], hi[1]]] as [Interval, Interval] };
    });
  }).sort((p, q) => p.at[0][0] + p.at[1][0] - q.at[0][0] - q.at[1][0]);
  const parts: { id: number; at: [Interval, Interval] }[] = [];
  for (const { id, at } of pieces) {
    const last = parts.at(-1);
    const gaps = [0, 1].map((i) => (last ? at[i][0] - last.at[i][1] : Infinity));
    const limit = (last && id === last.id ? STEP : MAX_CAVITY) * metre;
    if (last && (gaps[0] <= limit) !== (gaps[1] <= limit)) {
      const x = mix(from, to, (limit - gaps[0]) / (gaps[1] - gaps[0]));
      if (Math.min(x - from, to - x) > NOISE * metre) return x;
    }
    if (last && (gaps[0] + gaps[1]) / 2 <= limit) {
      if (at[0][1] + at[1][1] > last.at[0][1] + last.at[1][1]) last.id = id;
      const both = (i: 0 | 1): Interval => [Math.min(last.at[i][0], at[i][0]), Math.max(last.at[i][1], at[i][1])];
      last.at = [both(0), both(1)];
    } else parts.push({ id, at });
  }
  return parts;
}

/** The faces' largest move away from the wall between two cross-sections: [growth, shrinkage]. */
function growth(a: Interval, b: Interval): Interval {
  const moves = [a[0] - b[0], b[1] - a[1]];
  return [Math.max(0, ...moves), Math.max(0, ...moves.map((m) => -m))];
}

/** The directions of the two faces, or null for a sliver too short to have one. */
function directions({ x, parts: [{ at: [a, b] }] }: Stretch, metre: number): Interval | null {
  const length = x[1] - x[0], moves = [b[0] - a[0], b[1] - a[1]];
  if (length <= STEP * metre && moves.every((m) => Math.abs(m) <= STEP * metre)) return null;
  return [Math.atan2(moves[0], length), Math.atan2(moves[1], length)];
}

/**
 * How far in from its first point the end of the wall reaches: over a mitre, and
 * over layers that end one after another. From there on it is the wall proper.
 * A step taken for the end of a layer lies before the returned point, any other not.
 */
function endOfWall(stretches: readonly Stretch[], metre: number): number {
  const first = stretches[0]?.x[0] ?? 0, step = STEP * metre;
  const near = (x: number) => x - first <= END * metre;
  let end = first, widens = false, before: Interval | null = null;
  let mitre: Interval | null = null; // the directions of the two faces along it
  let base: Interval = [0, 0]; // the wall that layers are added to
  /** Whether layers may have made `base` into `to` by now. */
  const layers = (to: Interval, x: number) => near(x)
    && Math.max(0, base[0] - to[0]) + Math.max(0, to[1] - base[1]) <= LAYERS * metre;
  for (const stretch of stretches) {
    if (stretch.parts.length !== 1) break;
    const [from, to] = stretch.parts[0].at;
    if (before) {
      const [out, back] = growth(before, from);
      if (back > step || (out > step && !layers(from, stretch.x[0]))) break;
      if (out > step) end = stretch.x[0] + 2 * NOISE * metre;
    } else base = from;
    const [out, back] = growth(from, to);
    if (back > Math.max(step, out / 20)) break; // the other face of a mitred wall may taper a little
    if (out > step) {
      const heading = directions(stretch, metre);
      // A point or a thin layer at the very tip does not change where the mitre starts.
      if (!mitre && end === first && depth(from) <= step && near(stretch.x[0])) mitre = heading;
      const onMitre = mitre !== null && heading !== null && (!before || widens || near(stretch.x[0]))
        && heading.every((d, i) => Math.abs(d - mitre![i]) < 0.1);
      if (onMitre) base = to;
      else if (!layers(to, stretch.x[1])) break;
      end = stretch.x[1];
    }
    widens = out > step;
    before = to;
  }
  return end;
}

const mirrored = (stretches: readonly Stretch[]): Stretch[] => stretches
  .map(({ x, parts }): Stretch => ({ x: [-x[1], -x[0]], parts: parts.map(({ at }) => ({ at: [at[1], at[0]] })) })).reverse();

function readProfile(rings: readonly PlanRing[], metre: number): Profile {
  const tiny = NOISE * metre;
  const edges = rings.flatMap((ring, id) => ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length];
    return a[0] < b[0] ? [id, a[0], a[1], b[0], b[1]] as const : [id, b[0], b[1], a[0], a[1]] as const;
  })).filter(([, ax, , bx]) => bx > ax);
  const xs = rings.flatMap((ring) => ring.map(([x]) => x)).sort((a, b) => a - b);
  const stretches: Stretch[] = [];
  const read = (x: Interval): void => {
    if (x[1] - x[0] <= tiny) return; // points this close count as one
    const parts = partsOver(edges, x, metre);
    if (typeof parts === 'number') { read([x[0], parts]); read([parts, x[1]]); } else if (parts.length) stretches.push({ x, parts });
  };
  for (let i = 1; i < xs.length; i++) read([xs[i - 1], xs[i]]);
  for (let i = 0, next = 0; i < stretches.length; i = Math.max(next, i + 1)) {
    for (next = i; next < stretches.length && stretches[next].parts.length > 1; next++);
    if (next === i || stretches[next - 1].x[1] - stretches[i].x[0] > SLIVER * metre) continue;
    for (let j = i; j < next; j++) {
      const { x, parts } = stretches[j];
      const hull = (k: 0 | 1): Interval => [Math.min(...parts.map(({ at }) => at[k][0])), Math.max(...parts.map(({ at }) => at[k][1]))];
      stretches[j] = { x, parts: [{ at: [hull(0), hull(1)] }] };
    }
  }
  return { stretches, ends: [endOfWall(stretches, metre), -endOfWall(mirrored(stretches), metre)] };
}

/** A wall is read once and then asked on every pointer move. */
const profiles = new WeakMap<readonly PlanRing[], { metre: number; profile: Profile }>();
function profileOf(rings: readonly PlanRing[], metre: number): Profile {
  const known = profiles.get(rings);
  if (known?.metre === metre) return known.profile;
  const profile = readProfile(rings, metre);
  profiles.set(rings, { metre, profile });
  return profile;
}

/** `stretch` between `from` and `to` only, or null when nothing of it is left. */
function clip({ x, parts }: Stretch, from: number, to: number, tiny: number): Stretch | null {
  const lo = Math.max(x[0], from), hi = Math.min(x[1], to);
  if (hi - lo <= tiny) return null;
  const t = [lo, hi].map((v) => (v - x[0]) / (x[1] - x[0]));
  return { x: [lo, hi], parts: parts.map((part) => ({ at: [cross(part, t[0]), cross(part, t[1])] })) };
}

/** How far the wall goes on to the right of `x` without getting thinner than `least`. */
function runTo(stretches: readonly Stretch[], x: number, least: number, tiny: number): number {
  let run = 0;
  for (const whole of stretches) {
    const stretch = clip(whole, x, Infinity, tiny);
    if (!stretch) continue;
    const [a, b] = [0, 1].map((i) => Math.max(...stretch.parts.map(({ at }) => depth(at[i]))));
    const length = stretch.x[1] - stretch.x[0];
    if (a < least) break;
    if (b < least) return run + length * ((a - least) / (a - b));
    run += length;
  }
  return run;
}

/** The wall across `[from, to]` alone. */
function sectionOver({ stretches, ends }: Profile, from: number, to: number, metre: number): WallSection | null {
  const tiny = NOISE * metre;
  const here = stretches.map((stretch) => clip(stretch, from, to, tiny)).filter((stretch) => stretch !== null);
  if (here.length === 0) return null;
  if (here.some(({ parts }) => parts.length > 1)) return 'split';

  // Between its ends the wall may bend a little, but not jump or turn a corner.
  for (let i = 1; i < here.length; i++) {
    const [before, after] = [here[i - 1], here[i]];
    if (after.x[0] < ends[0] || before.x[1] > ends[1]) continue;
    if (Math.max(...growth(before.parts[0].at[1], after.parts[0].at[0])) > STEP * metre) return 'uneven';
  }
  const proper = here.filter(({ x }) => x[1] > ends[0] + tiny && x[0] < ends[1] - tiny);
  const turned = proper.map((stretch) => directions(stretch, metre)).filter((d) => d !== null);
  for (const face of [0, 1]) {
    const angles = turned.map((d) => d[face]);
    if (angles.some((angle) => Math.abs(angle) > CORNER)) return 'uneven';
    if (angles.length && Math.max(...angles) - Math.min(...angles) > CORNER) return 'uneven';
  }

  // A thicker piece of the wall takes an opening; a leg, deeper than it is long, does not.
  let deepest = 0, at = from;
  for (const { x, parts: [part] } of here) for (const i of [0, 1]) if (depth(part.at[i]) > deepest) { deepest = depth(part.at[i]); at = x[i]; }
  const least = deepest * SAME - tiny;
  const run = runTo(stretches, at, least, tiny) + runTo(mirrored(stretches), -at, least, tiny);
  const length = stretches.reduce((sum, { x }) => sum + x[1] - x[0], 0);
  if (run < deepest - tiny && length - run > run) return 'uneven';

  const sections = here.flatMap(({ parts }) => parts[0].at);
  return [Math.min(...sections.map(([lo]) => lo)), Math.max(...sections.map(([, hi]) => hi))];
}

/** The wall across `[from, to]` of its length, or null when the outlines say nothing about it. */
export function wallSectionAcross(rings: readonly PlanRing[], from: number, to: number, metre: number): WallSection | null {
  const points = rings.reduce((sum, ring) => sum + ring.length, 0);
  if (points === 0 || points > MAX_POINTS || !(to > from)) return null;
  const profile = profileOf(rings, metre), { stretches, ends: [whole, wholeTo] } = profile;
  const tiny = NOISE * metre;
  const first = stretches[0]?.x[0] ?? 0, last = stretches.at(-1)?.x[1] ?? 0;
  if (to > first && from < last) {
    // Over a mitre, or where layers are still to begin, the wall is as deep as where it is whole. A wall that is a wedge never is.
    const until = from < whole - tiny && whole < last - tiny ? Math.max(to, whole) : to;
    const since = to > wholeTo + tiny && wholeTo > first + tiny ? Math.min(from, wholeTo) : from;
    const section = since < from || until > to ? sectionOver(profile, since, until, metre) : null;
    // What stands in the way beyond the opening is no reason to refuse it.
    if (Array.isArray(section)) return section;
  }
  return sectionOver(profile, from, to, metre);
}

export type SectionRefusal = 'uneven' | 'split' | 'shallow';

/** Why an opening cannot go to a place in its wall. */
export const SECTION_REFUSAL: Readonly<Record<SectionRefusal, string>> = {
  uneven: 'The wall has a corner, leg or step here: move the opening to a straight stretch of the wall',
  split: 'Another part of this wall lies in line with the opening: move the opening clear of it',
  shallow: 'The opening does not cut through the wall there, because the wall is thicker or curved: place a new one there instead',
};

/** Why a cut from `cut[0]` to `cut[1]` across the wall does not open this section cleanly, or null when it does. */
export function cutRefusal(section: WallSection, cut: Interval, metre: number): SectionRefusal | null {
  if (typeof section === 'string') return section;
  return cut[0] <= section[0] + NOISE * metre && cut[1] >= section[1] - NOISE * metre ? null : 'shallow';
}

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
