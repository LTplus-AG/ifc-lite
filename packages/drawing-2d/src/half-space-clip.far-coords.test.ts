/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The half-space clip's on-plane tolerance must come from the coordinates the
 * plane reads. A mesh stored far from its frame origin along x and z (no
 * `origin`, as legacy, native and cached meshes are) took a tolerance from its
 * largest coordinate: 500004 · 2⁻²² ≈ 0.12 m against a plan cut, so triangles
 * lying 5 cm beyond the plane counted as on it and were kept whole. Each case
 * runs the same geometry near the origin, where the clip was always right.
 */

import { describe, expect, it } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { Drawing2DGenerator } from './drawing-generator.js';
import { clipMeshToHalfSpace } from './half-space-clip.js';
import { projectionBandMeshes, splitMeshAtCut } from './projection-clip.js';
import type { SectionPlaneConfig } from './types.js';

function box(min: [number, number, number], max: [number, number, number]): MeshData {
  const [a, b, c] = min;
  const [x, y, z] = max;
  return {
    expressId: 7, ifcType: 'IfcSlab', modelIndex: 0, color: [1, 1, 1, 1],
    positions: new Float32Array([a, b, c, x, b, c, x, y, c, a, y, c, a, b, z, x, b, z, x, y, z, a, y, z]),
    normals: new Float32Array(24),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 3, 2, 6, 3, 6, 7, 0, 3, 7, 0, 7, 4, 1, 5, 6, 1, 6, 2]),
  };
}

function yRange(mesh: MeshData): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 1; i < mesh.positions.length; i += 3) {
    lo = Math.min(lo, mesh.positions[i]);
    hi = Math.max(hi, mesh.positions[i]);
  }
  return [lo, hi];
}

const plan: SectionPlaneConfig = { axis: 'y', position: 2, flipped: false };
const SITES = [['near the origin', 0, 0], ['at x = 500000, z = 300000', 500000, 300000]] as const;

describe.each(SITES)('half-space clip %s', (_site, X, Z) => {
  const at = (y0: number, y1: number) => box([X, y0, Z], [X + 4, y1, Z + 2]);

  it('cuts off a 5 cm piece beyond the plane and draws its rim', () => {
    const { mesh, rimSegments } = clipMeshToHalfSpace(at(0, 2.05), { x: 0, y: 1, z: 0 }, 2);
    expect(mesh).not.toBeNull();
    expect(yRange(mesh!)[1]).toBeCloseTo(2, 6);
    expect(rimSegments.length).toBeGreaterThan(0);
  });

  it('keeps a slab 5 cm above the plan cut out of the visible band', () => {
    const parts = projectionBandMeshes(at(2.05, 2.25), plan, 3, 3);
    expect(parts.map((part) => part.side)).toEqual(['overhead']);
  });

  it('splits a slab crossing the plan cut at the cut on both sides', () => {
    const halves = splitMeshAtCut(at(1.95, 2.15), plan);
    expect(halves.map((half) => half.side)).toEqual(['visible', 'overhead']);
    const [below, above] = halves.map((half) => yRange(half.mesh));
    expect(below[0]).toBeCloseTo(1.95, 6);
    expect(below[1]).toBeCloseTo(2, 6);
    expect(above[0]).toBeCloseTo(2, 6);
    expect(above[1]).toBeCloseTo(2.15, 6);
  });

  it('draws a slab 5 cm above the plan cut once, dashed', async () => {
    const generator = new Drawing2DGenerator();
    try {
      const drawing = await generator.generate([at(2.05, 2.25)], {
        plane: plan, projectionDepth: 3, projectionBelowDepth: 3, projectionAboveDepth: 3,
        clipProjectionBands: true, includeHiddenLines: false, creaseAngle: 30, scale: 100,
      }, { useGPU: false, includeHiddenLines: false, includeProjection: true, includeEdges: true, mergeLines: false });
      const projected = drawing.lines.filter((line) => line.category === 'projection');
      expect(projected.filter((line) => line.visibility === 'visible')).toHaveLength(0);
      expect(projected.filter((line) => line.visibility === 'hidden')).toHaveLength(4);
    } finally {
      generator.dispose();
    }
  });
});
