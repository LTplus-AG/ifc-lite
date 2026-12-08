/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Weld tolerances must come from the coordinates the welded quantity reads. A mesh stored far from its frame origin
 * along x (no `origin`, as legacy, native and cached meshes are) took a tolerance from its largest coordinate:
 * 500004 · 2⁻²² ≈ 0.12 m. A 5 cm slab then lost half its section on a section along x, whose 2D points read only
 * y and z, and its two faces welded into one, so the edge extractor dropped most of its edges. Each case runs the
 * same geometry near the origin, where both were always right.
 */

import { describe, expect, it } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { SectionCutter } from './section-cutter.js';
import { EdgeExtractor } from './edge-extractor.js';
import { cutPointNoiseCoord } from './cut-noise.js';
import { polygonSignedArea } from './math.js';
import type { SectionPlaneConfig } from './types.js';

function box(min: [number, number, number], max: [number, number, number]): MeshData {
  const [a, b, c] = min;
  const [x, y, z] = max;
  return {
    expressId: 7, ifcType: 'IfcSlab', modelIndex: 0, color: [1, 1, 1, 1],
    positions: new Float32Array([a, b, c, x, b, c, x, y, c, a, y, c, a, b, z, x, b, z, x, y, z, a, y, z]),
    normals: new Float32Array(24),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 3, 2, 6, 3, 6, 7, 0, 3, 7, 0, 7, 4, 1, 5, 6, 1, 6, 2]),
  } as unknown as MeshData;
}

function cut(mesh: MeshData, plane: SectionPlaneConfig): { count: number; area: number } {
  const { polygons } = new SectionCutter(plane).cutMeshes([mesh]);
  return { count: polygons.length, area: polygons.reduce((s, p) => s + Math.abs(polygonSignedArea(p.polygon.outer)), 0) };
}

const SITES = [['near the origin', 0], ['at x = 500000', 500000]] as const;

describe.each(SITES)('a 5 cm slab %s', (_site, X) => {
  const slab = box([X, 0, 0], [X + 4, 0.05, 1]);

  it('a section along x draws its full 1 m x 5 cm section', () => {
    const { count, area } = cut(slab, { axis: 'x', position: X + 2, flipped: false });
    expect(count).toBe(1);
    expect(area).toBeCloseTo(0.05, 5);
  });

  it('a face-picked plane along x draws its full section', () => {
    const customPlane = {
      normal: { x: 1, y: 0, z: 0 }, distance: X + 2,
      origin: { x: X + 2, y: 0, z: 0 }, tangent: { x: 0, y: 0, z: 1 }, bitangent: { x: 0, y: 1, z: 0 },
    };
    const { count, area } = cut(slab, { axis: 'x', position: X + 2, flipped: false, customPlane });
    expect(count).toBe(1);
    expect(area).toBeCloseTo(0.05, 5);
  });

  it('keeps all 12 edges of the slab', () => {
    expect(new EdgeExtractor().extractEdges(slab).filter((e) => e.type === 'crease')).toHaveLength(12);
  });

  it('keeps all 12 edges of a 1 m x 5 cm x 3 cm bar', () => {
    expect(new EdgeExtractor().extractEdges(box([X, 0, 0], [X + 1, 0.05, 0.03])).filter((e) => e.type === 'crease'))
      .toHaveLength(12);
  });
});

describe('cutPointNoiseCoord', () => {
  const plane: SectionPlaneConfig = { axis: 'x', position: 500000.5, flipped: false };

  it('reads the normal through a sloped crossing edge: the cut moves in the plane as x is rounded', () => {
    // The edge from (500000, 0, 0) to (500001, 1, 0) moves 1 m in y per metre of x, so the cut point carries x's noise.
    const positions = new Float32Array([500000, 0, 0, 500001, 1, 0, 500000, 0, 1]);
    const m = cutPointNoiseCoord(positions, 0, 1, 2, -0.5, 0.5, -0.5, plane, 500001);
    expect(m).toBeGreaterThan(500000);
    expect(m).toBeLessThanOrEqual(500001);
  });

  it('is never more than the largest local coordinate, near the origin or far from it', () => {
    for (const s of [1e-3, 1, 1e6]) {
      const positions = new Float32Array([0, 0, 0, s, s, s, 0, s, s]);
      const largest = Math.fround(s);
      const m = cutPointNoiseCoord(positions, 0, 1, 2, -s / 2, s / 2, -s / 2, { axis: 'x', position: s / 2, flipped: false }, largest);
      expect(m).toBeLessThanOrEqual(largest);
    }
  });
});
