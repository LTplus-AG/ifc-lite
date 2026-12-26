/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A wall as its plan outlines show it (#15251), one ring per extruded solid, in
 * the wall's own frame: `x` along, `y` across. Lengths are in any one unit;
 * `metre` says how many of it a metre is.
 */

export type PlanRing = ReadonlyArray<readonly [number, number]>;

export type Interval = readonly [number, number];
/** A part of the wall over one stretch: its faces run straight from `at[0]` to `at[1]`. */
export interface Part {
  readonly at: readonly [Interval, Interval];
  /** The air between its layers at both ends, such as a cavity. */
  readonly air: Interval;
}
export interface Stretch { readonly x: Interval; readonly parts: readonly Part[] }
/** The whole wall along its length, and how far in its two ends reach. `whole`: how deep it is if it is an ordinary wall. */
export interface Profile { readonly stretches: readonly Stretch[]; readonly ends: Interval; readonly whole: Interval | null }

/** Shorter stretches between two outline points are drawing noise, metres. The limits below include it, so that a size
 * exactly on a limit is judged alike in every unit. */
export const NOISE = 1e-6;
/** Solids this close across the wall are its layers, with or without a cavity, metres. */
const MAX_CAVITY = 0.5 + NOISE;
/** A face that moves by more than this at one point of the length is a step, metres. */
export const STEP = 1e-3 + NOISE;
/** A gap in the wall over no more of its length than this is an overhang at an edge, not a gap, metres. */
const SLIVER = 5e-3 + NOISE;
/** A face that turns by more than this over the opening goes round a corner, and one this far off the wall's length is a leg at an angle. */
export const CORNER = (40 * Math.PI) / 180;
/** The layers of a wall may end one after another, this far from its end and by this much, metres. */
const END = 0.5 + NOISE, LAYERS = 0.3 + NOISE;
/** A solid deeper than this that starts later than the wall is no leaf of it but a pilaster or a step, metres. */
const LEAF = 0.5 + NOISE;
/** A face may be this uneven, such as at a shallow notch: an opening as deep as its highest point is no other one, metres. */
export const FLUSH = 0.01 + NOISE;
/** This close to the end of a solid its shape does not count: rebates, grooves, and finishes that go round the end, metres. */
const REBATE = 0.15 + NOISE;
/** What is this much thinner than the wall at the opening is not the same piece of wall. */
export const SAME = 0.75;
/** A mitre is at most this many times as long as the wall is deep; one without a sharp point at most so long, metres. */
const MITRE = 4, BLUNT = 1;
/** Outlines of more points than this, or that cross each other more often, are left to the bounds. */
export const MAX_POINTS = 2000;
const MAX_CROSSINGS = 200;

export const depth = ([lo, hi]: Interval): number => hi - lo;
const rangeOf = (values: readonly number[]): Interval => [Math.min(...values), Math.max(...values)];
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const cross = ({ at: [a, b] }: Part, t: number): Interval => [mix(a[0], b[0], t), mix(a[1], b[1], t)];

/** The wall between two neighbouring outline points, where all outlines run straight; or the point between
 * them where two of its pieces cross, or come too far apart, or close enough, to be one part. */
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
  const tiny = NOISE * metre;
  /** Where between the ends something that is `a` at one and `b` at the other is 0, if it changes sign there. */
  const zero = (a: number, b: number): number | null => {
    if (Math.min(Math.abs(a), Math.abs(b)) <= tiny || a > 0 === b > 0) return null;
    const x = mix(from, to, a / (a - b));
    return Math.min(x - from, to - x) > tiny ? x : null;
  };
  // `ids`: the solids in the part. `beyond`: those of them that have air after them.
  const parts: { at: [Interval, Interval]; air: [number, number]; ids: Set<number>; beyond: Set<number> }[] = [];
  for (const { id, at } of pieces) {
    const last = parts.at(-1);
    if (last) {
      // One solid is not its own layer: a gap in it is a gap in the wall, whatever else lies there.
      const [near, far] = [0, 1].map((i) => at[i][0] - last.at[i][1]);
      const step = STEP * metre, limit = last.ids.has(id) ? step : MAX_CAVITY * metre;
      const apart = zero(near - step, far - step) ?? zero(near - limit, far - limit);
      if (apart !== null) return apart;
      const gap = (near + far) / 2;
      if (gap <= limit && !last.beyond.has(id)) {
        // The faces of the part are straight only where the same piece makes them all along.
        const turn = zero(at[0][0] - last.at[0][0], at[1][0] - last.at[1][0]) ?? zero(at[0][1] - last.at[0][1], at[1][1] - last.at[1][1]);
        if (turn !== null) return turn;
        if (gap > step) for (const other of last.ids) last.beyond.add(other);
        last.ids.add(id);
        last.air = [last.air[0] + Math.max(0, near), last.air[1] + Math.max(0, far)];
        const both = (i: 0 | 1): Interval => [Math.min(last.at[i][0], at[i][0]), Math.max(last.at[i][1], at[i][1])];
        last.at = [both(0), both(1)];
        continue;
      }
    }
    parts.push({ at, air: [0, 0], ids: new Set([id]), beyond: new Set() });
  }
  return parts.map((part) => ({ at: part.at, air: part.air }));
}

