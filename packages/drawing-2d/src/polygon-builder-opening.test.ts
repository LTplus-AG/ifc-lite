/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-layer section-cap reconstruction on OPENING-CUT walls.
 *
 * Since #1311 the slicer emits each material layer as an OPEN band (the shared
 * interface planes are no longer capped, so the union stays watertight). The
 * 2D/3D section cap has to re-close each layer band at the interface chords.
 * A door/window opening splits every layer into disconnected solid chunks; the
 * reconstruction must close each chunk WITHOUT bridging the opening, otherwise
 * the 3D section cap is wrong/missing and the wall reads as hollow.
 */

import { describe, it, expect } from 'vitest';
import { PolygonBuilder } from './polygon-builder.js';
import type { SidedCutSegment } from './polygon-cut-sides.js';
import { polygonSignedArea } from './math.js';
import type { CutSegment, Point2D, DrawingPolygon } from './types.js';

const RED: [number, number, number, number] = [1, 0, 0, 1]; // outer layer
const GREEN: [number, number, number, number] = [0, 1, 0, 1]; // core layer
const BLUE: [number, number, number, number] = [0, 0, 1, 1]; // inner layer

/**
 * Cut segments of ONE material layer of a wall, plan-cut. x = wall length,
 * y = wall thickness. `chunks` are the solid x-intervals that survive the
 * opening(s). `faceLo`/`faceHi` say whether this layer owns a broad wall face
 * at y=yLo / y=yHi (true only for the outermost / innermost layer); an interior
 * layer owns neither, so its section is just the chunk side-walls (jambs + wall
 * ends) — two disconnected vertical strips per chunk. Each segment says on which side
 * of it the layer is, as the cutter's do.
 */
function layerBand(
  chunks: Array<[number, number]>,
  yLo: number,
  yHi: number,
  faceLo: boolean,
  faceHi: boolean,
  entityId: number,
  color: [number, number, number, number],
): SidedCutSegment[] {
  const segs: SidedCutSegment[] = [];
  const seg = (ax: number, ay: number, bx: number, by: number, reversed: boolean) =>
    segs.push({
      p0: { x: ax, y: ay, z: 0 }, p1: { x: bx, y: by, z: 0 },
      p0_2d: { x: ax, y: ay }, p1_2d: { x: bx, y: by },
      entityId, ifcType: 'IfcWall', modelIndex: 0, color, reversed,
    });
  for (const [a, b] of chunks) {
    seg(a, yLo, a, yHi, true); // side wall at x=a (wall end or opening jamb)
    seg(b, yLo, b, yHi, false); // side wall at x=b
    if (faceLo) seg(a, yLo, b, yLo, false); // broad face at y=yLo
    if (faceHi) seg(a, yHi, b, yHi, true); // broad face at y=yHi
  }
  return segs;
}

/** Ray-cast point-in-polygon (outer ring only) — for asserting an opening is empty. */
function pointInOuter(pt: Point2D, poly: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const pi = poly[i], pj = poly[j];
    if (pi.y > pt.y !== pj.y > pt.y &&
        pt.x < ((pj.x - pi.x) * (pt.y - pi.y)) / (pj.y - pi.y) + pi.x) {
      inside = !inside;
    }
  }
  return inside;
}

const coversPoint = (polys: DrawingPolygon[], pt: Point2D) =>
  polys.some((p) => pointInOuter(pt, p.polygon.outer));

const areaOf = (polys: DrawingPolygon[]) =>
  polys.reduce((s, p) => s + Math.abs(polygonSignedArea(p.polygon.outer)), 0);

const byColor = (polys: DrawingPolygon[], c: [number, number, number, number]) =>
  polys.filter((p) => p.color && p.color.every((v, i) => v === c[i]));

