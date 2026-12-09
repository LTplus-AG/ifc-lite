/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A generated drawing draws no projected, hidden or overhead line over a cut face. Reached through the generator only, so these
 * tests load against a tree without `cut-face-occlusion.ts` and fail there; its unit tests are in `cut-face-occlusion.test.ts`.
 */

import { describe, expect, it } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { Drawing2DGenerator } from './drawing-generator.js';
import type { DrawingLine, SectionConfig } from './types.js';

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

  it.each([false, true])('leaves no line of a fold touching the plane across a cut face (mergeLines: %s)', async (mergeLines) => {
    // A sheet (id 2) folded down from the plane at x -1 and 11 to 1 m below it at x 5: its long edges run 0 -> 1 -> 0 m deep in
    // two collinear pieces. Merged, those pieces keep only their outer depths (0 and 0) and read as a line on the plane.
    const positions = new Float32Array([-1, 4, 0, 5, 4, -1, 5, 6, -1, -1, 6, 0, 11, 4, 0, 11, 6, 0]);
    const indices = new Uint32Array([0, 1, 2, 0, 2, 3, 1, 4, 5, 1, 5, 2]);
    const fold: MeshData = { expressId: 2, ifcType: 'IfcPlate', modelIndex: 0, positions, normals: new Float32Array(positions.length), indices, color: [1, 1, 1, 1] };
    const generator = new Drawing2DGenerator();
    await generator.initialize();
    const drawing = await generator.generate([boxMesh(1, [0, 0, -1], [10, 10, 1]), fold], config, { useGPU: false, mergeLines, includeProjection: true, includeEdges: true, includeHiddenLines: false });
    expect(drawing.cutPolygons.map((p) => p.entityId)).toEqual([1]);
    expect(covering(drawing.lines, 2, -0.5, 4).length).toBeGreaterThan(0);
    expect(covering(drawing.lines, 2, 3, 4)).toEqual([]);
    expect(covering(drawing.lines, 2, 7, 4)).toEqual([]);
  });
});