/** The faces' largest move away from the wall between two cross-sections: [growth, shrinkage]. */
export function growth(a: Interval, b: Interval): Interval {
  const moves = [a[0] - b[0], b[1] - a[1]];
  return [Math.max(0, ...moves), Math.max(0, ...moves.map((m) => -m))];
}

/** The directions of the two faces, or null for a sliver too short to have one. */
export function directions({ x, parts: [{ at: [a, b] }] }: Stretch, metre: number): Interval | null {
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
  let base: Interval = [0, 0], hollow = 0; // the wall that layers are added to, and the air in it
  /** Whether layers, not counting the `air` between them, may have made `base` into `to` by now. */
  const layers = (to: Interval, air: number, x: number) => near(x)
    && Math.max(0, base[0] - to[0]) + Math.max(0, to[1] - base[1]) - Math.max(0, air - hollow) <= LAYERS * metre;
  for (const stretch of stretches) {
    if (stretch.parts.length !== 1) break;
    const { at: [from, to], air } = stretch.parts[0];
    if (before) {
      const [out, back] = growth(before, from);
      if (back > step || (out > step && !layers(from, air[0], stretch.x[0]))) break;
      if (out > step) end = stretch.x[0] + 2 * NOISE * metre;
    } else [base, hollow] = [from, air[0]];
    const [out, back] = growth(from, to);
    if (back > Math.max(step, out / 20)) break; // the other face of a mitred wall may taper a little
    if (out > step) {
      const heading = directions(stretch, metre);
      // A point or a thin layer at the very tip does not change where the mitre starts.
      if (!mitre && end === first && depth(from) <= step && near(stretch.x[0])) mitre = heading;
      const onMitre = mitre !== null && heading !== null && (!before || widens || near(stretch.x[0]))
        && heading.every((d, i) => Math.abs(d - mitre![i]) < 0.1);
      if (onMitre) [base, hollow] = [to, air[1]];
      else if (!layers(to, air[1], stretch.x[1])) break;
      end = stretch.x[1];
    }
    widens = out > step;
    before = to;
  }
  return end;
}

export const mirrored = (stretches: readonly Stretch[]): Stretch[] => stretches
  .map(({ x, parts }): Stretch => ({ x: [-x[1], -x[0]], parts: parts.map(({ at, air }) => ({ at: [at[1], at[0]], air: [air[1], air[0]] })) })).reverse();

