/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Walls, slabs, roofs and columns of one material that meet on a plan or a
 * section draw as one cut region: no mitre diagonal at an L corner, no line
 * across a T. Every element keeps its own cut polygon.
 */

import { describe, it, expect } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { Drawing2DGenerator } from './drawing-generator.js';
import { SVGExporter } from './svg-exporter.js';
import { DXFExporter } from './dxf-exporter.js';
import { validateXML } from 'xmllint-wasm';
import { joinLikeCuts } from './index.js';
import type { Drawing2D, DrawingLine, DrawingPolygon, Point2D, Polygon2D, SectionConfig } from './types.js';

/** What a renderer strokes for a polygon (`cutOutlineRuns`, written out so the test also runs where it does not exist). */
const cutOutlineRuns = (p: Drawing2D['cutPolygons'][number]): { points: Point2D[]; closed: boolean }[] =>
  p.outline ?? [p.polygon.outer, ...p.polygon.holes].map((points) => ({ points, closed: true }));
/** The segments a renderer strokes for a polygon. */
const strokeSegments = (p: Drawing2D['cutPolygons'][number]): [Point2D, Point2D][] =>
  cutOutlineRuns(p).flatMap(({ points, closed }) =>
    (closed ? [...points, points[0]] : points).slice(1).map((b, i): [Point2D, Point2D] => [points[i], b]));
/** Whether `p` strokes a vertical run at `x` longer than 0.3 mm. */
const strokesUpright = (p: Drawing2D['cutPolygons'][number], x: number): boolean =>
  strokeSegments(p).some(([a, b]) => Math.abs(a.x - x) < 1e-9 && Math.abs(b.x - x) < 1e-9 && Math.abs(a.y - b.y) > 0.0003);
type LikeCutKey = (p: Drawing2D['cutPolygons'][number]) => string | null | undefined;

type XZ = [number, number];

/** A vertical prism over the convex plan `footprint` (x, z), from y0 to y1. */
function prism(expressId: number, footprint: XZ[], materialId: number | undefined, ifcType = 'IfcWall', y0 = 0, y1 = 3): MeshData {
  const n = footprint.length;
  const positions = new Float32Array([
    ...footprint.flatMap(([x, z]) => [x, y0, z]),
    ...footprint.flatMap(([x, z]) => [x, y1, z]),
  ]);
  const indices: number[] = [];
  for (let i = 1; i + 1 < n; i++) indices.push(0, i + 1, i, n, n + i, n + i + 1);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    indices.push(i, j, n + j, i, n + j, n + i);
  }
  return {
    expressId, ifcType, modelIndex: 0, positions, normals: new Float32Array(positions.length),
    indices: new Uint32Array(indices), color: [0.7, 0.7, 0.7, 1], ...(materialId !== undefined ? { materialId } : {}),
  };
}

/** A box from `min` to `max` (x, y, z), for a section. */
function box(expressId: number, min: [number, number, number], max: [number, number, number], materialId: number, ifcType: string): MeshData {
  return prism(expressId, [[min[0], min[2]], [max[0], min[2]], [max[0], max[2]], [min[0], max[2]]], materialId, ifcType, min[1], max[1]);
}

const PLAN: SectionConfig = {
  plane: { axis: 'y', position: 1.5, flipped: false },
  projectionDepth: 3, includeHiddenLines: false, creaseAngle: 30, scale: 100,
};

async function draw(meshes: MeshData[], likeCuts?: LikeCutKey | false, config: SectionConfig = PLAN): Promise<Drawing2D> {
  const generator = new Drawing2DGenerator();
  await generator.initialize();
  return generator.generate(meshes, config, {
    useGPU: false, includeProjection: false, includeEdges: false, includeHiddenLines: false, mergeLines: false,
    ...(likeCuts !== undefined ? { likeCuts } : {}),
  });
}