describe('PolygonBuilder — opening-cut multilayer walls', () => {
  // Wall x∈[0,10], opening x∈[4,6]; solid chunks LEFT [0,4] and RIGHT [6,10].
  const LEFT: [number, number] = [0, 4];
  const RIGHT: [number, number] = [6, 10];
  const inOpening: Point2D = { x: 5, y: 0.4 }; // dead centre of the opening

  it('2-layer wall: each layer fills both chunks, opening stays empty', () => {
    // outer RED [0,0.2] owns the y=0 face; inner BLUE [0.2,0.4] owns the y=0.4 face.
    const segments = [
      ...layerBand([LEFT, RIGHT], 0, 0.2, true, false, 1, RED),
      ...layerBand([LEFT, RIGHT], 0.2, 0.4, false, true, 1, BLUE),
    ];
    const polys = new PolygonBuilder().buildPolygons(segments);

    expect(byColor(polys, RED)).toHaveLength(2);
    expect(byColor(polys, BLUE)).toHaveLength(2);
    // 4 chunks × (4 length × 0.2 thick) = 3.2
    expect(areaOf(polys)).toBeCloseTo(3.2, 5);
    expect(coversPoint(polys, inOpening)).toBe(false);
  });

  it('3-layer wall: INTERIOR core fills both chunks and does NOT bridge the opening', () => {
    // This is the regression: the core layer (no broad face) is four disconnected
    // vertical strips; a greedy nearest-endpoint stitch joins them ACROSS the
    // opening into one self-overlapping polygon, so the cut reads hollow.
    const segments = [
      ...layerBand([LEFT, RIGHT], 0.0, 0.2, true, false, 2, RED),   // outer
      ...layerBand([LEFT, RIGHT], 0.2, 0.6, false, false, 2, GREEN), // core (interior)
      ...layerBand([LEFT, RIGHT], 0.6, 0.8, false, true, 2, BLUE),  // inner
    ];
    const polys = new PolygonBuilder().buildPolygons(segments);

    const core = byColor(polys, GREEN);
    expect(core).toHaveLength(2); // one fill per solid chunk
    // each core chunk: 4 length × 0.4 thick = 1.6
    expect(areaOf(core)).toBeCloseTo(3.2, 5);
    // the opening must NOT be filled by ANY layer
    expect(coversPoint(polys, inOpening)).toBe(false);
    // every layer present, each as two chunks
    expect(byColor(polys, RED)).toHaveLength(2);
    expect(byColor(polys, BLUE)).toHaveLength(2);
  });

  it('rotated 3-layer wall: interface closure still tracks the (rotated) length axis', () => {
    // Rotate the whole section 30° so the interface lines are not axis-aligned —
    // the closure must follow the principal (length) axis, not world X/Y.
    const t = Math.PI / 6, cos = Math.cos(t), sin = Math.sin(t);
    const rot = (s: CutSegment): CutSegment => {
      const r = (p: { x: number; y: number }) => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos });
      return { ...s, p0_2d: r(s.p0_2d), p1_2d: r(s.p1_2d) };
    };
    const segments = [
      ...layerBand([LEFT, RIGHT], 0.0, 0.2, true, false, 3, RED),
      ...layerBand([LEFT, RIGHT], 0.2, 0.6, false, false, 3, GREEN),
      ...layerBand([LEFT, RIGHT], 0.6, 0.8, false, true, 3, BLUE),
    ].map(rot);
    const polys = new PolygonBuilder().buildPolygons(segments);

    expect(byColor(polys, GREEN)).toHaveLength(2);
    expect(areaOf(byColor(polys, GREEN))).toBeCloseTo(3.2, 4);
    // opening centre, rotated into the same frame
    const oc = { x: 5 * cos - 0.4 * sin, y: 5 * sin + 0.4 * cos };
    expect(coversPoint(polys, oc)).toBe(false);
  });

  it('an end strip with a split point a rounding step off its line is still joined, not taken for a finished shape', () => {
    // The plane crosses a triangle edge of the jamb: one extra vertex, 3 µm off the straight strip.
    const bent = (segments: CutSegment[]): CutSegment[] => {
      const jamb = segments.findIndex((s) => s.p0_2d.x === 4 && s.p1_2d.x === 4);
      const s = segments[jamb];
      const mid = { x: 4 + 3e-6, y: (s.p0_2d.y + s.p1_2d.y) / 2 };
      return [...segments.slice(0, jamb), { ...s, p1_2d: mid }, { ...s, p0_2d: mid }, ...segments.slice(jamb + 1)];
    };
    const segments = [
      ...layerBand([LEFT, RIGHT], 0.0, 0.2, true, false, 4, RED),
      ...bent(layerBand([LEFT, RIGHT], 0.2, 0.6, false, false, 4, GREEN)),
      ...layerBand([LEFT, RIGHT], 0.6, 0.8, false, true, 4, BLUE),
    ];
    const core = byColor(new PolygonBuilder().buildPolygons(segments), GREEN);

    expect(core).toHaveLength(2);
    expect(areaOf(core)).toBeCloseTo(3.2, 4);
    expect(coversPoint(core, inOpening)).toBe(false);
    expect(coversPoint(core, { x: 2, y: 0.4 })).toBe(true);
  });

  it.each([0, 30, 90])('a material used on both sides of the core fills both layers and nothing between them (wall turned %i°)', (degrees) => {
    // Finish, insulation, core, insulation, finish: GREEN has four interface lines, not two.
    const t = (degrees * Math.PI) / 180;
    const turn = (p: Point2D): Point2D => ({ x: p.x * Math.cos(t) - p.y * Math.sin(t), y: p.x * Math.sin(t) + p.y * Math.cos(t) });
    const segments = [
      ...layerBand([LEFT, RIGHT], 0.0, 0.1, true, false, 5, RED),
      ...layerBand([LEFT, RIGHT], 0.1, 0.3, false, false, 5, GREEN),
      ...layerBand([LEFT, RIGHT], 0.3, 0.5, false, false, 5, BLUE),
      ...layerBand([LEFT, RIGHT], 0.5, 0.7, false, false, 5, GREEN),
      ...layerBand([LEFT, RIGHT], 0.7, 0.8, false, true, 5, RED),
    ].map((s) => ({ ...s, p0_2d: turn(s.p0_2d), p1_2d: turn(s.p1_2d) }));
    const polys = new PolygonBuilder().buildPolygons(segments);

    const green = byColor(polys, GREEN);
    expect(green).toHaveLength(4); // two layers, two chunks each
    expect(areaOf(green)).toBeCloseTo(3.2, 4);
    expect(coversPoint(green, turn({ x: 2, y: 0.4 }))).toBe(false); // the core between them
    expect(areaOf(byColor(polys, RED))).toBeCloseTo(1.6, 4);
    expect(areaOf(byColor(polys, BLUE))).toBeCloseTo(1.6, 4);
    for (const y of [0.05, 0.2, 0.4, 0.6, 0.75]) expect(coversPoint(polys, turn({ x: 5, y }))).toBe(false);
  });

  it('two stubs beside a wide door, each shorter than the wall is thick, close along the wall', () => {
    const stubs: Array<[number, number]> = [[0, 0.3], [6, 6.3]];
    const segments = [
      ...layerBand(stubs, 0.0, 0.2, true, false, 6, RED),
      ...layerBand(stubs, 0.2, 0.6, false, false, 6, GREEN),
      ...layerBand(stubs, 0.6, 0.8, false, true, 6, BLUE),
    ];
    const core = byColor(new PolygonBuilder().buildPolygons(segments), GREEN);

    expect(core).toHaveLength(2);
    expect(areaOf(core)).toBeCloseTo(0.24, 5);
    expect(coversPoint(core, { x: 3, y: 0.4 })).toBe(false);
  });

  it('a piece of wall shorter than the wall is thick, one material on both faces, keeps its layers apart', () => {
    // As FM_ARC_DigitalHub #188424, where 7.5 mm are left of a 150 mm wall.
    const stub: Array<[number, number]> = [[0, 0.015]];
    const segments = [
      ...layerBand(stub, 0.0, 0.0125, true, false, 7, RED),
      ...layerBand(stub, 0.0125, 0.0525, false, false, 7, GREEN),
      ...layerBand(stub, 0.0525, 0.0625, false, false, 7, BLUE),
      ...layerBand(stub, 0.0625, 0.075, false, true, 7, RED),
    ];
    const polys = new PolygonBuilder().buildPolygons(segments);

    expect(byColor(polys, RED)).toHaveLength(2);
    expect(areaOf(byColor(polys, RED))).toBeCloseTo(0.000375, 8);
    expect(areaOf(polys)).toBeCloseTo(0.001125, 8);
  });

  it('a strip broken into pieces shorter than the weld tolerance still reaches across its layer', () => {
    // ISSUE_068 #558537: two 0.0995 mm pieces near the end of a jamb. Walked by the wrong end, they close into
    // a ring of no size and cut the strip in two.
    const d = 9.95e-5;
    const broken = (segments: SidedCutSegment[]): SidedCutSegment[] => segments.flatMap((s) => {
      if (s.p0_2d.x !== 10 || s.p1_2d.x !== 10) return [s];
      const at = (y: number): Point2D => ({ x: 10, y });
      const piece = (a: number, b: number): SidedCutSegment => ({ ...s, p0_2d: at(a), p1_2d: at(b) });
      return [piece(0.2, 0.2 + d), { ...piece(0.2 + 2 * d, 0.2 + d), reversed: !s.reversed }, piece(0.2 + 2 * d, 0.6)];
    });
    const segments = [
      ...layerBand([LEFT, RIGHT], 0.0, 0.2, true, false, 8, RED),
      ...broken(layerBand([LEFT, RIGHT], 0.2, 0.6, false, false, 8, GREEN)),
      ...layerBand([LEFT, RIGHT], 0.6, 0.8, false, true, 8, BLUE),
    ];
    const core = byColor(new PolygonBuilder().buildPolygons(segments), GREEN);

    expect(core).toHaveLength(2);
    expect(areaOf(core)).toBeCloseTo(3.2, 5);
    expect(coversPoint(core, inOpening)).toBe(false);
  });

  it('a step of 0.15 mm in the face of a long wall does not keep its layers open', () => {
    // As in ISSUE_068 #1499337: the two ends of the step count as one point, which moves the face, but not the wall's area.
    const long: Array<[number, number]> = [[0, 40], [41, 42]], step = 1.5e-4;
    const at = (x: number, y: number): Point2D => ({ x, y });
    const [end, jamb, face, ...rest] = layerBand(long, 0, 0.1, true, false, 8, RED);
    const segments = [
      end, { ...jamb, p0_2d: at(40, step) }, ...rest,
      { ...face, p1_2d: at(1, 0) }, { ...face, p0_2d: at(1, 0), p1_2d: at(1, step) }, { ...face, p0_2d: at(1, step), p1_2d: at(40, step) },
      ...layerBand(long, 0.1, 0.3, false, false, 8, GREEN),
      ...layerBand(long, 0.3, 0.5, false, false, 8, BLUE),
      ...layerBand(long, 0.5, 0.7, false, false, 8, GREEN),
      ...layerBand(long, 0.7, 0.8, false, true, 8, RED),
    ];
    const polys = new PolygonBuilder().buildPolygons(segments), green = byColor(polys, GREEN);

    expect(green).toHaveLength(4);
    expect(areaOf(green)).toBeCloseTo(16.4, 5);
    expect(coversPoint(green, { x: 20, y: 0.4 })).toBe(false);
    expect(areaOf(byColor(polys, BLUE))).toBeCloseTo(8.2, 5);
    expect(coversPoint(polys, { x: 40.5, y: 0.2 })).toBe(false);
  });

  it('a sliver of wall between two touching openings leaves the layers beside it alone', () => {
    // ISSUE_068 #144568: 0.06 mm of wall, its end face split into two pieces.
    const a = 5, b = 5 + 6e-5, mid = (a + b) / 2;
    const at = (x: number, y: number): Point2D => ({ x, y });
    const sliver = (yFace: number, yIn: number, color: [number, number, number, number]): SidedCutSegment[] =>
      [[at(mid, yFace), at(a, yFace)], [at(mid, yFace), at(b, yFace)], [at(a, yFace), at(a, yIn)], [at(b, yFace), at(b, yIn)]]
        .map(([p, q], i) => ({ ...layerBand([LEFT], 0, 1, false, false, 9, color)[0], p0_2d: p, p1_2d: q, reversed: i % 2 === 0 }));
    const segments = [
      ...sliver(0, 0.2, RED),
      ...layerBand([LEFT, RIGHT], 0.0, 0.2, true, false, 9, RED),
      ...layerBand([LEFT, RIGHT], 0.2, 0.6, false, false, 9, GREEN),
      ...layerBand([LEFT, RIGHT], 0.6, 0.8, false, true, 9, BLUE),
    ];
    const outer = byColor(new PolygonBuilder().buildPolygons(segments), RED);

    expect(areaOf(outer)).toBeCloseTo(1.6, 4);
    expect(coversPoint(outer, { x: 4.5, y: 0.1 })).toBe(false);
    expect(coversPoint(outer, { x: 2, y: 0.1 })).toBe(true);
  });
});

