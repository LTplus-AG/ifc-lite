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
import { polygonArea } from './polygon-2d.js';
import {
  clip, CORNER, depth, directions, FLUSH, growth, MAX_POINTS, mirrored, NOISE, profileOf, SAME,
  type Interval, type PlanRing, type Profile, type Stretch,
} from './wall-profile.js';

export { NOISE, type PlanRing } from './wall-profile.js';

/**
 * The wall across a stretch of its length: its extent in `y`, or why it has no
 * single one there. `uneven`: a corner, leg or step. `split`: a second part of
 * the wall in line with the stretch. `angled`: the whole wall runs at an angle
 * to its own placement frame.
 */
export type WallSection = readonly [number, number] | 'uneven' | 'split' | 'angled';

/** Minimum share of total ring-edge length running at one steep angle (> CORNER) to classify a wall as angled. */
const ANGLED_SHARE = 0.8;
const ANGLED_BAND = 0.1;

const angledCache = new WeakMap<readonly PlanRing[], boolean>();

/**
 * True when at least 80% of the wall's total plan-outline edge length runs in one
 * direction (modulo 180°) that lies more than 40° off the placement +X axis, the wall
 * as a whole is longer along that direction than across it, and no ring has a usable
 * straight stretch along X (edges within 40° of X exceeding 3 × ring thickness, where
 * thickness = 2 × area / perimeter).
 * Catches both diagonal walls (single-leaf or multi-leaf cavity) and 90°-turned walls,
 * while keeping short stubs, board-stack walls of side-by-side solids, L/T/C shapes
 * with a straight leg along X, and curves out.
 * Callers check this ahead of `MAX_POINTS` (2,000) so turned walls above the section
 * point budget still refuse new openings instead of falling back to bounding-box cuts.
 */
export function isAngledWall(rings: readonly PlanRing[]): boolean {
  const cached = angledCache.get(rings);
  if (cached !== undefined) return cached;
  let totalLen = 0, cos2 = 0, sin2 = 0, hasStraightLeg = false;
  const edges: Array<[len: number, theta: number]> = [];
  for (const ring of rings) {
    let ringPerim = 0, ringXLen = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const len = Math.hypot(dx, dy);
      if (!(len > 0)) continue;
      let theta = Math.atan2(dy, dx);
      if (theta < 0) theta += Math.PI;
      if (theta >= Math.PI) theta -= Math.PI;
      ringPerim += len;
      if (Math.min(theta, Math.PI - theta) <= CORNER) ringXLen += len;
      totalLen += len;
      cos2 += len * Math.cos(2 * theta);
      sin2 += len * Math.sin(2 * theta);
      edges.push([len, theta]);
    }
    if (ringPerim > 0) {
      const thickness = (2 * polygonArea(ring)) / ringPerim;
      if (ringXLen > 3 * thickness) {
        hasStraightLeg = true;
        break;
      }
    }
  }
  let result = false;
  if (!hasStraightLeg && totalLen > 0 && Math.hypot(cos2, sin2) > 1e-9 * totalLen) {
    const dominant = Math.atan2(sin2, cos2) / 2; // in (-pi/2, pi/2]
    const offX = Math.abs(dominant);
    if (offX > CORNER) {
      const domFold = dominant < 0 ? dominant + Math.PI : dominant;
      let aligned = 0;
      for (const [len, theta] of edges) {
        let diff = Math.abs(theta - domFold);
        if (diff > Math.PI / 2) diff = Math.PI - diff;
        if (diff <= ANGLED_BAND) aligned += len;
      }
      if (aligned / totalLen >= ANGLED_SHARE) {
        const ux = Math.cos(dominant), uy = Math.sin(dominant);
        let minAlong = Infinity, maxAlong = -Infinity, minAcross = Infinity, maxAcross = -Infinity;
        for (const ring of rings) {
          for (const [x, y] of ring) {
            const along = x * ux + y * uy;
            const across = -x * uy + y * ux;
            if (along < minAlong) minAlong = along;
            if (along > maxAlong) maxAlong = along;
            if (across < minAcross) minAcross = across;
            if (across > maxAcross) maxAcross = across;
          }
        }
        result = maxAlong - minAlong > maxAcross - minAcross;
      }
    }
  }
  angledCache.set(rings, result);
  return result;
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

