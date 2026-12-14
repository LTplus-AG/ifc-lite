/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Winding orientation through `EdgeExtractor`'s public path (issue #2682).
 *
 * Invariant: `extractEdges` reports face normals pointing OUT of a closed
 * solid whichever way its triangles are wound, and leaves an inconclusive
 * (open, zero-volume) mesh exactly as wound. The fixtures are spelled out
 * vertex by vertex so their winding is visible in the file.
 */

import { describe, expect, it } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { EdgeExtractor } from './edge-extractor.js';

// Unit cube; vertex i sits at (i & 1, (i >> 1) & 1, (i >> 2) & 1).
const CUBE_POSITIONS = [
  0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0,
  0, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1,
];

// Each face as a quad wound counter-clockwise seen from OUTSIDE the cube.
const CUBE_OUTWARD_QUADS = [
  [0, 2, 3, 1], // -Z
  [4, 5, 7, 6], // +Z
  [0, 1, 5, 4], // -Y
  [2, 6, 7, 3], // +Y
  [0, 4, 6, 2], // -X
  [1, 3, 7, 5], // +X
];

function mesh(positions: number[], quads: number[][]): MeshData {
  const indices = quads.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]);
  return {
    expressId: 1,
    ifcType: 'IfcWall',
    modelIndex: 0,
    positions: new Float32Array(positions),
    normals: new Float32Array(positions.length),
    indices: new Uint32Array(indices),
    color: [1, 1, 1, 1],
  };
}

const reversed = (quads: number[][]) => quads.map((q) => [...q].reverse());

/** Every face normal on every edge, dotted with (edge midpoint - cube centre). */
function outwardDots(m: MeshData, options?: { preserveNormals?: boolean }): number[] {
  return new EdgeExtractor(30).extractEdges(m, options).flatMap((e) => {
    const mx = (e.v0.x + e.v1.x) / 2 - 0.5;
    const my = (e.v0.y + e.v1.y) / 2 - 0.5;
    const mz = (e.v0.z + e.v1.z) / 2 - 0.5;
    return [e.face0Normal, e.face1Normal].map((n) => (n ? n.x * mx + n.y * my + n.z * mz : Number.NaN));
  });
}

describe('EdgeExtractor face-normal orientation (issue #2682)', () => {
  it('reports outward normals for an outward-wound closed cube', () => {
    const dots = outwardDots(mesh(CUBE_POSITIONS, CUBE_OUTWARD_QUADS));
    expect(dots).toHaveLength(24); // 12 crease edges x 2 faces
    expect(dots.every((d) => d > 0)).toBe(true);
  });

  it('reorients an inward-wound closed cube so its normals still point outward', () => {
    const dots = outwardDots(mesh(CUBE_POSITIONS, reversed(CUBE_OUTWARD_QUADS)));
    expect(dots).toHaveLength(24);
    expect(dots.every((d) => d > 0)).toBe(true);
  });

  it('leaves an open sheet (zero volume) wound exactly as given', () => {
    // A single 1 x 1 quad in the Y = 0 plane: no enclosed volume, so the
    // winding test is inconclusive and must not flip anything.
    const sheet = [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1];
    const up = [[0, 3, 2, 1]]; // counter-clockwise seen from +Y
    const normalsY = (quads: number[][]) =>
      new EdgeExtractor(30).extractEdges(mesh(sheet, quads)).map((e) => e.face0Normal?.y);

    const asWound = normalsY(up);
    expect(asWound).toHaveLength(4); // four boundary edges
    expect(asWound.every((y) => y !== undefined && y > 0.99)).toBe(true);

    const flipped = normalsY(reversed(up));
    expect(flipped).toHaveLength(4);
    expect(flipped.every((y) => y !== undefined && y < -0.99)).toBe(true);
  });

  it('honours preserveNormals on an inward-wound cube', () => {
    const dots = outwardDots(mesh(CUBE_POSITIONS, reversed(CUBE_OUTWARD_QUADS)), { preserveNormals: true });
    expect(dots).toHaveLength(24);
    expect(dots.every((d) => d < 0)).toBe(true);
  });
});
