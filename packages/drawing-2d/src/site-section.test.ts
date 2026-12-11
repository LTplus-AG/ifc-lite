/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { generateSiteContextSection, siteSectionToSvgGroup } from './site-section.js';

function slopedTerrainMesh(zOffset = 0) {
  // 20m x 20m terrain from x in [0, 20], y in [-10, 10], z = 0.25*x + zOffset
  return {
    positions: new Float64Array([
      0, -10, zOffset,
      20, -10, 5 + zOffset,
      20, 10, 5 + zOffset,
      0, 10, zOffset,
    ]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  };
}

function boxMesh(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) {
  return {
    positions: new Float64Array([
      x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
      x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
    ]),
    indices: new Uint32Array([
      0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5,
      2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
      4, 5, 6, 4, 6, 7,
    ]),
  };
}

describe('generateSiteContextSection', () => {
  it('cuts existing + graded terrain, projects neighbor silhouettes, and marks parcel boundaries', () => {
    const result = generateSiteContextSection({
      plane: { origin: [0, 0], direction: [1, 0], depthMetres: 30, verticalAxis: 'z' },
      existingTerrain: slopedTerrainMesh(0),
      gradedTerrain: slopedTerrainMesh(-2),
      neighborBuildings: [
        // Cut by the plane (y spans -5..5)
        { id: 'neighbor-cut', mesh: boxMesh(2, 6, -5, 5, 0, 12) },
        // Behind the plane in viewing half-space (+y, y in 10..18)
        { id: 'neighbor-bg', mesh: boxMesh(10, 16, 10, 18, 2, 14) },
        // Beyond depth band (y in 45..55) — omitted
        { id: 'neighbor-far', mesh: boxMesh(0, 5, 45, 55, 0, 20) },
      ],
      parcels: [
        {
          id: 'parcel-1',
          label: 'Lot 42',
          ring: [[4, -8], [14, -8], [14, 8], [4, 8]],
        },
      ],
    });

    expect(result.stats.existingTerrainSegments).toBeGreaterThan(0);
    expect(result.stats.gradedTerrainSegments).toBeGreaterThan(0);
    expect(result.existingGroundProfile.length).toBe(1);
    expect(result.existingGroundProfile[0]![0]).toEqual({ x: 0, y: 0 });
    expect(result.existingGroundProfile[0]![result.existingGroundProfile[0]!.length - 1]).toEqual({ x: 20, y: 5 });
    expect(result.stats.neighborCutSegments).toBeGreaterThan(0);
    expect(result.stats.neighborSilhouetteSegments).toBe(4);
    expect(result.segments.some((s) => s.entityId === 'neighbor-far')).toBe(false);
    expect(result.parcelMarkers.map((m) => m.x)).toEqual([4, 14]);
    // Ground elevation at x=4 on graded terrain (0.25*4 - 2 = -1)
    expect(result.parcelMarkers[0]!.groundElevation).toBeCloseTo(-1, 6);

    const svg = siteSectionToSvgGroup(result);
    expect(svg).toContain('SITE-TERRAIN-EXISTING');
    expect(svg).toContain('SITE-TERRAIN-GRADED');
    expect(svg).toContain('SITE-NEIGHBORS-SILHOUETTE');
    expect(svg).toContain('SITE-PARCEL');
  });

  it('rejects degenerate section plane direction', () => {
    expect(() => generateSiteContextSection({
      plane: { origin: [0, 0], direction: [0, 0] },
    })).toThrow(RangeError);
  });

  it('preserves full extreme x-span for coplanar triangles without dropping the 3rd edge', () => {
    // Triangle lies entirely on the section plane y = 0 with vertices at x=0, x=4, x=10.
    const result = generateSiteContextSection({
      plane: { origin: [0, 0], direction: [1, 0], verticalAxis: 'z' },
      existingTerrain: {
        positions: new Float64Array([
          0, 0, 1,
          4, 0, 3,
          10, 0, 2,
        ]),
        indices: new Uint32Array([0, 1, 2]),
      },
    });
    expect(result.stats.existingTerrainSegments).toBe(1);
    const seg = result.segments[0]!;
    expect(seg.start).toEqual({ x: 0, y: 1 });
    expect(seg.end).toEqual({ x: 10, y: 2 });
  });

  it('chains overlapping and stepped terrain segments by endpoint connectivity rather than sorted-x alone', () => {
    // Lower terrace spans x in [0, 10] (split into [0,5] and [5,10]), while an upper deck spans [2, 8] at z=10.
    // Sorted by start.x, [2,8] interleaves between [0,5] and [5,10], breaking naive x-only chaining.
    const result = generateSiteContextSection({
      plane: { origin: [0, 0], direction: [1, 0], verticalAxis: 'z' },
      existingTerrain: {
        positions: new Float64Array([
          // Lower left [0..5]
          0, -1, 0, 5, -1, 0, 5, 1, 0, 0, 1, 0,
          // Upper overhang [2..8] at z=10
          2, -1, 10, 8, -1, 10, 8, 1, 10, 2, 1, 10,
          // Lower right [5..10]
          5, -1, 0, 10, -1, 0, 10, 1, 0, 5, 1, 0,
        ]),
        indices: new Uint32Array([
          0, 1, 2, 0, 2, 3,
          4, 5, 6, 4, 6, 7,
          8, 9, 10, 8, 10, 11,
        ]),
      },
    });
    expect(result.existingGroundProfile.length).toBe(2);
    const lower = result.existingGroundProfile.find((c) => Math.abs(c[0]!.y) < 1e-6);
    const upper = result.existingGroundProfile.find((c) => Math.abs(c[0]!.y - 10) < 1e-6);
    expect(lower).toBeDefined();
    expect(lower![0]).toEqual({ x: 0, y: 0 });
    expect(lower![lower!.length - 1]).toEqual({ x: 10, y: 0 });
    expect(upper).toBeDefined();
    expect(upper![0]).toEqual({ x: 2, y: 10 });
    expect(upper![upper!.length - 1]).toEqual({ x: 8, y: 10 });
  });

  it('scales parcel vertical tick markers proportionally to the section vertical span', () => {
    const tall = generateSiteContextSection({
      plane: { origin: [0, 0], direction: [1, 0], depthMetres: 30, verticalAxis: 'z' },
      neighborBuildings: [{ id: 'tower', mesh: boxMesh(0, 20, -5, 5, 0, 200) }],
      parcels: [{ id: 'p-tall', ring: [[5, -5], [15, -5], [15, 5], [5, 5]] }],
    });
    const tallTick = tall.segments.find((s) => s.layer === 'SITE-PARCEL')!;
    const tallHeight = tallTick.end.y - tallTick.start.y;
    expect(tallHeight).toBeCloseTo(200 * 0.35, 4);

    const shallow = generateSiteContextSection({
      plane: { origin: [0, 0], direction: [1, 0], depthMetres: 30, verticalAxis: 'z' },
      neighborBuildings: [{ id: 'curb', mesh: boxMesh(0, 20, -5, 5, 0, 4) }],
      parcels: [{ id: 'p-shallow', ring: [[5, -5], [15, -5], [15, 5], [5, 5]] }],
    });
    const shallowTick = shallow.segments.find((s) => s.layer === 'SITE-PARCEL')!;
    const shallowHeight = shallowTick.end.y - shallowTick.start.y;
    expect(shallowHeight).toBeCloseTo(4 * 0.35, 4);
    expect(tallHeight).toBeGreaterThan(shallowHeight * 10);
  });
});
