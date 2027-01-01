/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What `LayerCheck` takes for possible fills of a layered part, on cuts of the real cutter (#16118). */

import { describe, it, expect } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { LayerCheck } from './polygon-layer-check.js';
import { PolygonBuilder } from './polygon-builder.js';
import type { SidedCutSegment } from './polygon-cut-sides.js';
import { SectionCutter } from './section-cutter.js';
import type { DrawingPolygon, Point2D, SectionPlaneConfig } from './types.js';

type XYZ = [number, number, number];
type Color = [number, number, number, number];

const PLAN: SectionPlaneConfig = { axis: 'y', position: 1, flipped: false };

/** A wall 4 x 2 m, `depths` the planes of its layers: one mesh each, open where two layers meet. */
function wall(depths: number[], origin: XYZ = [0, 0, 0]): MeshData[] {
  return depths.slice(1).map((z1, i) => {
    const z0 = depths[i], faces: XYZ[][] = [];
    const p = (x: number, y: number, z: number): XYZ => [x, y, z];
    faces.push([p(0, 0, z0), p(0, 0, z1), p(0, 2, z1), p(0, 2, z0)], [p(4, 0, z0), p(4, 2, z0), p(4, 2, z1), p(4, 0, z1)]);
    faces.push([p(0, 0, z0), p(4, 0, z0), p(4, 0, z1), p(0, 0, z1)], [p(0, 2, z0), p(0, 2, z1), p(4, 2, z1), p(4, 2, z0)]);
    if (i === 0) faces.push([p(0, 0, z0), p(0, 2, z0), p(4, 2, z0), p(4, 0, z0)]);
    if (i === depths.length - 2) faces.push([p(0, 0, z1), p(4, 0, z1), p(4, 2, z1), p(0, 2, z1)]);
    const positions = faces.flat(2);
    return {
      expressId: 7, ifcType: 'IfcWall', modelIndex: 0, origin, materialId: i, color: [i / 10, 0, 0, 1] as Color,
      positions: new Float32Array(positions), normals: new Float32Array(positions.length),
      indices: new Uint32Array(faces.flatMap((_, k) => [0, 1, 2, 0, 2, 3].map((v) => v + k * 4))),
    };
  });
}

const cut = (meshes: MeshData[], plane = PLAN): SidedCutSegment[] => {
  const cutter = new SectionCutter(plane);
  return meshes.flatMap((mesh) => cutter.cutSingleMesh(mesh).segments);
};

const fill = (outer: Point2D[], holes: Point2D[][] = []): DrawingPolygon =>
  ({ polygon: { outer, holes }, entityId: 7, ifcType: 'IfcWall', modelIndex: 0, isCut: true });
const box = (x0: number, x1: number, y0: number, y1: number): Point2D[] =>
  [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

const layersOf = (polygons: DrawingPolygon[]): DrawingPolygon[][] =>
  [...new Set(polygons.map((p) => p.materialId))].map((id) => polygons.filter((p) => p.materialId === id));

describe('LayerCheck', () => {
  const tilt = Math.SQRT1_2;
  it.each<[string, SectionPlaneConfig]>([
    ['a plan', PLAN],
    ['a flipped plan', { ...PLAN, flipped: true }],
    ['a section along the wall', { axis: 'z', position: 0.1, flipped: false }],
    ['a section across it', { axis: 'x', position: 1.5, flipped: false }],
    ['a tilted plane', {
      axis: 'y', position: 0, flipped: false,
      customPlane: {
        normal: { x: tilt, y: tilt, z: 0 }, distance: 2, origin: { x: 0, y: 0, z: 0 },
        tangent: { x: 0, y: 0, z: 1 }, bitangent: { x: tilt, y: -tilt, z: 0 },
      },
    }],
  ])('%s: the cutter says on which side of each line the part is, and right fills pass', (_, plane) => {
    const meshes = wall([0, 0.05, 0.2, 0.3]), segments = cut(meshes, plane);
    const check = new LayerCheck(segments, 1e-4);
    const layers = layersOf(new PolygonBuilder().buildPolygons(segments));

    expect(check.possible).toBe(true);
    expect(check.passes(layers)).toBe(true);
    if (layers.length > 1) expect(check.passes(layers.slice(1))).toBe(false);
  });

  it('a part 50 km from the origin passes too', () => {
    const segments = cut(wall([0, 0.05, 0.2, 0.3], [50_000, 0, -50_000]));
    expect(new LayerCheck(segments, 1e-4).passes(layersOf(new PolygonBuilder().buildPolygons(segments)))).toBe(true);
  });

  const segments = cut(wall([0, 0.1, 0.2]));
  const check = new LayerCheck(segments, 1e-4);

  it('sees 2 cm² too little on a wall with 8.4 m of cut lines, but not the 0.5 cm² of rounding', () => {
    expect(check.passes([[fill(box(0, 4, 0, 0.1))], [fill(box(0, 4, 0.1, 0.2 - 5e-5))]])).toBe(false);
    expect(check.passes([[fill(box(0, 4, 0, 0.1))], [fill(box(0, 4, 0.1, 0.2 - 1.25e-5))]])).toBe(true);
  });

  it('sees a line there and back where the cut has none, and lets one on a cut line pass', () => {
    const upper = [fill(box(0, 4, 0.1, 0.2))];
    const spike = (x: number, y: number): Point2D[] => [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 0.1 }, { x, y }, { x: 4, y: 0.1 }, { x: 0, y: 0.1 }];
    expect(check.passes([[fill(spike(4, 0.2))], upper])).toBe(true); // up the end of the other layer
    expect(check.passes([[fill(spike(3.9, 0.2))], upper])).toBe(false);
    expect(check.passes([[fill([...box(0, 4, 0, 0.1)])], [fill(box(0, 2, 0.1, 0.2)), fill(box(2, 4, 0.1, 0.2))]])).toBe(false);
  });

  it('knows a fill that is none: a layer covered by another one, its own ring crossed', () => {
    const crossed = [{ x: 0, y: 0.1 }, { x: 4, y: 0.2 }, { x: 4, y: 0.1 }, { x: 0, y: 0.2 }];
    const layers = [[fill(box(0, 4, 0, 0.2))], [fill(crossed)]];
    expect(check.passes(layers)).toBe(true);
    expect(check.hasThinFill(layers)).toBe(true);
    expect(check.hasThinFill([[fill(box(0, 4, 0, 0.1))], [fill(box(0, 4, 0.1, 0.2))]])).toBe(false);
  });

  it('measures holes and thin fills as well 2,900 km from the origin as at it', () => {
    for (const [dx, dy] of [[0, 0], [2_600_000, 1_200_000]]) {
      const at = (ring: Point2D[]): Point2D[] => ring.map((p) => ({ x: p.x + dx, y: p.y + dy }));
      const lines = (ring: Point2D[], reversed: boolean): SidedCutSegment[] => at(ring).map((p, i, all) => {
        const q = all[(i + 1) % all.length];
        return { p0: { ...p, z: 0 }, p1: { ...q, z: 0 }, p0_2d: p, p1_2d: q, entityId: 7, ifcType: 'IfcWall', modelIndex: 0, reversed };
      });
      // 0.5 x 0.3 m with a hole of 20 x 20 mm, the upper 20 mm another layer.
      const hole = box(0.1, 0.12, 0.1, 0.12), lower = at(box(0, 0.5, 0, 0.28)), upper = at(box(0, 0.5, 0.28, 0.3));
      const part = new LayerCheck([...lines(box(0, 0.5, 0, 0.3), false), ...lines(hole, true)], 1e-4);

      expect(part.trusted()).toBe(true);
      expect(part.passes([[fill(lower, [at(hole)])], [fill(upper)]])).toBe(true);
      expect(part.passes([[fill(lower)], [fill(upper)]])).toBe(false);
      expect(part.hasThinFill([[fill(lower, [at(hole)])], [fill(upper)]])).toBe(false);
      expect(part.hasThinFill([[fill(lower)], [fill(at(box(0, 0.5, 0.28, 0.28004)))]])).toBe(true);
    }
  });

  it('can say nothing about segments without a side, and rejects a part with a face turned round', () => {
    expect(new LayerCheck(segments.map(({ reversed: _, ...s }) => s), 1e-4).possible).toBe(false);
    const turned = new LayerCheck(segments.map((s, i) => (i === segments.length - 1 ? { ...s, reversed: !s.reversed } : s)), 1e-4);
    expect(turned.passes([[fill(box(0, 4, 0, 0.1))], [fill(box(0, 4, 0.1, 0.2))]])).toBe(false);
  });
});
