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
 * Everything is O(n²) in the ring's vertex count, which is fine: fill regions
 * and cut cross-sections are tens of vertices, not thousands.
 */

import { chooseBridgeAnchor } from './fill-bridge-anchor.js';
import { earClipExact, pointInTriangleCoords } from './fill-ear-clip.js';
import { orient, pointOnSegment, ringScale, samePoint, type Pt } from './fill-predicates.js';

const AABB_MAX_ABS = 1e140;
const AABB_MIN_SPAN = 1e-140;
const AABB_PAD_REL = 1e-11;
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

function isSafeCoord(x: number, z: number): boolean {
  return Number.isFinite(x) && Number.isFinite(z) && Math.abs(x) <= AABB_MAX_ABS && Math.abs(z) <= AABB_MAX_ABS;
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

function isEarSmall(ring: ReadonlyArray<Pt>, indices: readonly number[], i: number, scale: number): boolean {
  const m = indices.length;
  const ia = indices[(i + m - 1) % m], ib = indices[i], ic = indices[(i + 1) % m];
  const a = ring[ia], b = ring[ib], c = ring[ic];
  if (orient(a, b, c) <= 0) return false;
  for (let j = 0; j < m; j++) {
    const ij = indices[j];
    if (ij === ia || ij === ib || ij === ic) continue;
    const p = ring[ij];
    if (samePoint(p, a, scale) || samePoint(p, b, scale) || samePoint(p, c, scale)) continue;
    if (orient(ring[indices[(j + m - 1) % m]], p, ring[indices[(j + 1) % m]]) > 0) continue;
    if (pointInTriangleCoords(p.x, p.z, a.x, a.z, b.x, b.z, c.x, c.z)) return false;
  }
  return true;
}

/**
 * Ear-clipping triangulation of a simple polygon (which may be a bridged
 * polygon-with-holes). Returns triangles as index triples into `ring`.
 * Small rings (`n < 16`) use the zero-typed-array reference loop; larger rings
 * delegate to `earClipExact` for identical output without O(n^3) rescans.
 */
export function earClip(ring: ReadonlyArray<Pt>): number[][] {
  const n = ring.length;
  if (n < 3) return [];
  if (n >= SMALL_RING_THRESHOLD) return earClipExact(ring);

  const scale = ringScale(ring);
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n];
    area2 += a.x * b.z - b.x * a.z;
  }
  const indices: number[] = [];
  for (let i = 0; i < n; i++) indices.push(area2 > 0 ? i : n - 1 - i);

  const triangles: number[][] = [];
  let safety = indices.length * indices.length;
  while (indices.length > 3 && safety-- > 0) {
    let found = false;
    for (let i = 0; i < indices.length; i++) {
      if (!isEarSmall(ring, indices, i, scale)) continue;
      const m = indices.length;
      triangles.push([indices[(i + m - 1) % m], indices[i], indices[(i + 1) % m]]);
      indices.splice(i, 1);
      found = true;
      break;
    }
    if (found) continue;
    let deg = -1;
    const m = indices.length;
    for (let i = 0; i < m; i++) {
      if (orient(ring[indices[(i + m - 1) % m]], ring[indices[i]], ring[indices[(i + 1) % m]]) === 0) {
        deg = i;
        break;
      }
    }
    if (deg < 0) break;
    indices.splice(deg, 1);
  }
  if (indices.length === 3) triangles.push([indices[0], indices[1], indices[2]]);
  return triangles;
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
