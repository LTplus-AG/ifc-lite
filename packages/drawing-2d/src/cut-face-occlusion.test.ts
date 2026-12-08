/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A cut face hides the projected lines behind it, and only the parts strictly inside it: those are left out, not dashed. */

import { describe, expect, it } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { dropInsideCutFaces } from './cut-face-occlusion.js';
import { Drawing2DGenerator } from './drawing-generator.js';
import type { DrawingLine, DrawingPolygon, SectionConfig } from './types.js';

/** A 0.3 m wall cut 3 m high, with a hole 1..2 m up (a face with an opening through it seen face-on). */
const face = (ifcType = 'IfcWall', holes = true): DrawingPolygon => ({
  polygon: {
    outer: [{ x: 0, y: 0 }, { x: 0.3, y: 0 }, { x: 0.3, y: 3 }, { x: 0, y: 3 }],
    holes: holes ? [[{ x: 0.1, y: 1 }, { x: 0.1, y: 2 }, { x: 0.2, y: 2 }, { x: 0.2, y: 1 }]] : [],
  },
  entityId: 1, ifcType, modelIndex: 0, isCut: true,
});

const line = (x0: number, y0: number, x1: number, y1: number, extra: Partial<DrawingLine> = {}): DrawingLine => ({
  line: { start: { x: x0, y: y0 }, end: { x: x1, y: y1 } },
  category: 'projection', visibility: 'visible', entityId: 2, ifcType: 'IfcWindow', modelIndex: 0, depth: 0.15, ...extra,
});

describe('dropInsideCutFaces', () => {
  it('leaves out a line inside the face, keeps one outside it and one on its outline', () => {
    const outside = line(1, 0, 1, 3), onOutline = line(0.3, 0.5, 0.3, 2.5);
    expect(dropInsideCutFaces([line(0.05, 0.2, 0.25, 0.2), outside, onOutline], [face()])).toEqual([outside, onOutline]);
  });

  it('leaves out a hidden line inside the face too, so no dash prints over the cut fill', () => {
    const behindSomething = line(1, 0.2, 1, 0.8, { visibility: 'hidden' });
    expect(dropInsideCutFaces([line(0.05, 0.2, 0.25, 0.2, { visibility: 'hidden' }), behindSomething], [face()])).toEqual([behindSomething]);
  });

  it('splits a line that crosses the face and keeps the pieces outside it, with the depth of each where it lies', () => {
    const out = dropInsideCutFaces([line(-1, 0.5, 1, 0.5, { depth: 0.1, depthEnd: 0.3 })], [face()]);
    expect(out.map((l) => [l.visibility, l.line.start.x, l.line.end.x])).toEqual([
      ['visible', -1, 0], ['visible', expect.closeTo(0.3, 9), 1],
    ]);
    expect(out[0].depth).toBeCloseTo(0.1, 9);
    expect(out[0].depthEnd).toBeCloseTo(0.2, 9);
    expect(out[1].depth).toBeCloseTo(0.23, 9);
    expect(out[1].depthEnd).toBeCloseTo(0.3, 9);
  });

  it('does not hide what is seen through a hole in the face', () => {
    const out = dropInsideCutFaces([line(0.15, 0.5, 0.15, 2.5)], [face()]);
    expect(out.map((l) => [l.visibility, l.line.start.y, l.line.end.y])).toEqual([['visible', 1, 2]]);
  });

  const layer = (x0: number, x1: number): DrawingPolygon => ({
    polygon: { outer: [{ x: x0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: 3 }, { x: x0, y: 3 }], holes: [] },
    entityId: 1, ifcType: 'IfcWall', modelIndex: 0, isCut: true,
  });

  it('leaves out a line on the seam between two cut faces, solid on both sides, and keeps the outline of the two', () => {
    const outline = line(0, 0.5, 0, 2.5), beyond = line(0.1, 3, 0.1, 4);
    const out = dropInsideCutFaces([line(0.1, 0.5, 0.1, 2.5, { visibility: 'hidden' }), outline, line(0.1, 2, 0.1, 4)], [layer(0, 0.1), layer(0.1, 0.3)]);
    expect(out).toEqual([outline, { ...beyond, depth: expect.closeTo(0.15, 9) }]);
  });

  it('finds the face on the far side of a seam that starts a rounding error past the line', () => {
    expect(dropInsideCutFaces([line(0.1, 0.5, 0.1, 2.5, { visibility: 'hidden' })], [layer(0, 0.1), layer(0.1000001, 0.3)])).toEqual([]);
  });

  it('draws no sliver a hair long where a line starts just off the face: the line merger would take it for any line of its element', () => {
    const out = dropInsideCutFaces([line(-0.00005, 0.5, 1, 0.5)], [face()]);
    expect(out.map((l) => [l.line.start.x, l.line.end.x])).toEqual([[expect.closeTo(0.3, 9), 1]]);
  });

  it('leaves cut lines, lines on the plane and the faces of rooms and openings alone', () => {
    const lines = [line(0.05, 0.2, 0.25, 0.2, { category: 'cut' }), line(0.05, 0.3, 0.25, 0.3, { depth: 0 })];
    expect(dropInsideCutFaces(lines, [face()])).toEqual(lines);
    const behind = [line(0.05, 0.2, 0.25, 0.2)];
    expect(dropInsideCutFaces(behind, [face('IfcSpace', false), face('IfcOpeningElement', false)])).toEqual(behind);
  });

  it('gives the same answer for many faces as for few: the grid finds every face a line meets', () => {
    const faces = Array.from({ length: 60 }, (_, i) => ({ ...face('IfcWall', false), entityId: i, polygon: {
      outer: [{ x: i * 2, y: 0 }, { x: i * 2 + 1, y: 0 }, { x: i * 2 + 1, y: 1 }, { x: i * 2, y: 1 }], holes: [] } }));
    const out = dropInsideCutFaces([line(0, 0.5, 120, 0.5)], faces);
    expect(out.map((l) => [l.line.start.x, l.line.end.x])).toEqual(
      Array.from({ length: 59 }, (_, i) => [i * 2 + 1, i * 2 + 2]).concat([[119, 120]]).map(([a, b]) => [expect.closeTo(a, 9), expect.closeTo(b, 9)]),
    );
  });
});