/** Whether the wall jumps or turns a corner in these stretches of it, each with one part. */
function bends(here: readonly Stretch[], ends: Interval, metre: number): boolean {
  const tiny = NOISE * metre;
  // Between its ends the wall may bend a little, but not jump or turn a corner.
  let jumps = 0;
  for (let i = 1; i < here.length; i++) {
    const [before, after] = [here[i - 1], here[i]];
    if (after.x[0] < ends[0] || before.x[1] > ends[1]) continue;
    jumps += Math.max(...growth(before.parts[0].at[1], after.parts[0].at[0]));
    if (jumps > FLUSH * metre) return true;
  }
  const proper = here.filter(({ x }) => x[1] > ends[0] + tiny && x[0] < ends[1] - tiny);
  const turned = proper.map((stretch) => directions(stretch, metre)).filter((d) => d !== null);
  for (const face of [0, 1]) {
    const angles = turned.map((d) => d[face]);
    if (angles.some((angle) => Math.abs(angle) > CORNER)) return true;
    if (angles.length && Math.max(...angles) - Math.min(...angles) > CORNER) return true;
  }
  return false;
}

/** The wall across `[from, to]` alone. */
function sectionOver({ stretches, ends }: Profile, from: number, to: number, metre: number): WallSection | null {
  const tiny = NOISE * metre;
  const here = stretches.map((stretch) => clip(stretch, from, to, tiny)).filter((stretch) => stretch !== null);
  if (here.length === 0) return null;
  if (here.some(({ parts }) => parts.length > 1)) return 'split';

  const sections = here.flatMap(({ parts }) => parts[0].at);
  const faces = [0, 1].map((i) => sections.map((section) => section[i])), low = Math.min(...faces[0]), high = Math.max(...faces[1]);
  if ((Math.max(...faces[0]) - low > FLUSH * metre || high - Math.min(...faces[1]) > FLUSH * metre) && bends(here, ends, metre)) return 'uneven';

  // A thicker piece of the wall takes an opening; a leg, deeper than it is long, does not.
  const deepest = Math.max(...sections.map(depth)), least = deepest * SAME - tiny;
  const places = here.flatMap(({ x, parts: [part] }) => x.filter((_, i) => depth(part.at[i]) >= deepest - tiny));
  const back = mirrored(stretches);
  const run = Math.max(...places.map((at) => runTo(stretches, at, least, tiny) + runTo(back, -at, least, tiny)));
  const length = stretches.reduce((sum, { x }) => sum + x[1] - x[0], 0);
  if (run < deepest - tiny && length - run > run + tiny) return 'uneven';

  return [low, high];
}

/** The wall across `[from, to]` of its length, or null when the outlines say nothing about it. */
export function wallSectionAcross(rings: readonly PlanRing[], from: number, to: number, metre: number): WallSection | null {
  const points = rings.reduce((sum, ring) => sum + ring.length, 0);
  if (points === 0 || points > MAX_POINTS || !(to > from)) return null;
  const profile = profileOf(rings, metre);
  if (!profile) return null;
  const { stretches, ends: [whole, wholeTo] } = profile;
  if (isAngledWall(rings)) return 'angled';
  const tiny = NOISE * metre;
  const first = stretches[0]?.x[0] ?? 0, last = stretches.at(-1)?.x[1] ?? 0;
  if (to > first && from < last) {
    if (profile.whole) return profile.whole;
    // Over a mitre, or where layers are still to begin, the wall is as deep as where it is whole. A wall that is a wedge never is.
    const until = from < whole - tiny && whole < last - tiny ? Math.max(to, whole) : to;
    const since = to > wholeTo + tiny && wholeTo > first + tiny ? Math.min(from, wholeTo) : from;
    const section = since < from || until > to ? sectionOver(profile, since, until, metre) : null;
    // What stands in the way beyond the opening is no reason to refuse it.
    if (Array.isArray(section)) return section;
  }
  return sectionOver(profile, from, to, metre);
}

export type SectionRefusal = 'uneven' | 'split' | 'angled' | 'shallow';

/** Why an opening cannot go to a place in its wall. */
export const SECTION_REFUSAL: Readonly<Record<SectionRefusal, string>> = {
  uneven: 'The wall has a corner, leg or step here: move the opening to a straight stretch of the wall',
  split: 'Another part of this wall lies in line with the opening: move the opening clear of it',
  angled: 'This wall runs at an angle to its own placement frame, so an opening cannot be aligned with it',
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
