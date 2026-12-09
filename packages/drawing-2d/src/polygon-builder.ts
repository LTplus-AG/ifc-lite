/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Polygon Builder - Reconstructs closed polygons from cut line segments
 *
 * Takes the line segments from section cutting and connects them into
 * closed polygon rings, handling:
 * - Multiple disconnected polygons per entity
 * - Holes (inner boundaries)
 * - Floating point tolerance for vertex matching
 */

import type { Point2D, Polygon2D, CutSegment, DrawingPolygon, EntityKey } from './types.js';
import { makeEntityKey } from './types.js';
import type { OpenSurfaceIndex } from './open-surface.js';
import { findOpenChainSegments } from './open-chains.js';
import { layerKey, layerStamp } from './cut-layer.js';
import {
  EPSILON,
  point2DDistance,
  point2DEquals,
  polygonSignedArea,
  ensureCCW,
  ensureCW,
} from './math.js';

import { removeCollinearRingVertices } from './polygon-helpers.js';

export { simplifyPolygon, polygonBounds } from './polygon-helpers.js';

// ═══════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════

interface Segment2D {
  start: Point2D;
  end: Point2D;
  used: boolean;
}

interface Loop {
  points: Point2D[];
  area: number;
}

// ═══════════════════════════════════════════════════════════════════════════
// POLYGON BUILDER CLASS
// ═══════════════════════════════════════════════════════════════════════════

export class PolygonBuilder {
  /** Tolerance for vertex matching */
  private tolerance: number;
  /**
   * Float32 rounding noise of the entity being processed (`maxAbs · 2⁻²²`,
   * set by `withScaleAwareTolerance`). Floors the collinear-vertex tolerance.
   */
  private float32NoiseFloor = 0;

  constructor(tolerance: number = 0.0001) {
    this.tolerance = tolerance;
  }

  /**
   * Run `fn` with `this.tolerance` floored to the float32 noise floor of
   * `segments`' own LOCAL (pre-origin) coordinate magnitude
   * (`localMaxCoord · 2⁻²²`), restoring the constructor tolerance
   * afterward.
   *
   * `seg.p0_2d`/`p1_2d` are WORLD-frame (the section cutter lifts vertices
   * by the per-mesh RTC `origin` before projecting to 2D, and never
   * subtracts it back out) — so their magnitude is the element's distance
   * from the model origin, NOT its own extent. Sizing the tolerance off
   * that world magnitude would give a small element sitting at a large RTC
   * origin a tolerance scaled to that distance, wide enough to weld
   * genuinely distinct nearby vertices (#2622). `SectionCutter` attaches
   * `localMaxCoord` — measured on the source triangle's `Float32Array`
   * values BEFORE `origin` was added, over only what the 2D points read
   * (`cutPointNoiseCoord`) — for exactly this reason; that's what float32
   * rounding noise actually scales with. This is scoped per
   * entity, computed from that entity's own segments, not the whole
   * drawing's. A short element a few metres across leaves the floor at the
   * constructor's default untouched (bit-identical); only an element whose
   * own extent is large enough that float32 rounding of its cut
   * coordinates approaches the default 0.1mm weld tolerance gets a wider
   * one — exactly the "same physical vertex, two independently-rounded
   * float32 copies" case that a fixed tolerance can't absorb past that
   * scale.
   *
   * Segments not produced by `SectionCutter` (e.g. hand-built test
   * fixtures) carry no `localMaxCoord`; those fall back to the segment's
   * own 2D coordinate magnitude, preserving prior behaviour for callers
   * that never had an origin to begin with.
   */
  private withScaleAwareTolerance<T>(segments: CutSegment[], fn: () => T): T {
    let maxAbs = 0;
    for (const seg of segments) {
      if (seg.localMaxCoord !== undefined) {
        if (seg.localMaxCoord > maxAbs) maxAbs = seg.localMaxCoord;
        continue;
      }
      const a = seg.p0_2d;
      const b = seg.p1_2d;
      if (Math.abs(a.x) > maxAbs) maxAbs = Math.abs(a.x);
      if (Math.abs(a.y) > maxAbs) maxAbs = Math.abs(a.y);
      if (Math.abs(b.x) > maxAbs) maxAbs = Math.abs(b.x);
      if (Math.abs(b.y) > maxAbs) maxAbs = Math.abs(b.y);
    }
    const original = this.tolerance;
    const originalFloor = this.float32NoiseFloor;
    this.float32NoiseFloor = maxAbs * 2 ** -22;
    this.tolerance = Math.max(original, this.float32NoiseFloor);
    try {
      return fn();
    } finally {
      this.tolerance = original;
      this.float32NoiseFloor = originalFloor;
    }
  }