function boxMesh(expressId: number, min: [number, number, number], max: [number, number, number]): MeshData {
  const [x0, y0, z0] = min, [x1, y1, z1] = max;
  const positions = new Float32Array([x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1]);
  const indices = new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]);
  return { expressId, ifcType: 'IfcWall', modelIndex: 0, positions, normals: new Float32Array(positions.length), indices, color: [1, 1, 1, 1] };
}

describe('generate() with a cut face', () => {
  const config: SectionConfig = {
    plane: { axis: 'z', position: 0, flipped: false },
    projectionDepth: 20, projectionBelowDepth: 20, projectionAboveDepth: 0.001,
    includeHiddenLines: true, creaseAngle: 30, scale: 100,
  };

  it('draws no dashed line over the cut fill of a wall, and keeps the lines beside it', async () => {
    // The plane cuts the wall (id 1) at 0..10 by 0..10. Beneath it, a box (id 2) lies inside that footprint, behind the wall's
    // own underside, and another (id 3) lies beside it.
    const meshes = [boxMesh(1, [0, 0, -1], [10, 10, 1]), boxMesh(2, [2, 2, -3], [4, 4, -1.5]), boxMesh(3, [12, 2, -3], [14, 4, -1.5])];
    const generator = new Drawing2DGenerator();
    await generator.initialize();
    const drawing = await generator.generate(meshes, config, { useGPU: false, mergeLines: false, includeProjection: true, includeEdges: true, includeHiddenLines: true });
    expect(drawing.cutPolygons.map((p) => p.entityId)).toEqual([1]);
    const projected = (id: number) => drawing.lines.filter((l) => l.category === 'projection' && l.entityId === id);
    expect(projected(3).length).toBeGreaterThan(0);
    expect(projected(2)).toEqual([]);
  });

  /** The projected lines of `id` whose run along the plane covers `(x, y)`, the point being strictly inside a run. */
  const covering = (lines: DrawingLine[], id: number, x: number, y: number) =>
    lines.filter((l) => l.category === 'projection' && l.entityId === id && Math.abs(l.line.start.y - y) < 1e-6 && Math.abs(l.line.end.y - y) < 1e-6
      && Math.min(l.line.start.x, l.line.end.x) < x && Math.max(l.line.start.x, l.line.end.x) > x);

  it.each([false, true])('leaves no line across a cut face narrower than the merge gap (mergeLines: %s)', async (mergeLines) => {
    // A 5 mm wall is cut at x 0..0.005; a box above it runs across it, so its edges on either side line up and are 5 mm apart.
    // Overhead lines are not classified, so each edge is one run of one visibility the merger can join.
    const meshes = [boxMesh(1, [0, 0, -1], [0.005, 10, 1]), boxMesh(2, [-1, 2, 1.5], [1, 4, 2.5])];
    const generator = new Drawing2DGenerator();
    await generator.initialize();
    const drawing = await generator.generate(meshes, { ...config, projectionAboveDepth: 5 }, { useGPU: false, mergeLines, includeProjection: true, includeEdges: true, includeHiddenLines: true });
    expect(drawing.cutPolygons.map((p) => p.entityId)).toEqual([1]);
    expect(covering(drawing.lines, 2, -0.5, 2).length).toBeGreaterThan(0);
    expect(covering(drawing.lines, 2, 0.5, 2).length).toBeGreaterThan(0);
    expect(covering(drawing.lines, 2, 0.0025, 2)).toEqual([]);
    expect(covering(drawing.lines, 2, 0.0025, 4)).toEqual([]);
  });

  it('draws no overhead dashed line over the cut fill of a wall', async () => {
    // The plane cuts the wall at z 0 and a box (id 2) lies above it, inside its footprint, in the overhead band.
    const meshes = [boxMesh(1, [0, 0, -1], [10, 10, 1]), boxMesh(2, [2, 2, 1.5], [4, 4, 2.5]), boxMesh(3, [12, 2, 1.5], [14, 4, 2.5])];
    const generator = new Drawing2DGenerator();
    await generator.initialize();
    const overhead = { ...config, projectionAboveDepth: 5 };
    const drawing = await generator.generate(meshes, overhead, { useGPU: false, mergeLines: false, includeProjection: true, includeEdges: true, includeHiddenLines: true });
    const projected = (id: number) => drawing.lines.filter((l) => l.category === 'projection' && l.entityId === id);
    expect(projected(3).length).toBeGreaterThan(0);
    expect(projected(2)).toEqual([]);
  });
});