describe('PolygonBuilder.buildBasePolygons — opaque section backstop', () => {
  const LEFT: [number, number] = [0, 4];
  const RIGHT: [number, number] = [6, 10];

  it('builds the full closed cross-section per layered entity (both chunks, opening empty)', () => {
    // Same 3-layer opening wall. The base ignores the per-layer split: combining
    // all bands drops the open interfaces and leaves the watertight outer skin,
    // which closes into the two solid chunks — no interface stitching needed.
    const segments = [
      ...layerBand([LEFT, RIGHT], 0.0, 0.2, true, false, 7, RED),
      ...layerBand([LEFT, RIGHT], 0.2, 0.6, false, false, 7, GREEN),
      ...layerBand([LEFT, RIGHT], 0.6, 0.8, false, true, 7, BLUE),
    ];
    const base = new PolygonBuilder().buildBasePolygons(segments);

    expect(base).toHaveLength(2);               // one per solid chunk
    for (const p of base) {
      expect(p.isLayerBase).toBe(true);
      expect(p.color).toBeUndefined();          // colourless ⇒ opaque uniform fill
    }
    // full wall section = 2 chunks × (4 length × 0.8 thickness) = 6.4
    expect(areaOf(base)).toBeCloseTo(6.4, 5);
    expect(coversPoint(base, { x: 5, y: 0.4 })).toBe(false); // opening stays empty
    // and it DOES cover where a layer fill belongs, so a missing layer reads solid
    expect(coversPoint(base, { x: 2, y: 0.4 })).toBe(true);
  });

  it('emits no base for a single-material entity (its normal fill is already solid)', () => {
    const segments = layerBand([[0, 10]], 0, 0.3, true, true, 8, RED);
    expect(new PolygonBuilder().buildBasePolygons(segments)).toHaveLength(0);
  });
});
