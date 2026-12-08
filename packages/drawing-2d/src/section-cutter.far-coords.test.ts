/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A plane tolerance sized off coordinates the plane's distance does not depend on. A 4 x 3 x 0.3 m box stored at
 * x = 500000, z = 300000 (no origin) has float32 noise of ~0.12 m in x and z, but a horizontal plane's distance
 * reads y alone, which the box stores to the µm. Sized off the largest coordinate, every vertex of the box fell
 * within 0.12 m of a plan cut at y = 0.1 and counted on the far side, and the cut drew nothing.
 */

import { describe, it, expect } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { SectionCutter } from './section-cutter.js';
import { polygonSignedArea } from './math.js';
import type { SectionPlaneConfig } from './types.js';

function box(min: [number, number, number], max: [number, number, number]): MeshData {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const positions = new Float32Array([x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
    3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
  ]);
  return {
    expressId: 1, ifcType: 'IfcWall', modelIndex: 0, positions, normals: new Float32Array(positions.length), indices,
    color: [1, 1, 1, 1],
  } as unknown as MeshData;
}

const FAR = box([500000, 0, 300000], [500004, 3, 300000.3]);
/** The box's z extent as float32 stores it: 300000.3 rounds to 300000.3125. */
const DEPTH = Math.fround(300000.3) - 300000;
/**
 * How close the drawn area must come: float32 spaces values 0.03 m apart at 300000, and the polygon builder welds
 * within that noise, so the outline may move a corner by a centimetre or two (4 m x 0.02 m is 0.08 m²).
 */
const AREA_TOL = 0.1;

function cutArea(plane: SectionPlaneConfig): number {
  const { polygons } = new SectionCutter(plane).cutMeshes([FAR]);
  return polygons.reduce((sum, p) => sum + Math.abs(polygonSignedArea(p.polygon.outer)), 0);
}

describe('SectionCutter: a box stored far from the origin on the axes the plane does not read', () => {
  it('a plan cut through it draws its full section', () => {
    expect(Math.abs(cutArea({ axis: 'y', position: 0.1, flipped: false }) - 4 * DEPTH)).toBeLessThan(AREA_TOL);
    expect(Math.abs(cutArea({ axis: 'y', position: 0.1, flipped: true }) - 4 * DEPTH)).toBeLessThan(AREA_TOL);
  });

  it('a face-picked horizontal plane through it draws its full section', () => {
    const customPlane = {
      normal: { x: 0, y: 1, z: 0 }, distance: 0.1,
      origin: { x: 500002, y: 0.1, z: 300000 }, tangent: { x: 1, y: 0, z: 0 }, bitangent: { x: 0, y: 0, z: 1 },
    };
    expect(Math.abs(cutArea({ axis: 'y', position: 0.1, flipped: false, customPlane }) - 4 * DEPTH)).toBeLessThan(AREA_TOL);
  });

  it('a section along the far axis still cuts it: the tolerance there is the noise of x', () => {
    expect(Math.abs(cutArea({ axis: 'x', position: 500002, flipped: false }) - 3 * DEPTH)).toBeLessThan(AREA_TOL);
  });
});