  /**
   * Build polygons from cut segments
   * Groups segments by entity and reconstructs closed loops
   *
   * `openSurfaces` names the entities whose mesh has free edges (#8664). Their open
   * chains bound no area, so they are routed into `openSurfaceSegments`, to be drawn
   * as lines, and everything else builds as usual.
   */
  buildPolygons(
    segments: CutSegment[],
    openSurfaces?: OpenSurfaceIndex,
    openSurfaceSegments: Set<CutSegment> = new Set(),
  ): DrawingPolygon[] {
    // Group segments by entity
    const byEntity = new Map<EntityKey, CutSegment[]>();

    for (const seg of segments) {
      const key = makeEntityKey(seg.modelIndex, seg.entityId);
      if (!byEntity.has(key)) {
        byEntity.set(key, []);
      }
      byEntity.get(key)!.push(seg);
    }

    // Build polygons for each entity - collect arrays for efficient flattening
    const polygonArrays: DrawingPolygon[][] = [];

    for (const [key, entitySegments] of byEntity) {
      const entityPolygons = this.withScaleAwareTolerance(entitySegments, () =>
        this.buildEntityPolygons(this.routeOpenChains(key, entitySegments, openSurfaces, openSurfaceSegments)),
      );
      polygonArrays.push(entityPolygons);
    }

    return polygonArrays.flat();
  }

  /**
   * Build the OPAQUE BASE cross-section for every MULTI-material entity — its
   * full solid section, ignoring the per-layer colour split.
   *
   * Combining all of one entity's cut segments drops the (open) interface
   * boundaries and leaves only the wall's outer skin, which — because #1311 made
   * the union of layer bands watertight — is a set of CLOSED rings (the solid
   * chunks, with openings as holes/separate rings). So this needs no interface
   * stitching: the ordinary closed-loop builder resolves it robustly. Drawn
   * behind the per-layer fills in the 3D overlay, it guarantees a cut never reads
   * hollow even where the per-layer reconstruction has to fall back. Single-
   * material entities are skipped — their normal `cutPolygons` already fill solid.
   */
  buildBasePolygons(segments: CutSegment[], openSurfaces?: OpenSurfaceIndex): DrawingPolygon[] {
    const byEntity = new Map<EntityKey, CutSegment[]>();
    for (const seg of segments) {
      const key = makeEntityKey(seg.modelIndex, seg.entityId);
      let bucket = byEntity.get(key);
      if (!bucket) { bucket = []; byEntity.set(key, bucket); }
      bucket.push(seg);
    }

    const out: DrawingPolygon[][] = [];
    for (const [key, allSegments] of byEntity) {
      const entitySegments = this.withScaleAwareTolerance(allSegments, () =>
        this.routeOpenChains(key, allSegments, openSurfaces, new Set()),
      );
      // Only entities that cut into >1 material get per-layer fills (hence a base).
      const colors = new Set(entitySegments.map(layerKey));
      if (colors.size < 2) continue;
      // Colourless build ⇒ closed-loop path (the combined section is closed).
      const base = this.withScaleAwareTolerance(allSegments, () =>
        this.buildColorGroupPolygons(entitySegments, undefined),
      ).map((p) => ({ ...p, isLayerBase: true }));
      if (base.length > 0) out.push(base);
    }
    return out.flat();
  }

