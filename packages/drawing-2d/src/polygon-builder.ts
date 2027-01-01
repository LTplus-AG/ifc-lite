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

import type { Point2D, CutSegment, DrawingPolygon, EntityKey } from './types.js';
import { makeEntityKey } from './types.js';
import type { OpenSurfaceIndex } from './open-surface.js';
import { findOpenChainSegments } from './open-chains.js';
import { layerKey, layerStamp } from './cut-layer.js';
import { point2DDistance, polygonSignedArea } from './math.js';

import { removeCollinearRingVertices } from './polygon-helpers.js';
import { closeOpenBands, type PolygonLoop } from './polygon-open-bands.js';
import { fillsFitCut } from './polygon-layer-proof.js';
import { layerClosings } from './polygon-layer-closure.js';
import { assembleSegmentChains, classifyLoops, type SegmentChain } from './polygon-loop-assembly.js';

export { simplifyPolygon, polygonBounds } from './polygon-helpers.js';

/** A larger cut keeps its layers closed each on its own: to look at every place of it takes time that grows with its square. */
const MOST_SEGMENTS = 2000;

/** One layer's cut segments, and its chains once they are assembled. */
interface LayerSegments {
  segments: CutSegment[];
  chains?: SegmentChain[];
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
        this.buildColorGroupPolygons(entitySegments[0], undefined, this.buildLoops(this.chainsOf({ segments: entitySegments }), false)),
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
   *
   * Each layer is first closed on its own. Only when {@link fillsFitCut} finds a place where that can't be
   * right are they all closed along one direction (#16118), and that is only taken when every layer closes
   * that way and the result passes the same check.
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
    const groups = [...byColor.values()].map((group): LayerSegments => ({ segments: group }));
    const fills = (loops: PolygonLoop[][]): DrawingPolygon[][] => groups.map(({ segments: [layer] }, i) =>
      this.buildColorGroupPolygons(layer, multiMaterial ? layer.color : undefined, loops[i]).map((p) => ({ ...p, ...layerStamp(layer) })));

    const separate = fills(groups.map((group) => this.buildLoops(this.chainsOf(group), multiMaterial && group.segments[0].color !== undefined)));
    // Layers that are closed rings already would close the same way again.
    if (!multiMaterial || segments.length > MOST_SEGMENTS || groups.every((group) => this.isClosed(group))) return separate.flat();
    const lines = groups.map((group) => this.chainsOf(group).map((chain) => straight(chain, this.tolerance)));
    if (fillsFitCut(lines, separate, this.tolerance)) return separate.flat();
    for (const closing of layerClosings(segments, this.tolerance)) {
      const loops: PolygonLoop[][] = [];
      for (const group of groups) {
        const closed = closing(this.chainsToClose(group));
        if (!closed) break;
        loops.push(closed);
      }
      if (loops.length < groups.length) continue;
      const joined = fills(loops);
      if (fillsFitCut(lines, joined, this.tolerance)) return joined.flat();
    }
    return separate.flat();
  }

  /**
   * Closed polygons from the loops of one colour group, stamping the given fill colour
   * (when present) on each result. `layer` is any segment of the group.
   */
  private buildColorGroupPolygons(
    { entityId, ifcType, modelIndex }: CutSegment,
    color: [number, number, number, number] | undefined,
    closed: readonly PolygonLoop[],
  ): DrawingPolygon[] {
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
    const loops = closed.map((loop) => ({
      ...loop,
      points: removeCollinearRingVertices(loop.points, collinearTolerance),
    }));

    if (loops.length === 0) return [];

    // Classify loops as outer boundaries or holes
    const classified = classifyLoops(loops);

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

  /** A group's segments joined end to end, kept for the next way of closing the group. */
  private chainsOf(group: LayerSegments): SegmentChain[] {
    return (group.chains ??= this.assemble(group.segments, false));
  }

  /** The same for {@link layerClosings}: segments too short for a plain assembly are joined with more care. */
  private chainsToClose(group: LayerSegments): SegmentChain[] {
    return this.hasShort(group) ? this.assemble(group.segments, true) : this.chainsOf(group);
  }

  private hasShort({ segments }: LayerSegments): boolean {
    return segments.some((s) => point2DDistance(s.p0_2d, s.p1_2d) < this.tolerance * 2);
  }

  private isClosed(group: LayerSegments): boolean {
    return this.chainsOf(group).every(({ points, closed }) => closed && points.length >= 3) && !this.hasShort(group);
  }

  private assemble(segments: CutSegment[], nearerEnd: boolean): SegmentChain[] {
    return assembleSegmentChains(segments.map((s) => ({ start: s.p0_2d, end: s.p1_2d, used: false })), this.tolerance, nearerEnd);
  }

  /**
   * Build closed loops from the chains of a group's segments.
   *
   * `stitchOpen` (multi-material / per-layer groups only): an INTERIOR layer band
   * of a 3+ layer wall has no wall face — its plan section is two disconnected
   * end strips that no single chain can close. Such fragments are collected and
   * stitched end-to-end at the interface chords (`stitchOpenChains`) so the core
   * layer still fills. Chains that close into a non-degenerate loop on their own
   * (a 2-layer U-band, the finish-on-both-faces case) stay separate, preserving
   * existing per-loop behaviour.
   */
  private buildLoops(chains: readonly SegmentChain[], stitchOpen: boolean): PolygonLoop[] {
    const loops: PolygonLoop[] = [];
    const fragments: Point2D[][] = [];
    for (let i = 0; i < chains.length; i++) {
      const chain = chains[i];
      const area = chain.points.length >= 3 ? polygonSignedArea(chain.points) : 0;
      const standalone =
        chain.points.length >= 3 &&
        (chain.closed || Math.abs(area) > 1e-9);

      if (standalone) {
        loops.push({ points: chain.points, area });
      } else if (stitchOpen) {
        fragments.push(chain.points); // too short/degenerate to close alone — stitch it
      }
      // else (single-material, sub-loop fragment): dropped, as before.
    }

    if (stitchOpen && fragments.length > 0) {
      loops.push(...closeOpenBands(fragments, this.tolerance));
    }

    return loops;
  }
}

/** A chain without the points that split a straight line. */
function straight({ points, closed }: SegmentChain, tolerance: number): Point2D[] {
  const kept: Point2D[] = [points[0]], slack = (tolerance / 10) ** 2;
  // `a` the last corner kept, `m` the last point seen
  let a = points[0], m = points[0];
  for (let k = 1; k < points.length + (closed ? 1 : 0); k++) {
    const p = k < points.length ? points[k] : points[0], dx = p.x - a.x, dy = p.y - a.y, ex = m.x - a.x, ey = m.y - a.y;
    const long = dx * dx + dy * dy, off = ex * dy - ey * dx, along = ex * dx + ey * dy;
    if (off * off > slack * long || along < 0 || along > long) { kept.push(m); a = m; }
    m = p;
  }
  kept.push(m);
  return kept;
}