/** Every stroked segment of a drawing's cut: its cut lines, and its polygons' outline runs. */
function cutLineSegments(drawing: Drawing2D): [Point2D, Point2D][] {
  return drawing.lines.filter((l) => l.category === 'cut').map((l) => [l.line.start, l.line.end]);
}
function outlineSegments(drawing: Drawing2D): [Point2D, Point2D][] {
  return drawing.cutPolygons.flatMap(strokeSegments);
}
const mid = ([a, b]: [Point2D, Point2D]): Point2D => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const length = (segs: [Point2D, Point2D][]): number => segs.reduce((s, [a, b]) => s + Math.hypot(b.x - a.x, b.y - a.y), 0);

const E = 1e-6;
/** The inside of the L the two mitred walls make: x in [0, 4] by z in [0, 0.2], and x in [0, 0.2] by z in [0, 4]. */
const insideL = (p: Point2D): boolean =>
  (p.x > E && p.x < 4 - E && p.y > E && p.y < 0.2 - E) || (p.x > E && p.x < 0.2 - E && p.y > E && p.y < 4 - E);
/** The inside of the T: x in [0, 4] by z in [0, 0.2], and x in [1.9, 2.1] by z in [0.2, 3] (their shared edge included). */
const insideT = (p: Point2D): boolean =>
  (p.x > E && p.x < 4 - E && p.y > E && p.y < 0.2 - E) || (p.x > 1.9 + E && p.x < 2.1 - E && p.y > E && p.y < 3 - E);

const L_A: XZ[] = [[0, 0], [4, 0], [4, 0.2], [0.2, 0.2]];
const L_B: XZ[] = [[0, 0], [0.2, 0.2], [0.2, 4], [0, 4]];
/** The L's outline: 4 + 4 + 0.2 + 0.2 + 3.8 + 3.8. */
const L_PERIMETER = 16;