  /** An entity's segments without those on chains through an open surface (#8664). */
  private routeOpenChains(
    key: EntityKey,
    segments: CutSegment[],
    openSurfaces: OpenSurfaceIndex | undefined,
    openOut: Set<CutSegment>,
  ): CutSegment[] {
    if (!openSurfaces?.cutsOpen(key, segments)) return segments;
    const open = findOpenChainSegments(segments, this.tolerance);
    for (const seg of open) openOut.add(seg);
    return segments.filter((seg) => !open.has(seg));
  }

  /**
   * Build polygons for a single entity.
   *
   * Sub-groups the entity's segments by layer (colour and `IfcMaterial`), so an
   * `IfcMaterialLayerSet` wall/slab (one sub-mesh per layer) reconstructs as one
   * polygon set per layer carrying its colour and material, even when two layers
   * share a colour. A single-material entity yields exactly one group and is built
   * as before, with no fill colour stamped (renderers keep their per-`ifcType` / per-entity fill).
   */
  private buildEntityPolygons(segments: CutSegment[]): DrawingPolygon[] {
    if (segments.length === 0) return [];

    const byColor = new Map<string, CutSegment[]>();
    for (const seg of segments) {
      const key = layerKey(seg);
      let bucket = byColor.get(key);
      if (!bucket) {
        bucket = [];
        byColor.set(key, bucket);
      }
      bucket.push(seg);
    }

    // Only a genuinely multi-layer cut (≥2 colour/material keys) gets per-layer fills;
    // ordinary elements stay colourless so existing fill rules apply.
    const multiMaterial = byColor.size > 1;

    const out: DrawingPolygon[] = [];
    for (const groupSegments of byColor.values()) {
      const layer = groupSegments[0];
      for (const p of this.buildColorGroupPolygons(groupSegments, multiMaterial ? layer.color : undefined)) out.push({ ...p, ...layerStamp(layer) });
    }
    return out;
  }

  /**
   * Reconstruct closed polygons from one colour group's segments, stamping the
   * given fill colour (when present) on each result.
   */
  private buildColorGroupPolygons(
    segments: CutSegment[],
    color: [number, number, number, number] | undefined,
  ): DrawingPolygon[] {
    const first = segments[0];
    const { entityId, ifcType, modelIndex } = first;

    // Convert to 2D segments
    const segments2D: Segment2D[] = segments.map((seg) => ({
      start: seg.p0_2d,
      end: seg.p1_2d,
      used: false,
    }));

    // Build closed loops. Multi-material (per-layer) groups additionally STITCH
    // disconnected open band segments at the interface chords (see `buildLoops`).
    // Tessellation splits (a triangle edge crossing the cut plane) leave
    // collinear vertices on straight faces; drop them so ring vertices are real
    // corners. The tolerance is far below the weld tolerance so finely
    // tessellated arcs keep their vertices, but never below the float32
    // rounding noise of the source coordinates: an origin-less element ~100 m
    // out rounds each coordinate by a few µm, which pushes a split point on a
    // sloped face off its chord by more than 1% of the weld tolerance. The
    // floor uses the same LOCAL magnitude as the weld floor, so an element
    // placed far away through its RTC origin is not given a looser one.
    const collinearTolerance = Math.max(this.tolerance * 0.01, this.float32NoiseFloor);
    const loops = this.buildLoops(segments2D, color !== undefined).map((loop) => ({
      ...loop,
      points: removeCollinearRingVertices(loop.points, collinearTolerance),
    }));

    if (loops.length === 0) return [];

    // Classify loops as outer boundaries or holes
    const classified = this.classifyLoops(loops);

    // Build final polygons
    return classified.map((c) => ({
      polygon: {
        outer: c.outer,
        holes: c.holes,
      },
      entityId,
      ifcType,
      modelIndex,
      isCut: true,
      ...(color ? { color } : {}),
    }));
  }