/** The wall between each two outline points, or null for outlines that cross each other beyond reason. */
function stretchesOf(rings: readonly PlanRing[], metre: number): Stretch[] | null {
  const edges = rings.flatMap((ring, id) => ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length];
    return a[0] < b[0] ? [id, a[0], a[1], b[0], b[1]] as const : [id, b[0], b[1], a[0], a[1]] as const;
  })).filter(([, ax, , bx]) => bx > ax);
  const xs = rings.flatMap((ring) => ring.map(([x]) => x)).sort((a, b) => b - a);
  const stretches: Stretch[] = [];
  const open = xs.slice(1).map((x, i): Interval => [x, xs[i]]); // still to read, the next one last
  for (let divided = 0; open.length > 0;) {
    const x = open.pop()!;
    if (x[1] - x[0] <= NOISE * metre) continue; // points this close count as one
    const parts = partsOver(edges, x, metre);
    if (typeof parts === 'number') {
      if (++divided > MAX_CROSSINGS) return null;
      open.push([parts, x[1]], [x[0], parts]);
    } else if (parts.length) stretches.push({ x, parts });
  }
  for (let i = 0, next = 0; i < stretches.length; i = Math.max(next, i + 1)) {
    for (next = i; next < stretches.length && stretches[next].parts.length > 1; next++);
    if (next === i || stretches[next - 1].x[1] - stretches[i].x[0] > SLIVER * metre) continue;
    for (let j = i; j < next; j++) {
      const { x, parts } = stretches[j];
      const hull = (k: 0 | 1): Interval => [Math.min(...parts.map(({ at }) => at[k][0])), Math.max(...parts.map(({ at }) => at[k][1]))];
      stretches[j] = { x, parts: [{ at: [hull(0), hull(1)], air: [0, 0] }] };
    }
  }
  return stretches;
}

/** Whether a solid of depth `y` ends in these stretches, up to its section `whole`, as a wall does: cut off, rebated or mitred, not in a leg, a step or a long wedge. */
function endsPlainly(stretches: readonly Stretch[], whole: Interval, y: Interval, flush: number, metre: number): boolean {
  if (stretches.length === 0) return true;
  const start = stretches[0].x[0], length = stretches[stretches.length - 1].x[1] - start;
  if (length <= REBATE * metre) return true;
  const tip = stretches[0].parts[0].at[0];
  if (length > MITRE * depth(y) || (depth(tip) > flush && length > BLUNT * metre)) return false;
  return stretches.every(({ x, parts }, k) => {
    if (parts.length > 1) return false;
    const next = stretches[k + 1]?.parts[0].at[0] ?? whole;
    return x[1] - start <= REBATE * metre || Math.max(...growth(parts[0].at[1], next)) <= flush;
  }) && stretches.every(({ x, parts }) => parts[0].at.every(([lo, hi], i) => {
    const t = (x[i] - start) / length;
    return lo <= mix(tip[0], y[0], t) + flush && hi >= mix(tip[1], y[1], t) - flush;
  }));
}

/** A layer of an ordinary wall, and where its lower and upper face end, at the left and right. */
interface Layer { readonly x: Interval; readonly y: Interval; readonly faces: readonly [Interval, Interval] }

/** The extent of a solid that is as deep all along as a plain or mitred wall is, or null for any other. */
function straight(ring: PlanRing, metre: number): Layer | null {
  const stretches = stretchesOf([ring], metre);
  if (!stretches?.length) return null;
  const y = rangeOf(ring.map((p) => p[1])), flush = Math.max(STEP * metre, Math.min(FLUSH * metre, depth(y) / 4));
  const whole = stretches.map(({ parts }) => parts.length === 1 && parts[0].at.every(([lo, hi]) => lo <= y[0] + flush && hi >= y[1] - flush));
  const first = whole.indexOf(true), last = whole.lastIndexOf(true);
  if (first < 0 || whole.slice(first, last).includes(false)) return null;
  if (!endsPlainly(stretches.slice(0, first), stretches[first].parts[0].at[0], y, flush, metre)) return null;
  if (!endsPlainly(mirrored(stretches.slice(last + 1)), stretches[last].parts[0].at[1], y, flush, metre)) return null;
  const [low, high] = y.map((face) => rangeOf(ring.filter((p) => Math.abs(p[1] - face) <= depth(y) / 4).map(([x]) => x)));
  return { x: [stretches[0].x[0], stretches[stretches.length - 1].x[1]], y, faces: [low, high] };
}

/**
 * Whether the layers of a wall as long as `length` end together at its left (0) or right (1): on one line, straight
 * across it or a mitre through all of them. Some may end a little earlier, if they are no thicker than a leaf and run
 * along most of the wall.
 */