describe('like cut faces drawn as one region', () => {
  it('draws no mitre diagonal where two walls of one material meet at an L, and keeps both walls\' polygons', async () => {
    const drawing = await draw([prism(1, L_A, 7), prism(2, L_B, 7)]);

    expect(drawing.cutPolygons.map((p) => p.entityId).sort()).toEqual([1, 2]);
    expect(cutLineSegments(drawing).length).toBeGreaterThan(0);
    expect(cutLineSegments(drawing).filter((s) => insideL(mid(s)))).toEqual([]);
    expect(outlineSegments(drawing).filter((s) => insideL(mid(s)))).toEqual([]);
    expect(length(outlineSegments(drawing))).toBeCloseTo(L_PERIMETER, 6);
    expect(length(cutLineSegments(drawing))).toBeCloseTo(L_PERIMETER, 6);
    // Each wall keeps its fill region whole: only the stroke changes.
    for (const p of drawing.cutPolygons) expect(p.polygon.outer.length).toBeGreaterThanOrEqual(4);
  });

  it('draws no line across a T where a wall butts into another of its material', async () => {
    const drawing = await draw([
      prism(1, [[0, 0], [4, 0], [4, 0.2], [0, 0.2]], 7),
      prism(2, [[1.9, 0.2], [2.1, 0.2], [2.1, 3], [1.9, 3]], 7),
    ]);

    expect(cutLineSegments(drawing).filter((s) => insideT(mid(s)))).toEqual([]);
    expect(outlineSegments(drawing).filter((s) => insideT(mid(s)))).toEqual([]);
    // 8.4 + 6 for the two rectangles, less the 0.2 they share, counted on both.
    expect(length(outlineSegments(drawing))).toBeCloseTo(14, 6);
    expect(length(cutLineSegments(drawing))).toBeCloseTo(14, 6);
  });

  it('keeps the mitre where the two walls are of different materials', async () => {
    const drawing = await draw([prism(1, L_A, 7), prism(2, L_B, 8)]);

    const diagonal = Math.hypot(0.2, 0.2);
    expect(drawing.cutPolygons.every((p) => p.outline === undefined)).toBe(true);
    expect(length(outlineSegments(drawing).filter((s) => insideL(mid(s))))).toBeCloseTo(2 * diagonal, 6);
    expect(length(cutLineSegments(drawing).filter((s) => insideL(mid(s))))).toBeCloseTo(2 * diagonal, 6);
  });

  it('leaves elements without a material, and `likeCuts: false`, drawn one by one', async () => {
    for (const drawing of [
      await draw([prism(1, L_A, undefined), prism(2, L_B, undefined)]),
      await draw([prism(1, L_A, 7), prism(2, L_B, 7)], false),
    ]) {
      expect(drawing.cutPolygons.every((p) => p.outline === undefined)).toBe(true);
      expect(cutLineSegments(drawing).filter((s) => insideL(mid(s))).length).toBeGreaterThan(0);
    }
  });

  it('joins by a host key: elements without a material join when the host says they are alike', async () => {
    const drawing = await draw([prism(1, L_A, undefined), prism(2, L_B, undefined)], (p) => `wall|${p.modelIndex}`);
    expect(cutLineSegments(drawing).filter((s) => insideL(mid(s)))).toEqual([]);
  });

  it('keeps the line between a wall and the slab it stands on, of one material', async () => {
    const section: SectionConfig = { ...PLAN, plane: { axis: 'z', position: 2, flipped: false } };
    const drawing = await draw([
      box(1, [0, 0, 0], [4, 0.2, 4], 7, 'IfcSlab'),
      box(2, [0, 0.2, 0], [0.2, 3, 4], 7, 'IfcWall'),
    ], undefined, section);

    // The wall's foot, x in [0, 0.2] at y = 0.2 (the section draws x, y), stays drawn.
    const foot = cutLineSegments(drawing).filter(([a, b]) => Math.abs(a.y - 0.2) < E && Math.abs(b.y - 0.2) < E && mid([a, b]).x < 0.2);
    expect(length(foot)).toBeGreaterThan(0.2 - E);
    expect(drawing.cutPolygons.every((p) => p.outline === undefined)).toBe(true);
  });

  it('joins a layered wall layer by layer: the layers meet without a mitre, the line between them stays', async () => {
    // Two layered walls at an L, an outer layer (material 11) 0.1 thick and an inner one (12) 0.2 thick, mitred.
    const drawing = await draw([
      prism(1, [[0, 0], [4, 0], [4, 0.1], [0.1, 0.1]], 11),
      prism(1, [[0.1, 0.1], [4, 0.1], [4, 0.3], [0.3, 0.3]], 12),
      prism(2, [[0, 0], [0.1, 0.1], [0.1, 4], [0, 4]], 11),
      prism(2, [[0.1, 0.1], [0.3, 0.3], [0.3, 4], [0.1, 4]], 12),
    ]);

    expect(drawing.cutPolygons).toHaveLength(4);
    const onDiagonal = (s: [Point2D, Point2D]) => Math.abs(s[0].x - s[0].y) < E && Math.abs(s[1].x - s[1].y) < E && Math.abs(s[0].x - s[1].x) > E;
    expect(cutLineSegments(drawing).filter(onDiagonal)).toEqual([]);
    expect(outlineSegments(drawing).filter(onDiagonal)).toEqual([]);
    // Wall 1's line between its layers (z = 0.1, x from 0.1 to 4) is drawn by both layers' outlines, and as its cut lines.
    const between = (segs: [Point2D, Point2D][]) => length(segs.filter(([a, b]) => Math.abs(a.y - 0.1) < E && Math.abs(b.y - 0.1) < E));
    expect(between(outlineSegments(drawing))).toBeCloseTo(2 * 3.9, 6);
    expect(between(cutLineSegments(drawing))).toBeCloseTo(2 * 3.9, 6);
  });
});