  /**
   * Build closed loops from segments using a greedy chain-building algorithm.
   *
   * `stitchOpen` (multi-material / per-layer groups only): an INTERIOR layer band
   * of a 3+ layer wall has no wall face — its plan section is two disconnected
   * end strips that no single chain can close. Such fragments are collected and
   * stitched end-to-end at the interface chords (`stitchOpenChains`) so the core
   * layer still fills. Chains that close into a non-degenerate loop on their own
   * (a 2-layer U-band, the finish-on-both-faces case) stay separate, preserving
   * existing per-loop behaviour.
   */
  private buildLoops(segments: Segment2D[], stitchOpen: boolean): Loop[] {
    const loops: Loop[] = [];
    const fragments: Point2D[][] = [];

    while (true) {
      const startIdx = segments.findIndex((s) => !s.used);
      if (startIdx === -1) break;

      const chain = this.buildSingleLoop(segments, startIdx);
      if (!chain) continue;

      const standalone =
        chain.points.length >= 3 &&
        (chain.closed || Math.abs(polygonSignedArea(chain.points)) > 1e-9);

      if (standalone) {
        loops.push({ points: chain.points, area: polygonSignedArea(chain.points) });
      } else if (stitchOpen) {
        fragments.push(chain.points); // too short/degenerate to close alone — stitch it
      }
      // else (single-material, sub-loop fragment): dropped, as before.
    }

    if (stitchOpen && fragments.length > 0) {
      loops.push(...this.closeOpenBands(fragments));
    }

    return loops;
  }

  /**
   * Close disconnected open layer-band fragments into per-layer fill loops.
   *
   * Prefers the interface-aware closure ({@link closeAlongInterfaces}): a layer
   * band is bounded on its non-face sides by the planes it shares with adjacent
   * layers, so every open endpoint lies on one of (at most) two parallel
   * INTERFACE lines. Pairing endpoints CONSECUTIVELY along each line (a scanline
   * rule) closes each solid chunk and leaves any opening BETWEEN chunks empty.
   * Falls back to the legacy nearest-endpoint stitch only when the geometry is
   * too ambiguous to resolve that way (a near-square endpoint cloud), so a wall
   * we cannot disambiguate is no worse than before, never worse.
   */
  private closeOpenBands(fragments: Point2D[][]): Loop[] {
    const viaInterface = this.closeAlongInterfaces(fragments);
    return viaInterface ?? this.stitchOpenChains(fragments);
  }

