/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import type { DrawingLine } from './types.js';
import type { MeshData } from '@ifc-lite/geometry';
import { Drawing2DGenerator } from './drawing-generator.js';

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

/** An elevation looking at the wall along z, its drawn lines of the wall (id 1) as [x0, y0, x1, y1, visibility]. */
async function elevation(deg: number, withFrame: boolean): Promise<DrawingLine[]> {
  const g = new Drawing2DGenerator();
  await g.initialize();
  const drawing = await g.generate(withFrame ? [wallWithOpening(deg), windowFrame(deg)] : [wallWithOpening(deg)], {
    plane: { axis: 'z', position: 5, flipped: false }, projectionDepth: 20, projectionBelowDepth: 20, projectionAboveDepth: 0.001,
    includeHiddenLines: true, creaseAngle: 30, scale: 100,
  }, { useGPU: false, mergeLines: false, includeProjection: true, includeEdges: true, includeHiddenLines: true });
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

  it('adds no line to a wall seen square on', async () => {
    const lines = await elevation(0, false);
    expect(lines).toHaveLength(16);
    expect(lines.every((l) => l.visibility === 'visible')).toBe(true);
  });
});