describe('like cut faces drawn as one region: review findings', () => {
  const sq = (x0: number, z0: number, x1: number, z1: number): XZ[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
  /** Whether any of `segs` covers the point `p` (a horizontal run at p.y). */
  const covers = (segs: [Point2D, Point2D][], p: Point2D): boolean =>
    segs.some(([a, b]) => Math.abs(a.y - p.y) < E && Math.abs(b.y - p.y) < E && Math.min(a.x, b.x) - E <= p.x && p.x <= Math.max(a.x, b.x) + E);

  it('treats a face inside a big one as interior even when the big face has no edge in its grid cells', async () => {
    // The 20 edges make a three-cell grid; the four small squares sit in its centre cell, the big square's edges do not.
    const drawing = await draw([
      prism(1, sq(0, 0, 100, 100), 7),
      prism(2, sq(40, 40, 41, 41), 7), prism(3, sq(44, 44, 45, 45), 7),
      prism(4, sq(48, 48, 49, 49), 7), prism(5, sq(52, 52, 53, 53), 7),
    ]);
    expect(length(outlineSegments(drawing))).toBeCloseTo(400, 6);
    expect(length(cutLineSegments(drawing))).toBeCloseTo(400, 6);
  });

  it('keeps one outline of two identical thin faces, each narrower than the side sample', async () => {
    // A diamond 0.6 mm across: a 1 mm side sample from a midpoint on its edge crosses it.
    const diamond: XZ[] = [[0, 0], [2, -0.0003], [4, 0], [2, 0.0003]];
    const drawing = await draw([prism(1, diamond, 7), prism(2, diamond, 7)]);
    expect(length(outlineSegments(drawing))).toBeGreaterThan(7.9);
    expect(length(cutLineSegments(drawing))).toBeGreaterThan(7.9);
  });

  it('keeps the line between layers when a like neighbour overlaps the other layer', async () => {
    // Wall 1: material 11 below z = 0.1, material 12 above. Wall 2 (material 11) sits on the line between them, over the 12 layer.
    const drawing = await draw([
      prism(1, sq(0, 0, 4, 0.1), 11), prism(1, sq(0, 0.1, 4, 0.3), 12), prism(2, sq(1, 0.1, 3, 0.2), 11),
    ]);
    const wall1 = drawing.lines.filter((l) => l.category === 'cut' && l.entityId === 1).map((l): [Point2D, Point2D] => [l.line.start, l.line.end]);
    expect(covers(wall1, { x: 2, y: 0.1 })).toBe(true);
  });

  it('still joins two faces when a third lies a contact tolerance away (closure accepts what contact accepts, #13067)', async () => {
    // A and B abut at x 1; C sits 0.2 mm past B, close enough to count as touching it.
    const drawing = await draw([prism(1, sq(0, 0, 1, 1), 7), prism(2, sq(1, 0, 2, 1), 7), prism(3, sq(2.0002, 0, 3.0002, 1), 7)]);
    const onSeamAB = (s: [Point2D, Point2D]) => Math.abs(mid(s).x - 1) < 1e-4 && mid(s).y > E && mid(s).y < 1 - E;
    expect(outlineSegments(drawing).filter(onSeamAB)).toEqual([]);
    expect(cutLineSegments(drawing).filter(onSeamAB)).toEqual([]);
  });

  it('keeps every corner of a joined face thinner than the contact tolerance (#13067)', () => {
    // Two 0.3 mm strips meeting end to end at x 1: A's outline is its other three sides, one open run of four corners.
    const strip = (entityId: number, x0: number, x1: number): DrawingPolygon => ({
      polygon: { outer: [{ x: x0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: 0.0003 }, { x: x0, y: 0.0003 }], holes: [] },
      entityId, ifcType: 'IfcCovering', modelIndex: 0, isCut: true,
    });
    const { polygons } = joinLikeCuts([strip(1, 0, 1), strip(2, 1, 2)], [], () => 'like');
    const runs = polygons[0].outline ?? [];
    expect(runs.map((r) => r.closed)).toEqual([false]);
    expect(runs[0].points.map((p) => [p.x, p.y])).toEqual([[1, 0.0003], [0, 0.0003], [0, 0], [1, 0]]);
  });

  it('keeps the ends of a thin face that lies flush on a like face (#13067)', () => {
    // A 0.4 mm strip under a block: the block's edge grazes the strip's short ends, which still bound it.
    const rect = (entityId: number, y0: number, y1: number): DrawingPolygon => ({
      polygon: { outer: [{ x: 0, y: y0 }, { x: 1, y: y0 }, { x: 1, y: y1 }, { x: 0, y: y1 }], holes: [] },
      entityId, ifcType: 'IfcCovering', modelIndex: 0, isCut: true,
    });
    const { polygons } = joinLikeCuts([rect(1, 0, 0.0004), rect(2, 0.0004, 1)], [], () => 'like');
    for (const x of [0, 1]) expect(strokesUpright(polygons[0], x)).toBe(true);
  });

  it('keeps a face edge that only grazes a like face, in either order (#13067)', () => {
    // The quad's 0.4 mm edge at x 0.5 ends on the square's bottom edge, crossing it, not running along it.
    const square: Polygon2D = { outer: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }], holes: [] };
    const quad: Polygon2D = { outer: [{ x: 0.5, y: -0.0004 }, { x: 2, y: -2 }, { x: 2, y: -1 }, { x: 0.5, y: 0 }], holes: [] };
    const face = (entityId: number, polygon: Polygon2D): DrawingPolygon => ({ polygon, entityId, ifcType: 'IfcWall', modelIndex: 0, isCut: true });
    for (const order of [[square, quad], [quad, square]]) {
      const { polygons } = joinLikeCuts(order.map((p, i) => face(i + 1, p)), [], () => 'like');
      expect(strokesUpright(polygons[order.indexOf(quad)], 0.5)).toBe(true);
    }
  });

  it('keeps a short face edge that leaves a like face at an angle, in either order (#13067)', () => {
    // g overlaps the square; its 0.4 mm edge from (0.5, 0) heads down at 30° outside it, so it bounds the union.
    const square: Polygon2D = { outer: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }], holes: [] };
    const tip = { x: 0.5 + 0.0004 * Math.cos(Math.PI / 6), y: -0.0004 * Math.sin(Math.PI / 6) };
    const g: Polygon2D = { outer: [{ x: 0.5, y: 0 }, tip, { x: 2, y: -1 }, { x: 2, y: 0.5 }], holes: [] };
    const face = (entityId: number, polygon: Polygon2D): DrawingPolygon => ({ polygon, entityId, ifcType: 'IfcWall', modelIndex: 0, isCut: true });
    const edgeMid = { x: (0.5 + tip.x) / 2, y: tip.y / 2 };
    for (const order of [[square, g], [g, square]]) {
      const { polygons } = joinLikeCuts(order.map((p, i) => face(i + 1, p)), [], () => 'like');
      const joined = polygons[order.indexOf(g)];
      expect(joined.outline).toBeDefined();
      expect(strokeSegments(joined).map(mid).some((m) => Math.hypot(m.x - edgeMid.x, m.y - edgeMid.y) < 1e-9)).toBe(true);
    }
  });

  it('drops the piece of an edge that crosses a thin like face, in either order (#13067)', () => {
    // A 0.4 mm strip crossed by a triangle's 30° edge (the strip is too thin for its 1 mm side probes to land in, so
    // only its midpoint says the piece is inside) and by a rectangle's upright edge (both probes land in the strip).
    const strip: Polygon2D = { outer: [{ x: 0, y: 0 }, { x: 2.5, y: 0 }, { x: 2.5, y: 0.0004 }, { x: 0, y: 0.0004 }], holes: [] };
    const slanted: Polygon2D = { outer: [{ x: 1, y: -0.5 }, { x: 2.732, y: 0.5 }, { x: 1, y: 0.5 }], holes: [] };
    const upright: Polygon2D = { outer: [{ x: 1, y: -0.5 }, { x: 1.5, y: -0.5 }, { x: 1.5, y: 0.5 }, { x: 1, y: 0.5 }], holes: [] };
    const face = (entityId: number, polygon: Polygon2D): DrawingPolygon => ({ polygon, entityId, ifcType: 'IfcWall', modelIndex: 0, isCut: true });
    for (const other of [slanted, upright]) {
      for (const order of [[strip, other], [other, strip]]) {
        const { polygons } = joinLikeCuts(order.map((p, i) => face(i + 1, p)), [], () => 'like');
        const joined = polygons[order.indexOf(other)];
        expect(joined.outline).toBeDefined();
        expect(strokeSegments(joined).map(mid).filter((m) => m.x > 0 && m.x < 2.5 && m.y > 1e-5 && m.y < 0.0004 - 1e-5)).toEqual([]);
      }
    }
  });

  it('keeps an outline edge\'s cut line that only lies near a seam, and trims the seam (#13067)', () => {
    // A and B share the shallow diagonal (0,0)–(1,0.0003), which comes within 0.3 mm of A's bottom edge.
    const A: Polygon2D = { outer: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 0.0003 }, { x: 1, y: 0.0003 }], holes: [] };
    const B: Polygon2D = { outer: [{ x: 0, y: 0 }, { x: 1, y: 0.0003 }, { x: 1, y: 4 }, { x: 0, y: 4 }], holes: [] };
    const face = (entityId: number, polygon: Polygon2D): DrawingPolygon => ({ polygon, entityId, ifcType: 'IfcWall', modelIndex: 0, isCut: true });
    const cut = (entityId: number, start: Point2D, end: Point2D): DrawingLine =>
      ({ line: { start, end }, category: 'cut', visibility: 'visible', entityId, ifcType: 'IfcWall', modelIndex: 0, depth: 0 });
    const bottom = cut(1, { x: 0, y: 0 }, { x: 4, y: 0 });
    const seam = cut(1, { x: 0, y: 0 }, { x: 1, y: 0.0003 });
    const segs = (lines: DrawingLine[]) => lines.map((l): [Point2D, Point2D] => [l.line.start, l.line.end]);
    const onBottom = (l: DrawingLine) => l.line.start.y === 0 && l.line.end.y === 0;
    // Joined, only the bottom's line is left, whole.
    const joined = joinLikeCuts([face(1, A), face(2, B)], [bottom, seam], () => 'like');
    expect(joined.polygons.every((p) => p.outline)).toBe(true);
    expect(joined.cutLines.every(onBottom)).toBe(true);
    expect(length(segs(joined.cutLines))).toBeCloseTo(4, 6);
  });

  it('gives each trimmed piece of a sloped line the depth at its own ends (#13067)', () => {
    const face = (entityId: number, x0: number, x1: number): DrawingPolygon => ({
      polygon: { outer: [{ x: x0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: 1 }, { x: x0, y: 1 }], holes: [] },
      entityId, ifcType: 'IfcWall', modelIndex: 0, isCut: true,
    });
    // A's line runs along the A–B seam (y 0..1) and past it both ways, its depth rising 0 → 3 over y -1 → 2.
    const line: DrawingLine = {
      line: { start: { x: 1, y: -1 }, end: { x: 1, y: 2 } }, category: 'cut', visibility: 'visible',
      entityId: 1, ifcType: 'IfcWall', modelIndex: 0, depth: 0, depthEnd: 3,
    };
    const { trim } = joinLikeCuts([face(1, 0, 1), face(2, 1, 2)], [], () => 'like');
    const pieces = trim([line]).map((l) => [l.line.start.y, l.line.end.y, l.depth, l.depthEnd ?? l.depth]);
    expect(pieces).toHaveLength(2);
    for (const [y0, y1, d0, d1] of pieces) {
      expect(d0).toBeCloseTo(y0 + 1);
      expect(d1).toBeCloseTo(y1 + 1);
    }
  });

  it('does not let the line merger bridge a trimmed T contact narrower than its gap', async () => {
    const generator = new Drawing2DGenerator();
    await generator.initialize();
    const drawing = await generator.generate([
      prism(1, sq(0, 0, 4, 0.2), 7), prism(2, sq(1.9975, 0.2, 2.0025, 3), 7),
    ], PLAN, { useGPU: false, includeProjection: false, includeEdges: false, includeHiddenLines: false });
    expect(covers(cutLineSegments(drawing), { x: 2, y: 0.2 })).toBe(false);
  });
});