  /**
   * Interface-aware closure of open band fragments. Returns `null` (caller falls
   * back) when the layout is ambiguous: a near-isotropic endpoint cloud, an
   * odd number of crossings on an interface line, or a chain that fails to close.
   *
   * Why this beats {@link stitchOpenChains}: a 3+ layer wall's INTERIOR layer has
   * no broad face, so under an opening its section is four+ disconnected vertical
   * strips. The greedy "attach the nearest endpoint" rule hops one strip to the
   * strip across the opening and emits one self-overlapping polygon that bridges
   * the void — the 3D section cap then reads hollow. Closing along the interface
   * lines instead pairs (strip, strip) within each solid chunk and never spans
   * the opening.
   */
  private closeAlongInterfaces(fragments: Point2D[][]): Loop[] | null {
    const polylines = fragments.filter((f) => f.length >= 2);
    if (polylines.length < 2) return null;

    // Two open endpoints per polyline. endIndex = poly*2 + which (0 head, 1 tail).
    const endCount = polylines.length * 2;
    const endPoint = (idx: number): Point2D => {
      const poly = polylines[idx >> 1];
      return (idx & 1) === 0 ? poly[0] : poly[poly.length - 1];
    };

    // Interface lines run along the band's LENGTH — the principal axis of the
    // endpoint cloud (robust to a rotated wall). `P` is the perpendicular along
    // which the (≤2) interface lines are offset.
    const cloud: Point2D[] = [];
    for (let i = 0; i < endCount; i++) cloud.push(endPoint(i));
    const axis = this.principalAxis(cloud);
    if (!axis) return null;
    const { L, P } = axis;
    const along = (p: Point2D, a: Point2D) => p.x * a.x + p.y * a.y;

    // Cluster endpoints onto interface lines (≤2) by splitting the sorted P
    // coordinates at their single dominant gap (the layer thickness).
    const order = [...Array(endCount).keys()].sort(
      (a, b) => along(endPoint(a), P) - along(endPoint(b), P),
    );
    const pOf = (i: number) => along(endPoint(i), P);
    const span = pOf(order[order.length - 1]) - pOf(order[0]);
    let splitAt = -1;
    if (span > this.tolerance) {
      let gap = -Infinity;
      for (let k = 1; k < order.length; k++) {
        const g = pOf(order[k]) - pOf(order[k - 1]);
        if (g > gap) { gap = g; splitAt = k; }
      }
      if (gap < span * 0.25) splitAt = -1; // not clearly bimodal ⇒ one line
    }
    const clusters: number[][] =
      splitAt > 0 ? [order.slice(0, splitAt), order.slice(splitAt)] : [order];

    // Pair endpoints consecutively along each interface line.
    const pair = new Int32Array(endCount).fill(-1);
    for (const cluster of clusters) {
      if (cluster.length % 2 !== 0) return null; // unpaired crossing ⇒ ambiguous
      cluster.sort((a, b) => along(endPoint(a), L) - along(endPoint(b), L));
      for (let k = 0; k + 1 < cluster.length; k += 2) {
        pair[cluster[k]] = cluster[k + 1];
        pair[cluster[k + 1]] = cluster[k];
      }
    }
    for (let i = 0; i < endCount; i++) if (pair[i] < 0) return null;

    // Walk polylines, hopping across the interface chords, into closed loops.
    const loops: Loop[] = [];
    const usedPoly = new Array(polylines.length).fill(false);
    for (let start = 0; start < polylines.length; start++) {
      if (usedPoly[start]) continue;
      const ring: Point2D[] = [];
      let poly = start;
      let enterWhich = 0; // enter at head, walk to tail
      let closed = false;
      for (let guard = 0; guard <= polylines.length; guard++) {
        usedPoly[poly] = true;
        const line = polylines[poly];
        const ordered = enterWhich === 0 ? line : [...line].reverse();
        for (const q of ordered) {
          if (ring.length === 0 || point2DDistance(ring[ring.length - 1], q) > this.tolerance) {
            ring.push(q);
          }
        }
        const exit = poly * 2 + (enterWhich === 0 ? 1 : 0);
        const next = pair[exit];
        if (next === start * 2) { closed = true; break; }
        const nextPoly = next >> 1;
        if (usedPoly[nextPoly]) break;
        poly = nextPoly;
        enterWhich = next & 1;
      }
      // A half-open ring would render as a bad cap — bail and let the caller fall
      // back rather than emit it.
      if (!closed) return null;
      if (ring.length >= 3 && Math.abs(polygonSignedArea(ring)) > 1e-9) {
        loops.push({ points: ring, area: polygonSignedArea(ring) });
      }
    }
    return loops.length > 0 ? loops : null;
  }

