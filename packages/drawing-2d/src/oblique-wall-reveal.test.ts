/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import type { DrawingLine, ProfileEntry } from './types.js';
import type { MeshData } from '@ifc-lite/geometry';
import { Drawing2DGenerator } from './drawing-generator.js';
import { HiddenLineClassifier } from './hidden-line.js';
import { buildColorRaster } from './color-raster.js';

/** Wall of length 6, thickness 0.3, height 3 with a hole u in [2,4], h in [1,2], turned `deg` about the y axis. */
function wallWithOpening(deg: number): MeshData {
  const U = [0, 2, 4, 6], H = [0, 1, 2, 3], T = 0.3;
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  const pos: number[] = [];
  const idx: number[] = [];
  const vert = (u: number, h: number, v: number): number => {
    pos.push(u * c + v * s, h, -u * s + v * c);
    return pos.length / 3 - 1;
  };
  // quad corners a,b,c,d counter-clockwise seen from outside
  const quad = (a: number[], b: number[], c2: number[], d: number[], flip: boolean) => {
    const i = [a, b, c2, d].map((p) => vert(p[0], p[1], p[2]));
    if (flip) idx.push(i[0], i[2], i[1], i[0], i[3], i[2]); else idx.push(i[0], i[1], i[2], i[0], i[2], i[3]);
  };
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    if (i === 1 && j === 1) continue;
    const [u0, u1, h0, h1] = [U[i], U[i + 1], H[j], H[j + 1]];
    quad([u0, h0, T], [u1, h0, T], [u1, h1, T], [u0, h1, T], false); // front, +v
    quad([u0, h0, 0], [u0, h1, 0], [u1, h1, 0], [u1, h0, 0], false); // back, -v
  }
  for (let i = 0; i < 3; i++) {
    quad([U[i], 0, 0], [U[i + 1], 0, 0], [U[i + 1], 0, T], [U[i], 0, T], false); // bottom
    quad([U[i], 3, 0], [U[i], 3, T], [U[i + 1], 3, T], [U[i + 1], 3, 0], false); // top
  }
  for (let j = 0; j < 3; j++) {
    quad([0, H[j], 0], [0, H[j], T], [0, H[j + 1], T], [0, H[j + 1], 0], false); // left end
    quad([6, H[j], 0], [6, H[j + 1], 0], [6, H[j + 1], T], [6, H[j], T], false); // right end
  }
  quad([2, 1, 0], [2, 1, T], [2, 2, T], [2, 2, 0], true); // left jamb, faces +u
  quad([4, 1, 0], [4, 2, 0], [4, 2, T], [4, 1, T], true); // right jamb, faces -u
  quad([2, 1, 0], [4, 1, 0], [4, 1, T], [2, 1, T], true); // sill, faces +h
  quad([2, 2, 0], [2, 2, T], [4, 2, T], [4, 2, 0], true); // head, faces -h
  return { expressId: 1, ifcType: 'IfcWall', modelIndex: 0, positions: new Float32Array(pos), normals: new Float32Array(pos.length), indices: new Uint32Array(idx), color: [1, 1, 1, 1] };
}

/** The window's frame: a thin box inside the opening, midway through the wall, turned with it. */
function windowFrame(deg: number): MeshData {
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  const [u0, u1, h0, h1, v0, v1] = [2.05, 3.95, 1.05, 1.95, 0.1, 0.2];
  const corner = (u: number, h: number, v: number) => [u * c + v * s, h, -u * s + v * c];
  const positions = new Float32Array([
    ...corner(u0, h0, v0), ...corner(u1, h0, v0), ...corner(u1, h1, v0), ...corner(u0, h1, v0),
    ...corner(u0, h0, v1), ...corner(u1, h0, v1), ...corner(u1, h1, v1), ...corner(u0, h1, v1),
  ]);
  const indices = new Uint32Array([
    0, 3, 2, 0, 2, 1, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
  ]);
  return { expressId: 2, ifcType: 'IfcWindow', modelIndex: 0, positions, normals: new Float32Array(positions.length), indices, color: [1, 1, 1, 1] };
}