describe('exporters stroke a joined cut by its outline', () => {
  it('SVG strokes a joined polygon\'s outline runs, not its ring, and keeps its fill per element', async () => {
    const joined = new SVGExporter().export(await draw([prism(1, L_A, 7), prism(2, L_B, 7)]), { showHatching: true });
    const apart = new SVGExporter().export(await draw([prism(1, L_A, 7), prism(2, L_B, 7)], false), { showHatching: true });

    const outlinePaths = (svg: string) => [...svg.matchAll(/<path d="([^"]*)" fill="none"[^>]*data-ifc-outline/g)].map((m) => m[1]);
    expect(outlinePaths(apart)).toEqual([]);
    expect(outlinePaths(joined)).toHaveLength(2);
    // Each wall's fill is still its own element's path, unstroked.
    expect([...joined.matchAll(/stroke="none"\s+data-entity-id="(\d+)"/g)].map((m) => m[1]).sort()).toEqual(['1', '2']);
  });

  it('SVG separates every attribute of a joined polygon\'s fill and outline paths, with or without an entity id (#13067)', async () => {
    const drawing = await draw([prism(1, L_A, 7), prism(2, L_B, 7)]);
    // Without a finite entity id the paths drop data-entity-id; the attribute before data-ifc-type keeps its space.
    const noId = { ...drawing, cutPolygons: drawing.cutPolygons.map((p, i) => (i === 0 ? { ...p, entityId: Number.NaN } : p)) };
    for (const [d, first] of [[drawing, 'data-entity-id'], [noId, 'data-ifc-type']] as const) {
      const svg = new SVGExporter().export(d, { showHatching: true });
      expect(svg).toContain(`stroke="none" ${first}=`);
      expect(svg).toMatch(new RegExp(`stroke-linecap="round" ${first}=[^>]*data-ifc-outline="joined"`));
      const { valid, errors } = await validateXML({ xml: [{ fileName: 'joined.svg', contents: svg }], normalization: 'format' });
      expect(errors.map((e) => e.message)).toEqual([]);
      expect(valid).toBe(true);
    }
  });

  it('DXF writes no fill boundary across the joint', async () => {
    const drawing = await draw([prism(1, L_A, 7), prism(2, L_B, 7)]);
    /** The IFC-FILL polyline edges as long as the mitre (no other edge of the L is). */
    const mitres = (d: Drawing2D) => new DXFExporter().export(d, { showHatching: true }).split('0\nPOLYLINE\n8\nIFC-FILL\n').slice(1).flatMap((entity) => {
      const body = entity.split('0\nSEQEND')[0];
      const pts = [...body.matchAll(/VERTEX\n8\nIFC-FILL\n10\n(\S+)\n20\n(\S+)\n/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
      const closed = /\n70\n1\n/.test(body.split('0\nVERTEX')[0]);
      const edges = pts.slice(1).map((p, i) => [pts[i], p]);
      if (closed) edges.push([pts[pts.length - 1], pts[0]]);
      return edges.filter(([a, b]) => Math.abs(Math.hypot(b.x - a.x, b.y - a.y) - Math.hypot(0.2, 0.2)) < 1e-4);
    });
    expect(mitres(drawing)).toEqual([]);
    // Bounded by its whole ring instead, each wall writes its mitre edge.
    expect(mitres({ ...drawing, cutPolygons: drawing.cutPolygons.map(({ outline: _outline, ...p }) => p) })).toHaveLength(2);
  });
});