  /**
   * Principal (major) axis `L` and its perpendicular `P` of a 2D point cloud,
   * via the covariance eigenvectors. Returns `null` when the cloud is
   * near-isotropic (no dominant direction), so the interface closure can defer
   * to the fallback instead of trusting a meaningless axis.
   */
  private principalAxis(pts: Point2D[]): { L: Point2D; P: Point2D } | null {
    const n = pts.length;
    if (n < 2) return null;
    let mx = 0, my = 0;
    for (const p of pts) { mx += p.x; my += p.y; }
    mx /= n; my /= n;
    let sxx = 0, syy = 0, sxy = 0;
    for (const p of pts) {
      const dx = p.x - mx, dy = p.y - my;
      sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
    }
    const tr = sxx + syy;
    if (tr < EPSILON) return null;
    const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - (sxx * syy - sxy * sxy)));
    const l1 = tr / 2 + disc; // major eigenvalue
    const l2 = tr / 2 - disc; // minor eigenvalue
    if (l1 < EPSILON || l2 / l1 > 0.7) return null; // near-isotropic ⇒ ambiguous
    let lx: number, ly: number;
    if (Math.abs(sxy) > EPSILON) {
      lx = l1 - syy; ly = sxy;
    } else {
      lx = sxx >= syy ? 1 : 0; ly = sxx >= syy ? 0 : 1;
    }
    const len = Math.hypot(lx, ly) || 1;
    const L = { x: lx / len, y: ly / len };
    return { L, P: { x: -L.y, y: L.x } };
  }

  /**
   * Stitch open band fragments (each a polyline) into closed loops by joining the
   * nearest endpoints ACROSS fragments, only closing a chain on itself once no
   * other fragment is left to attach. Merging across-first is essential: an
   * interior band is thin, so its interface chord (along the wall length) is
   * longer than the band thickness — a naive "close the nearest endpoints" rule
   * would collapse the band instead of spanning it.
   */
  private stitchOpenChains(fragments: Point2D[][]): Loop[] {
    const loops: Loop[] = [];
    const used = new Array(fragments.length).fill(false);

    for (let s = 0; s < fragments.length; s++) {
      if (used[s]) continue;
      let chain = fragments[s].slice();
      used[s] = true;

      // Attach the nearest remaining fragment to the tail until none are left.
      for (;;) {
        const tail = chain[chain.length - 1];
        let best = -1;
        let reverse = false;
        let bestDist = Infinity;
        for (let i = 0; i < fragments.length; i++) {
          if (used[i]) continue;
          const f = fragments[i];
          const dStart = point2DDistance(f[0], tail);
          const dEnd = point2DDistance(f[f.length - 1], tail);
          if (dStart < bestDist) {
            bestDist = dStart;
            best = i;
            reverse = false;
          }
          if (dEnd < bestDist) {
            bestDist = dEnd;
            best = i;
            reverse = true;
          }
        }
        if (best === -1) break;
        used[best] = true;
        const next = reverse ? fragments[best].slice().reverse() : fragments[best].slice();
        if (point2DDistance(chain[chain.length - 1], next[0]) < this.tolerance) next.shift();
        chain = chain.concat(next);
      }

      if (chain.length >= 3 && Math.abs(polygonSignedArea(chain)) > 1e-9) {
        loops.push({ points: chain, area: polygonSignedArea(chain) });
      }
    }

    return loops;
  }

  /**
   * Build a single loop starting from a segment.
   *
   * BIDIRECTIONAL: the chain is extended from BOTH ends (append at the tail,
   * prepend at the head) until neither end finds a connecting segment. A purely
   * forward walk strands segments when it starts mid-chain — fatal for an OPEN
   * contour, which is exactly what a material-layer band is now that the slicer
   * no longer caps the interface planes (the cap was a doubled, non-watertight
   * 3D sheet). A cap-free band's section is a U (outer face + the two end
   * strips); extending from both ends assembles all of it, and the implicit
   * head→tail closing chord of the returned ring IS the interface line the cap
   * used to draw — so per-layer section fills are unchanged. Genuinely closed
   * cross-sections still close here (tail meets head) and return identically.
   */
  private buildSingleLoop(
    segments: Segment2D[],
    startIdx: number,
  ): { points: Point2D[]; closed: boolean } | null {
    const startSeg = segments[startIdx];
    startSeg.used = true;

    const points: Point2D[] = [startSeg.start, startSeg.end];

    const maxIterations = segments.length;
    let iterations = 0;

    while (iterations < maxIterations) {
      iterations++;

      const head = points[0];
      const tail = points[points.length - 1];

      // Closed ring: the tail has come back to the head. Drop the duplicate
      // endpoint and return the closed loop (the pre-existing behaviour).
      if (points.length >= 3 && point2DDistance(tail, head) < this.tolerance) {
        points.pop();
        return { points, closed: true };
      }

      // Prefer extending the tail forward.
      const tailIdx = this.findConnectingSegment(segments, tail);
      if (tailIdx !== -1) {
        const seg = segments[tailIdx];
        seg.used = true;
        const next =
          point2DDistance(seg.start, tail) < this.tolerance ? seg.end : seg.start;
        points.push(next);
        continue;
      }

      // Otherwise extend the head backward.
      const headIdx = this.findConnectingSegment(segments, head);
      if (headIdx !== -1) {
        const seg = segments[headIdx];
        seg.used = true;
        const prev =
          point2DDistance(seg.start, head) < this.tolerance ? seg.end : seg.start;
        points.unshift(prev);
        continue;
      }

      // Neither end extends: an OPEN contour (a cap-free layer band, or genuinely
      // open geometry).
      break;
    }

    return points.length >= 2 ? { points, closed: false } : null;
  }

  /**
   * Find an unused segment that connects to the given point
   */
  private findConnectingSegment(segments: Segment2D[], point: Point2D): number {
    let bestIdx = -1;
    let bestDist = this.tolerance;

    for (let i = 0; i < segments.length; i++) {
      if (segments[i].used) continue;

      const seg = segments[i];

      // Check start point
      const distStart = point2DDistance(seg.start, point);
      if (distStart < bestDist) {
        bestDist = distStart;
        bestIdx = i;
      }

      // Check end point
      const distEnd = point2DDistance(seg.end, point);
      if (distEnd < bestDist) {
        bestDist = distEnd;
        bestIdx = i;
      }
    }

    return bestIdx;
  }

  /**
   * Classify loops as outer boundaries or holes.
   *
   * Nesting can go more than one level deep — an island (e.g. a mullion
   * cross-section, or a column stub) fully inside a hole (a window opening,
   * a shaft) must become its OWN solid outer polygon, not a second hole of
   * the outermost boundary. Each loop's classification is therefore relative
   * to its NEAREST containing ancestor (the smallest-area loop that still
   * contains it), not the top-level outer: walk the ancestor chain to get a
   * nesting depth, then even depth (0, 2, 4, …) = solid outer boundary, odd
   * depth (1, 3, …) = hole of its immediate (even-depth) parent.
   */
  private classifyLoops(loops: Loop[]): Array<{ outer: Point2D[]; holes: Point2D[][] }> {
    if (loops.length === 0) return [];

    // Sort by absolute area (largest first). The parent search below only
    // considers EARLIER (larger-or-equal-area) loops as containers: a genuine
    // container can never be smaller than what it contains, and restricting
    // parents to earlier indices keeps the relation acyclic even when
    // overlapping or duplicate loops make the single-point containment test
    // mutual (A "contains" B's start point and B "contains" A's) — without it
    // the ancestor walk below would spin forever on such input.
    const sorted = [...loops].sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
    const n = sorted.length;

    // Nearest containing ancestor: walking earlier loops from smallest area
    // upward, the first one that contains this loop. -1 = top-level.
    const parent: number[] = new Array(n).fill(-1);
    for (let i = 0; i < n; i++) {
      for (let j = i - 1; j >= 0; j--) {
        if (this.isLoopContainedIn(sorted[i].points, sorted[j].points)) {
          parent[i] = j;
          break;
        }
      }
    }

    // Nesting depth = length of the ancestor chain to the top level.
    const depth: number[] = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      let d = 0;
      let p = parent[i];
      while (p !== -1) {
        d++;
        p = parent[p];
      }
      depth[i] = d;
    }

    const result: Array<{ outer: Point2D[]; holes: Point2D[][] }> = [];

    for (let i = 0; i < n; i++) {
      if (depth[i] % 2 !== 0) continue; // holes are emitted as part of their parent below

      const outerPoints = ensureCCW(sorted[i].points);
      const holes: Point2D[][] = [];

      for (let j = 0; j < n; j++) {
        if (parent[j] === i && depth[j] % 2 === 1) {
          holes.push(ensureCW(sorted[j].points));
        }
      }

      result.push({ outer: outerPoints, holes });
    }

    return result;
  }

  /**
   * Check if a loop is contained within another loop
   * Uses point-in-polygon test on the first point
   */
  private isLoopContainedIn(inner: Point2D[], outer: Point2D[]): boolean {
    // Test the first point of inner against outer
    const testPoint = inner[0];
    return this.pointInPolygon(testPoint, outer);
  }

  /**
   * Ray casting point-in-polygon test
   */
  private pointInPolygon(point: Point2D, polygon: Point2D[]): boolean {
    let inside = false;
    const n = polygon.length;

    for (let i = 0, j = n - 1; i < n; j = i++) {
      const pi = polygon[i];
      const pj = polygon[j];

      if (
        pi.y > point.y !== pj.y > point.y &&
        point.x < ((pj.x - pi.x) * (point.y - pi.y)) / (pj.y - pi.y) + pi.x
      ) {
        inside = !inside;
      }
    }

    return inside;
  }
}