/**
 * The wall with a box of its own mesh behind it, at view depth 9 from u = 4 on, whose left silhouette edge lies on the
 * corner between the wall face and the reveal turned to the viewer (view depth about 6.5).
 */
function wallWithRearBox(deg: number): MeshData {
  const wall = wallWithOpening(deg);
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  const x0 = 4 * c + 0.3 * s, [x1, y0, y1, z0, z1] = [x0 + 1, 0.5, 2.5, -4.5, -4];
  const b = wall.positions.length / 3;
  const box = [x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1];
  const faces = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5];
  return { ...wall, positions: new Float32Array([...wall.positions, ...box]), indices: new Uint32Array([...wall.indices, ...faces.map((i) => b + i)]) };
}

/** An elevation looking at the wall along z, its drawn lines of the wall (id 1) as [x0, y0, x1, y1, visibility]. */
async function elevation(deg: number, withFrame: boolean, wall = wallWithOpening(deg), profiles?: ProfileEntry[]): Promise<DrawingLine[]> {
  const g = new Drawing2DGenerator();
  await g.initialize();
  const drawing = await g.generate(withFrame ? [wall, windowFrame(deg)] : [wall], {
    plane: { axis: 'z', position: 5, flipped: false }, projectionDepth: 20, projectionBelowDepth: 20, projectionAboveDepth: 0.001,
    includeHiddenLines: true, creaseAngle: 30, scale: 100,
  }, { useGPU: false, mergeLines: false, includeProjection: true, includeEdges: true, includeHiddenLines: true }, profiles);
  return drawing.lines.filter((l) => l.category === 'projection' && l.entityId === 1);
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.02;
/** Lines along the vertical x = `x` between heights `y0` and `y1`. */
const alongX = (lines: DrawingLine[], x: number, y0: number, y1: number) => lines.filter((l) =>
  near(l.line.start.x, x) && near(l.line.end.x, x) && Math.min(l.line.start.y, l.line.end.y) > y0 - 0.02 && Math.max(l.line.start.y, l.line.end.y) < y1 + 0.02);
/** Lines along the horizontal y = `y` with x within [x0, x1]. */
const alongY = (lines: DrawingLine[], y: number, x0: number, x1: number) => lines.filter((l) =>
  near(l.line.start.y, y) && near(l.line.end.y, y) && Math.min(l.line.start.x, l.line.end.x) > x0 - 0.02 && Math.max(l.line.start.x, l.line.end.x) < x1 + 0.02);
const length = (ls: DrawingLine[]) => ls.reduce((n, l) => n + Math.hypot(l.line.end.x - l.line.start.x, l.line.end.y - l.line.start.y), 0);

// The wall turned 26.6 degrees: its opening's front face is at x 1.92 to 3.71 and its back face at x 1.79 to 3.58. The
// left reveal turns away from the viewer, the right one (x 3.58 to 3.71) toward it.
describe('an elevation of a wall seen at an angle (oblique reveals)', () => {
  it('draws the corner between the wall face and the reveal that faces the viewer', async () => {
    const lines = await elevation(26.6, false);
    const crease = alongX(lines, 3.71, 1, 2);
    expect(length(crease)).toBeGreaterThan(0.9);
    expect(crease.every((l) => l.visibility === 'visible')).toBe(true);
  });

  it('draws the facing reveal of a wall covered by an extracted footprint (#13059 review)', async () => {
    const degrees = 26.6;
    const radians = degrees * Math.PI / 180;
    const c = Math.cos(radians), s = Math.sin(radians);
    const wall = { ...wallWithOpening(degrees), ifcType: 'IfcWallStandardCase' };
    // The swept area is the wall footprint. The window is cut into the extruded mesh.
    const profile: ProfileEntry = {
      expressId: wall.expressId, ifcType: wall.ifcType, modelIndex: 0,
      outerPoints: new Float32Array([0, 0, 6, 0, 6, 0.3, 0, 0.3]),
      holeCounts: new Uint32Array(), holePoints: new Float32Array(),
      transform: new Float32Array([c, 0, -s, 0, s, 0, c, 0, 0, -1, 0, 0, 0, 0, 0, 1]),
      extrusionDir: new Float32Array([0, 1, 0]), extrusionDepth: 3,
    };
    const lines = await elevation(degrees, false, wall, [profile]);
    expect(lines.some((line) => line.nearestExtent)).toBe(true);
    const crease = alongX(lines, 3.71, 1, 2);
    expect(length(crease.filter((line) => line.visibility === 'visible'))).toBeCloseTo(1);
  });

  it('draws the sill and head of the opening at the wall face whole', async () => {
    const lines = await elevation(26.6, false);
    for (const y of [1, 2]) {
      // (the short piece that runs on along the reveal, past x 3.71, is another edge)
      const edge = alongY(lines, y, 1.92, 3.72).filter((l) => Math.min(l.line.start.x, l.line.end.x) < 3.5);
      expect(length(edge)).toBeGreaterThan(1.75);
      expect(edge).toHaveLength(1);
      expect(edge.every((l) => l.visibility === 'visible')).toBe(true);
    }
  });

  it('hides the reveal edge at the inside face behind the window frame', async () => {
    const lines = await elevation(26.6, true);
    const back = alongX(lines, 3.58, 1, 2);
    expect(back.length).toBeGreaterThan(0);
    expect(back.every((l) => l.visibility === 'hidden')).toBe(true);
    expect(alongX(lines, 3.71, 1, 2).every((l) => l.visibility === 'visible')).toBe(true);
  });

  it('keeps the corner when a farther silhouette of the same mesh lies along it (#13059 review)', async () => {
    const crease = alongX(await elevation(26.6, false, wallWithRearBox(26.6)), 3.71, 1, 2).filter((l) => l.depth < 8);
    expect(length(crease)).toBeGreaterThan(0.9);
    expect(crease.every((l) => l.visibility === 'visible')).toBe(true);
  });

  it('adds no line to a wall seen square on', async () => {
    const lines = await elevation(0, false);
    expect(lines).toHaveLength(16);
    expect(lines.every((l) => l.visibility === 'visible')).toBe(true);
  });
});

/** A mesh of element `id` with one colour. */
function meshOf(id: number, positions: number[], indices: number[], color: [number, number, number, number] = [1, 1, 1, 1]): MeshData {
  return { expressId: id, ifcType: 'IfcWall', modelIndex: 0, positions: new Float32Array(positions), normals: new Float32Array(positions.length), indices: new Uint32Array(indices), color };
}

describe('a surface seen at a glancing angle in the rasters (#13059 review)', () => {
  // 100 x 100 pixels over 10 x 10 m, looking along -z (view depth = -z). The samples lie 0.4 pixel right of the centre
  // of pixel column 50, where a face rising in depth by `k` per metre along x is `0.4 * pix * k` deeper than there.
  const pix = 10 / 99, xc = 50.5 * pix, x = xc + 0.4 * pix;
  const flat = (id: number, depth: number) => meshOf(id, [0, 0, -depth, 10, 0, -depth, 10, 10, -depth, 0, 10, -depth], [0, 1, 2, 0, 2, 3]);
  /** A face of element `id` at `depth` at the centre, rising by `k` per metre along x, across that pixel column only. */
  const steep = (id: number, depth: number, k: number) => {
    const at = (u: number) => -(depth + k * (u - xc)), [xa, xb] = [xc - 0.004, xc + 0.3];
    return meshOf(id, [xa, 0, at(xa), xb, 0, at(xb), xb, 10, at(xb), xa, 10, at(xa)], [0, 1, 2, 0, 2, 3]);
  };
  const classify = (meshes: MeshData[], line: Pick<DrawingLine, 'entityId' | 'depth' | 'nearestExtent'>) => {
    const hlr = new HiddenLineClassifier({ resolution: 100 });
    hlr.buildDepthBuffer(meshes, { axis: 'z', position: 0, flipped: false }, 20, { min: { x: 0, y: 0 }, max: { x: 10, y: 10 } });
    // The whole line: 'partial' fails either expectation.
    return hlr.classifyLines([{ line: { start: { x, y: 2 }, end: { x, y: 8 } }, category: 'projection', visibility: 'visible', ifcType: 'IfcWall', modelIndex: 0, ...line }])[0].overallVisibility;
  };

  it('does not carry a glancing face past a nearer surface of another element in the same pixel', () => {
    // Steep element 1 is nearest at the centre (2.9) but at 3.9 at the sample, behind flat element 2 at 3.
    expect(classify([flat(2, 3), steep(1, 2.9, 25)], { entityId: 3, depth: 3.5 })).toBe('hidden');
  });

  it('keeps a second face of the same element as an occluder', () => {
    expect(classify([flat(1, 3), steep(1, 2.9, 25)], { entityId: 3, depth: 3.5 })).toBe('hidden');
  });

  it('keeps a third element that becomes nearest away from the pixel centre', () => {
    expect(classify([steep(1, 2.9, 25), steep(2, 3, 25), flat(3, 3.1)], { entityId: 4, depth: 3.5 })).toBe('hidden');
  });

  it('tests a nearest-extent line against the runner-up of another element', () => {
    expect(classify([flat(2, 3), steep(1, 2.9, 25)], { entityId: 3, depth: 3.5, nearestExtent: true })).toBe('hidden');
  });

  it('keeps a line on its own glancing face visible where another element is nearest at the pixel centre', () => {
    // Line of element 2, on its own steep face (3 at the centre, 3.5 at the sample); element 1 is nearer at the centre.
    expect(classify([steep(2, 3, 12.5), steep(1, 2.9, 25)], { entityId: 2, depth: 3.5 })).toBe('visible');
  });

  it('never hides a nearest-extent line behind its own element as the runner-up of a pixel', () => {
    // Nearest-extent line of element 1 (2.0) in front of steep element 2 at the sample (2.2); element 1's own face (1.8)
    // is the runner-up behind element 2's centre (1.7).
    expect(classify([flat(1, 1.8), steep(2, 1.7, 12.5)], { entityId: 1, depth: 2, nearestExtent: true })).toBe('visible');
  });

  it('keeps a nearest-extent line visible on another element’s glancing face behind its own', () => {
    // Nearest-extent line of flat element 1 (2.5), lying on steep element 2 (3 at the centre, 3.5 at the sample).
    expect(classify([flat(1, 2.5), steep(2, 3, 12.5)], { entityId: 1, depth: 3.5, nearestExtent: true })).toBe('visible');
  });

  it('paints no pixel of a triangle seen edge-on in the colour raster', () => {
    // A level triangle seen from the side (one y, different depths), like a sill; two specks fix the raster's extent.
    const y = -0.9907923548299784;
    const tri = [2.7600843197480236, y, -2.052754617320725, 8.4818186045074, y, -3.6635715214831626, 3.281060075518237, y, -4.760265090391163];
    const specks = [-1, -1, -5, -0.99, -1, -5, -1, -0.99, -5, 12, 12, -5, 11.99, 12, -5, 12, 11.99, -5];
    const raster = buildColorRaster([meshOf(1, [...tri, ...specks], [0, 1, 2, 3, 4, 5, 6, 7, 8], [1, 0, 0, 1])], { axis: 'z', position: 0, flipped: false }, 20, { widthPx: 800, heightPx: 800 });
    expect(raster).not.toBeNull();
    let painted = 0;
    for (let i = 3; i < (raster?.pixels.length ?? 0); i += 4) if (raster?.pixels[i]) painted++;
    expect(painted).toBe(0);
  });
});
