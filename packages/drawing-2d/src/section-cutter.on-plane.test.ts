/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A section plane lying on a face of the model: on the jamb of an opening, or a hair under the sill of one.
 * The wall is 3 m long (x), 3 m high (y, up) and 0.2 m thick (z), with a 1 x 1 m opening through it from
 * x = 1 to 2 and y = 1 to 2, built from outward-wound quads the way a kernel tessellates such a wall.
 */

import { describe, it, expect } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { SectionCutter } from './section-cutter.js';
import { polygonSignedArea } from './math.js';
import type { DrawingPolygon, SectionPlaneConfig } from './types.js';

type P = [number, number, number];

function wallWithOpening(sillNoise = 0): MeshData {
  const positions: number[] = [];
  const indices: number[] = [];
  const vertex = (p: P): number => {
    positions.push(...p);
    return positions.length / 3 - 1;
  };
  /** A triangle wound so its normal points along `out`. */
  const tri = (a: P, b: P, c: P, out: P): void => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const ok = n[0] * out[0] + n[1] * out[1] + n[2] * out[2] > 0;
    indices.push(vertex(a), ...(ok ? [vertex(b), vertex(c)] : [vertex(c), vertex(b)]));
  };
  const quad = (a: P, b: P, c: P, d: P, out: P): void => {
    tri(a, b, c, out);
    tri(a, c, d, out);
  };
  const xs = [0, 1, 2, 3];
  const ys = [0, 1, 2, 3];
  const T = 0.2;
  // Front (z = 0) and back (z = T) faces: a 3 x 3 grid without its middle cell.
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      if (i === 1 && j === 1) continue;
      const [x0, x1, y0, y1] = [xs[i], xs[i + 1], ys[j], ys[j + 1]];
      quad([x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0], [0, 0, -1]);
      quad([x0, y0, T], [x1, y0, T], [x1, y1, T], [x0, y1, T], [0, 0, 1]);
    }
  }
  // Outer faces, split where the grid lines meet them.
  for (let j = 0; j < 3; j++) {
    quad([0, ys[j], 0], [0, ys[j + 1], 0], [0, ys[j + 1], T], [0, ys[j], T], [-1, 0, 0]);
    quad([3, ys[j], 0], [3, ys[j + 1], 0], [3, ys[j + 1], T], [3, ys[j], T], [1, 0, 0]);
  }
  for (let i = 0; i < 3; i++) {
    quad([xs[i], 0, 0], [xs[i + 1], 0, 0], [xs[i + 1], 0, T], [xs[i], 0, T], [0, -1, 0]);
    quad([xs[i], 3, 0], [xs[i + 1], 3, 0], [xs[i + 1], 3, T], [xs[i], 3, T], [0, 1, 0]);
  }
  // The opening's faces: jambs at x = 1 and 2, head at y = 2.
  quad([1, 1, 0], [1, 2, 0], [1, 2, T], [1, 1, T], [1, 0, 0]);
  quad([2, 1, 0], [2, 2, 0], [2, 2, T], [2, 1, T], [-1, 0, 0]);
  quad([1, 2, 0], [2, 2, 0], [2, 2, T], [1, 2, T], [0, -1, 0]);
  // The sill at y = 1, fanned from a point the kernel added in its middle, `sillNoise` off the sill's height.
  const mid: P = [1.5, 1 + sillNoise, T / 2];
  const sill: P[] = [[1, 1, 0], [2, 1, 0], [2, 1, T], [1, 1, T]];
  for (let k = 0; k < 4; k++) tri(sill[k], sill[(k + 1) % 4], mid, [0, 1, 0]);
  return {
    expressId: 1,
    ifcType: 'IfcWall',
    modelIndex: 0,
    positions: new Float32Array(positions),
    normals: new Float32Array(positions.length),
    indices: new Uint32Array(indices),
    color: [1, 1, 1, 1],
    origin: [0, 0, 0],
  } as unknown as MeshData;
}

/** The cut faces as (area, number of holes), largest first: area is the outer ring less its holes. */
function faces(polygons: DrawingPolygon[]): Array<{ area: number; holes: number }> {
  return polygons
    .map(({ polygon }) => ({
      area: Math.abs(polygonSignedArea(polygon.outer)) - polygon.holes.reduce((s, h) => s + Math.abs(polygonSignedArea(h)), 0),
      holes: polygon.holes.length,
    }))
    .map(({ area, holes }) => ({ area: Math.round(area * 1e4) / 1e4, holes }))
    .sort((a, b) => b.area - a.area);
}

const cut = (plane: SectionPlaneConfig, mesh = wallWithOpening()) => faces(new SectionCutter(plane).cutMeshes([mesh]).polygons);

describe('SectionCutter: a section on the jamb of an opening', () => {
  it('looking away from the opening, cuts the wall solid over its full height', () => {
    // Unflipped, an x section looks toward -x: at x = 1 it sees the solid wall from x = 0 to 1.
    expect(cut({ axis: 'x', position: 1, flipped: false })).toEqual([{ area: 0.6, holes: 0 }]);
  });

  it('looking into the opening, cuts the wall under the sill and over the head only', () => {
    // Flipped, it looks toward +x and sees the opening: the cut is the wall below it and the wall above it.
    expect(cut({ axis: 'x', position: 1, flipped: true })).toEqual([{ area: 0.2, holes: 0 }, { area: 0.2, holes: 0 }]);
  });

  it('a plane a few µm off the jamb cuts as the plane on it, on either side', () => {
    for (const off of [-4e-6, 4e-6]) {
      expect(cut({ axis: 'x', position: 1 + off, flipped: false })).toEqual([{ area: 0.6, holes: 0 }]);
      expect(cut({ axis: 'x', position: 1 + off, flipped: true })).toEqual([{ area: 0.2, holes: 0 }, { area: 0.2, holes: 0 }]);
    }
  });

  it('a plane a few µm off the jamb cuts through the jamb\'s vertices, not a few µm beside them', () => {
    for (const [off, flipped] of [[4e-6, false], [-4e-6, true]] as const) {
      const { segments } = new SectionCutter({ axis: 'x', position: 1 + off, flipped }).cutSingleMesh(wallWithOpening());
      expect(segments.length).toBeGreaterThan(0);
      for (const { p0, p1 } of segments) expect([p0.x, p1.x]).toEqual([1, 1]);
    }
  });
});

describe('SectionCutter: a plan cut a hair under the sill of an opening', () => {
  // The sill's middle point lies 6 µm under its corners, as in kernel output; the plan cuts 1 µm under the corners.
  const plan: SectionPlaneConfig = { axis: 'y', position: 1 - 1e-6, flipped: false };

  it('cuts the wall whole, with no hole where the sill is', () => {
    expect(cut(plan, wallWithOpening(-6e-6))).toEqual([{ area: 0.6, holes: 0 }]);
  });

  it('a plan cut within the 10 µm tolerance over the sill cuts as one on it: a hair under, the wall whole', () => {
    expect(cut({ axis: 'y', position: 1 + 1e-6, flipped: false }, wallWithOpening(6e-6))).toEqual([{ area: 0.6, holes: 0 }]);
  });

  it('a plan cut 20 µm over the sill, past the tolerance, sees the opening between the jambs', () => {
    expect(cut({ axis: 'y', position: 1 + 2e-5, flipped: false }, wallWithOpening(6e-6)))
      .toEqual([{ area: 0.2, holes: 0 }, { area: 0.2, holes: 0 }]);
  });
});
