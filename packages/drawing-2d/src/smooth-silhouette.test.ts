/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The outline of a curved surface (`smooth-silhouette.ts`): a round column, a
 * pipe and a curved strip, drawn through the mesh silhouette path of
 * `Drawing2DGenerator.generate` (no outline provider), as on a custom plane.
 */

import { describe, it, expect } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { Drawing2DGenerator } from './drawing-generator.js';
import { EdgeExtractor } from './edge-extractor.js';
import type { Drawing2D, DrawingLine, SectionConfig } from './types.js';

const OPTIONS = { useGPU: false, mergeLines: true, includeProjection: true, includeEdges: true, includeHiddenLines: true } as const;

function mesh(expressId: number, positions: number[], indices: number[], ifcType = 'IfcColumn'): MeshData {
  return {
    expressId, ifcType, modelIndex: 0, positions: new Float32Array(positions),
    normals: new Float32Array(positions.length), indices: new Uint32Array(indices), color: [1, 1, 1, 1],
  };
}

/**
 * A vertical tube of `n` sides round the y axis from y = 0 to `h`, outward wound; with `inner`, a pipe with that bore.
 * `phase` turns the corners by that fraction of a side: 0.5 puts a side exactly edge-on seen along z.
 */
function tube(expressId: number, n: number, r: number, h: number, phase = 0, inner?: number): MeshData {
  const pos: number[] = [];
  const idx: number[] = [];
  const ring = (radius: number): number => {
    const first = pos.length / 3;
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * (i + phase)) / n;
      pos.push(radius * Math.cos(a), 0, radius * Math.sin(a), radius * Math.cos(a), h, radius * Math.sin(a));
    }
    return first;
  };
  const o = ring(r);
  const at = (base: number, i: number, top: number) => base + 2 * (i % n) + top;
  for (let i = 0; i < n; i++) idx.push(at(o, i, 0), at(o, i + 1, 1), at(o, i + 1, 0), at(o, i, 0), at(o, i, 1), at(o, i + 1, 1));
  if (inner === undefined) {
    const c = pos.length / 3;
    pos.push(0, 0, 0, 0, h, 0);
    for (let i = 0; i < n; i++) idx.push(c, at(o, i, 0), at(o, i + 1, 0), c + 1, at(o, i + 1, 1), at(o, i, 1));
  } else {
    const b = ring(inner);
    for (let i = 0; i < n; i++) {
      idx.push(at(b, i, 0), at(b, i + 1, 0), at(b, i + 1, 1), at(b, i, 0), at(b, i + 1, 1), at(b, i, 1)); // bore, facing the axis
      idx.push(at(o, i, 0), at(o, i + 1, 0), at(b, i + 1, 0), at(o, i, 0), at(b, i + 1, 0), at(b, i, 0)); // bottom
      idx.push(at(o, i, 1), at(b, i + 1, 1), at(o, i + 1, 1), at(o, i, 1), at(b, i, 1), at(b, i + 1, 1)); // top
    }
  }
  return mesh(expressId, pos, idx);
}

/** An axis-aligned box between world corners `min` and `max`, outward wound. */
function box(expressId: number, min: [number, number, number], max: [number, number, number]): MeshData {
  const [x0, y0, z0] = min, [x1, y1, z1] = max;
  return mesh(expressId, [x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1], [
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
  ], 'IfcWall');
}

/** An elevation looking along -z from z = 5. */
function elevation(position = 5): SectionConfig {
  return {
    plane: { axis: 'z', position, flipped: false },
    projectionDepth: 20, projectionBelowDepth: 20, projectionAboveDepth: 0.001,
    includeHiddenLines: true, creaseAngle: 30, scale: 100,
  };
}

async function draw(meshes: MeshData[], position?: number, clipProjectionBands = false): Promise<Drawing2D> {
  const generator = new Drawing2DGenerator();
  await generator.initialize();
  try {
    return await generator.generate(meshes, { ...elevation(position), clipProjectionBands }, OPTIONS);
  } finally {
    generator.dispose();
  }
}