function endTogether(layers: readonly Layer[], length: number, side: 0 | 1, metre: number): boolean {
  const inward = side === 0 ? 1 : -1, end = END * metre;
  const slants = layers.map(({ y, faces: [low, high] }) => (high[side] - low[side]) / depth(y));
  /** How far in each layer ends, measured from the line: at the face where that is less, and where it is more. */
  const from = (slant: number): Interval[] => {
    const ends = layers.map(({ y, faces }) => rangeOf([0, 1].map((i) => inward * (faces[i][side] - slant * y[i]))));
    const first = Math.min(...ends.map(([near]) => near));
    return ends.map(([near, far]) => [near - first, far - first]);
  };
  const late = from(0).map(([near]) => near > end);
  return [...new Set([0, ...slants])].some((slant) => {
    // It takes a layer at the very end and each one further in to show that a mitre goes on through them.
    const along = slants.map((own) => Math.abs(own - slant) <= Math.abs(slant) / 5);
    if (late.includes(true) && (late.some((is, i) => is && !along[i]) || !late.some((is, i) => !is && along[i]))) return false;
    return from(slant).every(([near, far], i) => far <= end
      && (near <= REBATE * metre || (depth(layers[i].y) <= LEAF * metre && depth(layers[i].x) >= length / 2 - NOISE * metre)));
  });
}

/**
 * How deep an ordinary wall is: straight layers, one or more, with or without
 * cavities, that all run from about one end of it to the other. It is that deep
 * everywhere, so an opening in it is as deep as its bounds wherever it goes.
 * Null for a wall of any other shape.
 */
function ordinary(rings: readonly PlanRing[], metre: number): Interval | null {
  const layers: Layer[] = [];
  for (const ring of rings) {
    const layer = straight(ring, metre);
    if (!layer) return null;
    layers.push(layer);
  }
  if (layers.length === 0) return null;
  const x = rangeOf(layers.flatMap((l) => l.x)), y = rangeOf(layers.flatMap((l) => l.y));
  if (layers.length === 1) return y;
  const tiny = NOISE * metre;
  if (layers.some((layer) => depth(layer.x) < depth(layer.y))) return null;
  if (!endTogether(layers, depth(x), 0, metre) || !endTogether(layers, depth(x), 1, metre)) return null;
  // Wherever they begin and end, no two of them may be further apart than a cavity.
  layers.sort((p, q) => p.y[0] - q.y[0]);
  const marks = layers.flatMap((layer) => layer.x).sort((p, q) => p - q);
  for (let i = 1; i < marks.length; i++) {
    if (marks[i] - marks[i - 1] <= tiny) continue;
    const middle = (marks[i - 1] + marks[i]) / 2;
    let top: number | null = null;
    for (const layer of layers) {
      if (layer.x[0] > middle || layer.x[1] < middle) continue;
      if (top !== null && layer.y[0] - top > MAX_CAVITY * metre) return null;
      top = Math.max(top ?? layer.y[1], layer.y[1]);
    }
  }
  return y;
}

function readProfile(rings: readonly PlanRing[], metre: number): Profile | null {
  const stretches = stretchesOf(rings, metre);
  if (!stretches) return null;
  return { stretches, ends: [endOfWall(stretches, metre), -endOfWall(mirrored(stretches), metre)], whole: ordinary(rings, metre) };
}

/** A wall is read once and then asked on every pointer move. */
const profiles = new WeakMap<readonly PlanRing[], { metre: number; profile: Profile | null }>();
export function profileOf(rings: readonly PlanRing[], metre: number): Profile | null {
  const known = profiles.get(rings);
  if (known?.metre === metre) return known.profile;
  const profile = readProfile(rings, metre);
  profiles.set(rings, { metre, profile });
  return profile;
}

/** `stretch` between `from` and `to` only, or null when nothing of it is left. */
export function clip({ x, parts }: Stretch, from: number, to: number, tiny: number): Stretch | null {
  const lo = Math.max(x[0], from), hi = Math.min(x[1], to);
  if (hi - lo <= tiny) return null;
  const t = [lo, hi].map((v) => (v - x[0]) / (x[1] - x[0]));
  return { x: [lo, hi], parts: parts.map((part) => ({ at: [cross(part, t[0]), cross(part, t[1])], air: [mix(...part.air, t[0]), mix(...part.air, t[1])] })) };
}

