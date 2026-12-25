/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Even-odd triangulation of a flat ring set (issue #2516).
 *
 * Two consumers hand us the same shape of input — a bag of closed 2D rings in
 * the (x, z) plane with no promised winding and no promised order:
 *
 *   - section cut caps (`buildCapFillGeometry`), where the rings are a cut
 *     polygon's outer boundary plus the openings/voids the plane sliced
 *     through;
 *   - `IfcAnnotationFillArea` (`SymbolicFillPipeline`), where the rings are the
 *     annotation's outer bound plus its inner bounds.
 *
 * Both used to assume "ring 0 is the outer boundary, everything else is a hole"
 * and then bridge the holes in and ear-clip. That produced a *near-empty* cap
 * wherever a profile had a hole: the bridge duplicates two vertices, and the
 * old ear test treated any vertex lying ON a candidate ear (including those
 * duplicates) as obstructing it, so almost no ear was ever clipped. A 4x4
 * square with a 2x2 hole came out at area 2 instead of 12.
 *
 * The fix here is deliberately NOT "reverse the hole's winding" — with the
 * hole merely added rather than subtracted the same case comes out at 20. What
 * is actually needed is the even-odd rule:
 *
 *   1. Nest the rings: a ring's depth is the number of other rings that
 *      contain it. Even depth = filled boundary, odd depth = hole. That is what
 *      makes a hole-inside-a-hole (an island) come back as solid rather than as
 *      another void.
 *   2. Group each even-depth ring with its immediate children.
 *   3. Bridge each group's holes into its boundary and ear-clip, with an ear
 *      test that (a) only lets REFLEX vertices obstruct an ear and (b) ignores
 *      vertices coincident with the ear's own corners, which is exactly the
 *      bridge duplicate that used to deadlock the clipper.
 *
 * Most cut faces have a handful of corners, but a curved wall or slab can have
 * hundreds, so ear clipping must not rescan the whole ring for every ear.
 */

import { chooseBridgeAnchor } from './fill-bridge-anchor.js';
import { earClipSmall } from './fill-ear-clip-small.js';
import { earClipExact } from './fill-ear-clip.js';
import {
  AABB_MIN_SPAN,
  AABB_PAD_REL,
  isSafeCoord,
  pointOnSegment,
  type Pt,
} from './fill-predicates.js';

/** Corner count from which the indexed ear clipper pays for its set-up. */
const SMALL_RING_THRESHOLD = 12;

// Re-exported so consumers keep importing `Pt` alongside the triangulator they
// already import; it is DEFINED in `fill-predicates.ts`, the leaf module, so
// the dependency graph runs one way.
export type { Pt };

/**
 * Shoelace area of a ring in the (x, z) plane. Positive = counter-clockwise.
 * Winding normalisation is built on this, and tests use it to state the
 * analytic area a ring set must triangulate to.
 */
export function signedRingArea(ring: readonly Pt[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    a += p.x * q.z - q.x * p.z;
  }
  return a / 2;
}

/** Crossing-number point-in-polygon. Points exactly on the ring are undefined
 *  here — callers screen those out with {@link pointOnRing} first. */
function pointInRing(p: Pt, ring: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (
      a.z > p.z !== b.z > p.z &&
      p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

interface RingAabb {
  minX: number; maxX: number; minZ: number; maxZ: number; pad: number; aabbSafe: boolean;
}

function computeRingAabb(ring: readonly Pt[]): RingAabb {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  let aabbSafe = true;
  for (let i = 0; i < ring.length; i++) {
    const x = ring[i].x, z = ring[i].z;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    if (!isSafeCoord(x, z)) aabbSafe = false;
  }
  const span = (maxX - minX) + (maxZ - minZ);
  return { minX, maxX, minZ, maxZ, pad: AABB_PAD_REL * span, aabbSafe: aabbSafe && span >= AABB_MIN_SPAN };
}

/** True when `p` lies on one of the ring's edges, endpoints included. */
function pointOnRing(p: Pt, ring: readonly Pt[], aabbSafe: boolean): boolean {
  const px = p.x, pz = p.z;
  const checkAabb = aabbSafe && isSafeCoord(px, pz);
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if (checkAabb) {
      const minX = a.x < b.x ? a.x : b.x, maxX = a.x > b.x ? a.x : b.x;
      const minZ = a.z < b.z ? a.z : b.z, maxZ = a.z > b.z ? a.z : b.z;
      const span = (maxX - minX) + (maxZ - minZ);
      if (span >= AABB_MIN_SPAN) {
        const pad = AABB_PAD_REL * span;
        if (px < minX - pad || px > maxX + pad || pz < minZ - pad || pz > maxZ + pad) continue;
      } else if (span === 0 && (px !== a.x || pz !== a.z)) {
        continue;
      }
    }
    if (pointOnSegment(p, a, b, true)) return true;
  }
  return false;
}

/**
 * True when `inner` sits inside `outer`. Well-formed IFC bounds never cross,
 * so the first vertex of `inner` that is not ON `outer` settles it; shared
 * vertices and shared edge stretches (a hole flush against the boundary) are
 * skipped rather than decided.
 */
function ringInsideRing(inner: readonly Pt[], outer: readonly Pt[], outerBox: RingAabb): boolean {
  if (outerBox.aabbSafe && inner.length > 0) {
    const x0 = inner[0].x, z0 = inner[0].z;
    if (
      isSafeCoord(x0, z0) &&
      (x0 < outerBox.minX - outerBox.pad || x0 > outerBox.maxX + outerBox.pad ||
        z0 < outerBox.minZ - outerBox.pad || z0 > outerBox.maxZ + outerBox.pad)
    ) {
      return false;
    }
  }
  for (const p of inner) {
    if (pointOnRing(p, outer, outerBox.aabbSafe)) continue;
    return pointInRing(p, outer);
  }
  return false;
}

/** One filled boundary and the holes cut directly out of it. */
export interface RingGroup {
  outer: Pt[];
  holes: Pt[][];
}

/**
 * Sort a bag of rings into filled boundaries and their holes by the even-odd
 * rule. Rings with fewer than 3 vertices are dropped.
 *
 * A ring nested at odd depth is a hole; at even depth it is filled — so an
 * island inside a hole comes back as its own group rather than being counted
 * as void. A ring at depth d+1 that is contained in a ring at depth d is
 * necessarily its immediate child (every ring containing the child also
 * contains the parent, so the counts can only differ by the parent itself),
 * which is why no explicit tree is built.
 */
export function groupRingsByNesting(rings: readonly (readonly Pt[])[]): RingGroup[] {
  const usable: Pt[][] = [];
  for (let i = 0; i < rings.length; i++) {
    if (rings[i].length >= 3) usable.push(rings[i].slice());
  }
  const k = usable.length;
  if (k === 0) return [];
  if (k === 1) return [{ outer: usable[0], holes: [] }];

  const boxes = usable.map(computeRingAabb);
  const inside = new Uint8Array(k * k);
  const depth = new Int32Array(k);
  for (let i = 0; i < k; i++) {
    let d = 0;
    for (let j = 0; j < k; j++) {
      if (j !== i && ringInsideRing(usable[i], usable[j], boxes[j])) {
        inside[i * k + j] = 1;
        d++;
      }
    }
    depth[i] = d;
  }

  const groups: RingGroup[] = [];
  for (let i = 0; i < k; i++) {
    if (depth[i] % 2 !== 0) continue;
    const holes: Pt[][] = [];
    const childDepth = depth[i] + 1;
    for (let j = 0; j < k; j++) {
      if (j !== i && depth[j] === childDepth && inside[j * k + i]) holes.push(usable[j]);
    }
    groups.push({ outer: usable[i], holes });
  }
  return groups;
}

function asCcw(ring: Pt[]): Pt[] {
  return signedRingArea(ring) >= 0 ? ring : ring.slice().reverse();
}

function asCw(ring: Pt[]): Pt[] {
  return signedRingArea(ring) <= 0 ? ring : ring.slice().reverse();
}

/**
 * Stitch each hole into the outer ring with a single bridge edge so the result
 * is one simple polygon ear-clipping can handle. Mirrors mapbox/earcut's
 * `eliminateHoles` pass:
 *
 *   1. For each hole, pick its rightmost (max-x) vertex as the bridge start.
 *   2. Sort holes by descending bridge-start x so outer holes go in first.
 *   3. Pick the anchor on the boundary the bridge can actually reach without
 *      crossing anything — see `fill-bridge-anchor.ts`.
 *   4. Splice the hole in at that anchor, closing both ends back to their
 *      starts to form a zero-area bridge edge.
 *
 * Windings are normalised here rather than assumed: the boundary is made CCW
 * and every hole CW, so the merged ring's signed area stays consistent no
 * matter how the caller's rings were wound.
 */
export function joinHoles(outer: Pt[], holes: Pt[][]): Pt[] {
  if (holes.length === 0) return outer;

  type HoleEntry = { ring: Pt[]; startIdx: number; startX: number };
  const sorted: HoleEntry[] = holes
    // Same degenerate-ring rule the rest of the module uses. Without it a
    // 1- or 2-point "hole" bridges in as a spur, which is silently wrong
    // geometry rather than a dropped hole.
    .filter((h) => h.length >= 3)
    .map((h) => asCw(h))
    .map((ring) => {
      let bestI = 0;
      for (let i = 1; i < ring.length; i++) {
        if (ring[i].x > ring[bestI].x) bestI = i;
      }
      return { ring, startIdx: bestI, startX: ring[bestI].x };
    })
    .sort((a, b) => b.startX - a.startX);

  let result: Pt[] = asCcw(outer).slice();

  for (const { ring, startIdx } of sorted) {
    const bestIdx = chooseBridgeAnchor(result, ring, startIdx);
    if (bestIdx < 0) continue;

    const rotated = [...ring.slice(startIdx), ...ring.slice(0, startIdx)];
    result = [
      ...result.slice(0, bestIdx + 1),
      ...rotated,
      rotated[0],
      result[bestIdx],
      ...result.slice(bestIdx + 1),
    ];
  }

  return result;
}

/**
 * Ear-clipping triangulation of a simple polygon (which may be a bridged
 * polygon-with-holes). Returns triangles as index triples into `ring`.
 *
 * Two properties keep the bridged case from deadlocking, and both are the
 * #2516 fix:
 *
 *   - only a REFLEX vertex can obstruct an ear of a simple polygon, so convex
 *     vertices are not tested at all. Testing them made every vertex lying on
 *     an axis-aligned ear edge veto that ear;
 *   - a vertex coincident with one of the ear's own corners is skipped. That
 *     is precisely the duplicate the bridge introduces; the slit it belongs to
 *     has zero width, so it cannot cover any of the ear.
 *
 * When no ear can be found the clipper drops one zero-area (collinear or
 * duplicated) vertex — which cannot change the covered region — and retries,
 * rather than bailing out with most of the polygon untriangulated.
 *
 * If even that leaves no ear the loop stops and returns what it has, which is
 * a PARTIAL fill. That is deliberate, and it is the least-bad option rather
 * than an oversight:
 *
 *   - it is not reachable for well-formed rings. Measured over 20 000 rotated
 *     multi-notch boundaries with a hole in a random solid column, 4 000
 *     axis-aligned ones and 2 000 concave stars with up to three concave
 *     holes: zero occurrences, zero area error. It fires on schema-illegal
 *     input, e.g. an inner bound that pokes outside its outer bound;
 *   - throwing would lose the whole cap upload over one bad profile;
 *   - falling back to a fan over the outer ring would reintroduce BOTH defects
 *     this module exists to remove — holes not subtracted, and inversion on
 *     concave cross-sections.
 *
 * What the partial output does NOT promise is that it only ever omits area:
 * a self-intersecting ring triangulates to more than even-odd would fill,
 * because ear clipping reads "inside" from the ring's normalised orientation
 * rather than from crossing parity. What it does promise — and what a render
 * thread needs — is that it returns in bounded time, emits only vertices it
 * was given, and stays inside the input's own extent.
 * `fill-triangulate.test.ts` pins those.
 *
 * Rings below {@link SMALL_RING_THRESHOLD} corners take the plain loop; larger
 * ones take `earClipExact`, which returns the same triangles in the same order
 * without rescanning the ring for every ear.
 */
export function earClip(ring: ReadonlyArray<Pt>): number[][] {
  return ring.length < SMALL_RING_THRESHOLD ? earClipSmall(ring) : earClipExact(ring);
}

/**
 * Triangulated ring set: a concatenated point list plus index triples into it.
 * Points are NOT deduplicated — each group contributes its bridged ring whole,
 * which repeats two vertices per hole (see {@link joinHoles}).
 */
export interface TriangulatedRings {
  points: Pt[];
  triangles: number[][];
}

/**
 * Triangulate a bag of rings under the even-odd rule. This is the single entry
 * point both fill consumers call; see the module comment for why.
 *
 * A hole-free ring set takes the same path it always did — the ring is handed
 * straight to {@link earClip} in its original vertex order — so profiles
 * without holes are byte-identical to before #2516.
 */
export function triangulateRings(rings: readonly (readonly Pt[])[]): TriangulatedRings {
  if (rings.length === 1) {
    const ring = rings[0];
    if (ring.length < 3) return { points: [], triangles: [] };
    const triangles = earClip(ring);
    return triangles.length === 0
      ? { points: [], triangles: [] }
      : { points: ring.slice(), triangles };
  }

  const points: Pt[] = [];
  const triangles: number[][] = [];

  for (const group of groupRingsByNesting(rings)) {
    const stitched =
      group.holes.length === 0 ? group.outer : joinHoles(group.outer, group.holes);
    const tris = earClip(stitched);
    if (tris.length === 0) continue;
    const base = points.length;
    for (const p of stitched) points.push(p);
    for (const [a, b, c] of tris) triangles.push([base + a, base + b, base + c]);
  }

  return { points, triangles };
}