/** The projection lines of entity `id` running up the drawing (x constant), as `x/visibility`. */
function verticals(drawing: Drawing2D, id: number): Array<{ x: number; visibility: DrawingLine['visibility']; length: number }> {
  return drawing.lines
    .filter((l) => l.category === 'projection' && l.entityId === id && Math.abs(l.line.start.x - l.line.end.x) < 1e-6)
    .map((l) => ({ x: l.line.start.x, visibility: l.visibility, length: Math.abs(l.line.end.y - l.line.start.y) }))
    .sort((a, b) => a.x - b.x);
}

describe('outline of a curved surface', () => {
  for (const [n, phase] of [[16, 0], [64, 0], [16, 0.5], [64, 0.5]] as const) {
    it(`draws a round column of ${n} sides${phase ? ' with a side edge-on' : ''} by its two long outlines, and no facet lines`, async () => {
      const r = 0.3;
      const reach = r * Math.cos((phase * 2 * Math.PI) / n);
      const lines = verticals(await draw([tube(1, n, r, 3, phase)]), 1);
      expect(lines.map((l) => [Number(l.x.toFixed(4)), l.visibility, Number(l.length.toFixed(4))])).toEqual([
        [Number((-reach).toFixed(4)), 'visible', 3],
        [Number(reach.toFixed(4)), 'visible', 3],
      ]);
    });
  }

  it('keeps one outline edge where a side is seen edge-on: the edge beside the side toward the viewer', () => {
    const edges = new EdgeExtractor(30).extractEdges(tube(1, 16, 0.3, 3, 0.5), { outlineView: { x: 0, y: 0, z: -1 } });
    const smooth = edges.filter((e) => e.type === 'smooth');
    expect(smooth.map((e) => Math.sign(e.v0.x)).sort()).toEqual([-1, 1]);
    // Each lies on the near side of its edge-on face.
    expect(smooth.every((e) => e.v0.z > 0 && e.v1.z > 0)).toBe(true);
  });

  it('keeps the bore of a pipe hidden behind the pipe’s own front', async () => {
    const lines = verticals(await draw([tube(1, 48, 0.3, 3, 0, 0.27)]), 1);
    expect(lines.filter((l) => Math.abs(Math.abs(l.x) - 0.3) < 1e-4).map((l) => l.visibility)).toEqual(['visible', 'visible']);
    const bore = lines.filter((l) => Math.abs(Math.abs(l.x) - 0.27) < 1e-4);
    // Hidden along their length; where the bore ends level with the pipe's top, under a raster pixel may stay solid.
    expect(bore.filter((l) => l.visibility === 'hidden').map((l) => Math.sign(l.x))).toEqual([-1, 1]);
    expect(bore.filter((l) => l.visibility === 'hidden').every((l) => l.length > 2.99)).toBe(true);
    expect(bore.filter((l) => l.visibility !== 'hidden').every((l) => l.length < 0.01)).toBe(true);
  });

  it('keeps a pipe’s bore hidden when its front wall crosses the projection band boundary (#13062)', async () => {
    const radius = 0.27;
    const boreSurface = tube(1, 48, radius, 3);
    const base = boreSurface.positions.length / 3;
    // Model the front wall as a plate in the same mesh. It is in the other band,
    // only 0.5 mm from the cut, so it participates in the 1 mm occlusion bias.
    const pipe = mesh(1, [...boreSurface.positions, -0.4, 0, 0.3005, 0.4, 0, 0.3005, 0.4, 3, 0.3005, -0.4, 3, 0.3005],
      [...boreSurface.indices, base, base + 1, base + 2, base, base + 2, base + 3]);
    const lines = verticals(await draw([pipe], 0.3, true), 1);
    const bore = lines.filter((line) => Math.abs(Math.abs(line.x) - radius) < 1e-4);
    expect(bore.map((line) => [Math.sign(line.x), line.visibility, line.length])).toEqual([
      [-1, 'hidden', 3],
      [1, 'hidden', 3],
    ]);
  });

  it('keeps both sides of a translucent pipe’s bore visible (#13062)', async () => {
    const pipe = tube(1, 48, 0.3, 3, 0, 0.27);
    pipe.color[3] = 0.3;
    const bore = verticals(await draw([pipe]), 1).filter((line) => Math.abs(Math.abs(line.x) - 0.27) < 1e-4);
    expect(bore.map((line) => [Math.sign(line.x), line.visibility, line.length])).toEqual([
      [-1, 'visible', 3],
      [1, 'visible', 3],
    ]);
  });

  it('keeps a pipe’s bore hidden when its wall is thinner than a raster pixel and a half (#13062)', async () => {
    // An unrelated box 40 m away stretches the raster to ~4 cm a pixel: the 3 cm wall is under a pixel and a half.
    const drawing = await draw([tube(1, 48, 0.3, 3, 0, 0.27), box(2, [40, 0, -0.3], [40.5, 3, 0.3])]);
    const lines = verticals(drawing, 1);
    expect(lines.filter((l) => Math.abs(Math.abs(l.x) - 0.3) < 1e-4 && l.visibility === 'visible').map((l) => Math.sign(l.x))).toEqual([-1, 1]);
    const bore = lines.filter((l) => Math.abs(Math.abs(l.x) - 0.27) < 1e-4);
    expect(bore.length).toBeGreaterThan(0);
    expect(bore.filter((l) => l.visibility !== 'hidden')).toEqual([]);
  });

  it('draws a round column’s outlines visible when a raster pixel is wider than a tenth of the column', async () => {
    const lines = verticals(await draw([tube(1, 32, 0.3, 3), box(2, [40, 0, -0.3], [40.5, 3, 0.3])]), 1);
    expect(lines.map((l) => [Number(l.x.toFixed(4)), l.visibility, Number(l.length.toFixed(4))])).toEqual([
      [-0.3, 'visible', 3],
      [0.3, 'visible', 3],
    ]);
  });

  it('keeps the bore of a 42.4 x 2.6 mm handrail tube hidden behind its own front (#13062)', async () => {
    const r = 0.0424 / 2;
    const lines = verticals(await draw([tube(1, 32, r, 3, 0, r - 0.0026)]), 1);
    expect(lines.filter((l) => Math.abs(Math.abs(l.x) - r) < 1e-5 && l.visibility === 'visible').map((l) => Math.sign(l.x))).toEqual([-1, 1]);
    const bore = lines.filter((l) => Math.abs(Math.abs(l.x) - (r - 0.0026)) < 1e-5);
    expect(bore.length).toBeGreaterThan(0);
    expect(bore.filter((l) => l.visibility !== 'hidden')).toEqual([]);
  });

  it('hides a column’s outline behind its own element only where that lies on this side of the cut', async () => {
    // One element: a round column and a plate in front of it, sloping from z = 0.8 at its foot to 0.2 at its top.
    // The elevation cuts at z = 0.5, so the plate's lower half is cut away and its upper half hides the column.
    const column = tube(1, 32, 0.3, 3);
    const base = column.positions.length / 3;
    const both = mesh(1, [...column.positions, -1, 0, 0.8, 1, 0, 0.8, 1, 3, 0.2, -1, 3, 0.2],
      [...column.indices, base, base + 1, base + 2, base, base + 2, base + 3]);
    const lines = verticals(await draw([both], 0.5), 1).filter((l) => Math.abs(Math.abs(l.x) - 0.3) < 1e-4);
    for (const side of [-1, 1]) {
      const at = lines.filter((l) => Math.sign(l.x) === side);
      const length = (v: DrawingLine['visibility']) => at.filter((l) => l.visibility === v).reduce((sum, l) => sum + l.length, 0);
      expect(length('visible')).toBeCloseTo(1.5, 1);
      expect(length('hidden')).toBeCloseTo(1.5, 1);
    }
  });

  it('hides a column’s outline behind its own plate when the outline runs along a seam of the plate (#13068 review)', async () => {
    // One element: a round column whose outline at x = 0.25 lies exactly on the seam between the plate's two halves.
    const column = tube(1, 32, 0.25, 3);
    const b = column.positions.length / 3, z = 0.5;
    const both = mesh(1, [...column.positions, -1, 0, z, 0.25, 0, z, 0.25, 3, z, -1, 3, z, 1, 0, z, 1, 3, z],
      [...column.indices, b, b + 1, b + 2, b, b + 2, b + 3, b + 1, b + 4, b + 5, b + 1, b + 5, b + 2]);
    const lines = verticals(await draw([both]), 1).filter((l) => Math.abs(Math.abs(l.x) - 0.25) < 1e-4);
    expect(lines.map((l) => Math.sign(l.x))).toEqual([-1, 1]);
    expect(lines.map((l) => l.visibility)).toEqual(['hidden', 'hidden']);
  });

  it('hides a round column’s outline behind a wall in front of it', async () => {
    const lines = verticals(await draw([tube(1, 32, 0.3, 3), box(2, [-2, -0.5, 1], [2, 3.5, 1.2])]), 1);
    expect(lines.length).toBe(2);
    expect(lines.every((l) => l.visibility === 'hidden')).toBe(true);
  });

  for (const rows of [1, 150]) it(`draws no line through a surface that runs on past a strip seen edge-on${rows > 1 ? ` of ${2 * rows} triangles` : ''}`, async () => {
    // Steps seen from the front, rising away from the viewer: slope, level strip, slope. Nothing folds over.
    // 150 rows put the far slope past the edge-on walk's cap: a cut-short walk must not read as a fold (#13068 review).
    const zs = [3, ...Array.from({ length: rows + 1 }, (_, k) => 2 - k / rows), 0];
    const ys = [0, ...zs.slice(1, -1).map(() => 0.2), 0.4];
    const pos: number[] = [], idx: number[] = [];
    for (let k = 0; k < zs.length; k++) pos.push(-1, ys[k], zs[k], 1, ys[k], zs[k]);
    for (let k = 0; k + 1 < zs.length; k++) idx.push(2 * k, 2 * k + 1, 2 * k + 3, 2 * k, 2 * k + 3, 2 * k + 2);
    const drawing = await draw([mesh(1, pos, idx, 'IfcSlab')]);
    const across = drawing.lines.filter((l) => l.category === 'projection' && Math.abs(l.line.start.y - 0.2) < 1e-6 && Math.abs(l.line.end.y - 0.2) < 1e-6);
    expect(across).toEqual([]);
    // The rims of the open strip still draw: the steps are not dropped as a whole.
    expect(drawing.lines.some((l) => l.category === 'projection' && Math.abs(l.line.start.y - 0.4) < 1e-6)).toBe(true);
  });

  it.each([false, true])('draws a smooth outline only when an edge-on shelf folds back (return face: %s, #13068)', (foldsBack) => {
    const pos = [-1, 0, 3, 1, 0, 3, -1, 0.2, 2, 1, 0.2, 2, -1, 0.2, 1, 1, 0.2, 1];
    const idx = [0, 1, 3, 0, 3, 2, 2, 3, 5, 2, 5, 4];
    if (foldsBack) {
      pos.push(-1, 0, 0, 1, 0, 0);
      idx.push(4, 5, 7, 4, 7, 6);
    }
    const edges = new EdgeExtractor(30).extractEdges(mesh(1, pos, idx, 'IfcSlab'), { outlineView: { x: 0, y: 0, z: -1 } });
    const smooth = edges.filter((edge) => edge.type === 'smooth');
    expect(smooth.map((edge) => [edge.v0.z, edge.v1.z])).toEqual(foldsBack ? [[2, 2]] : []);
  });

  it('draws no fold of a level surface with millimetre noise seen from its side', async () => {
    // A 4 m terrain of 0.5 m cells whose corners rise and fall by 2 mm: under one degree between any two cells.
    const cells = 8, size = 0.5, pos: number[] = [], idx: number[] = [];
    for (let j = 0; j <= cells; j++) for (let i = 0; i <= cells; i++) pos.push(i * size - 2, ((i + j) % 2) * 0.002, j * size - 2);
    for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) {
      const a = j * (cells + 1) + i, b = a + 1, c = a + cells + 1, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
    const edges = new EdgeExtractor(30).extractEdges(mesh(1, pos, idx, 'IfcSite'), { outlineView: { x: 0, y: 0, z: -1 } });
    expect(edges.length).toBeGreaterThan(0);
    expect(edges.filter((e) => e.type === 'smooth')).toEqual([]);
  });
});
