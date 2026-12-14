/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Winding orientation through `EdgeExtractor`'s public path (issue #2682).
 *
 * Invariant: `extractEdges` reports face normals pointing OUT of a closed
 * solid whichever way its triangles are wound (unless `preserveNormals`), and
 * leaves a mesh whose signed volume is below the trust floor exactly as
 * wound. Fixtures are spelled out vertex by vertex so their winding is visible
 * in the file. The plain zero-volume sheet control lives in
 * `edge-extractor.test.ts`.
 */

import { describe, expect, it } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { EdgeExtractor } from './edge-extractor.js';
import { vec3, vec3Dot, vec3Lerp, vec3Sub } from './math.js';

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
const CENTRE = vec3(0.5, 0.5, 0.5);

describe('EdgeExtractor face-normal orientation (issue #2682)', () => {
  it.each([
    ['an outward-wound cube keeps outward normals', CUBE_OUTWARD_QUADS, false, 1],
    ['an inward-wound cube is reoriented outward', reversed(CUBE_OUTWARD_QUADS), false, 1],
    ['preserveNormals leaves an inward-wound cube inward', reversed(CUBE_OUTWARD_QUADS), true, -1],
  ] as const)('%s', (_name, quads, preserveNormals, sign) => {
    const edges = new EdgeExtractor(30).extractEdges(mesh(CUBE_POSITIONS, [...quads]), { preserveNormals });
    // Every face normal on every edge, dotted with (edge midpoint - cube centre).
    const dots = edges.flatMap((e) => {
      const out = vec3Sub(vec3Lerp(e.v0, e.v1, 0.5), CENTRE);
      return [e.face0Normal, e.face1Normal].map((n) => (n ? vec3Dot(n, out) : Number.NaN));
    });
    expect(dots).toHaveLength(24); // 12 crease edges x 2 faces
    expect(dots.every((d) => Math.sign(d) === sign)).toBe(true);
  });

  it('does not flip a nearly flat open strip whose tiny signed volume is below the trust floor', () => {
    // A 2 x 1 strip in the Y = 0 plane, wound counter-clockwise seen from +Y,
    // with the middle far vertex dipped to Y = -1e-5. Its signed volume is
    // about -1.7e-6: negative, but well inside the 1e-6 x diagonal^3 (~1.1e-5)
    // trust floor, so the winding test must stay inconclusive and keep +Y.
    const strip = [
      0, 0, 0, 1, 0, 0, 2, 0, 0,
      0, 0, 1, 1, -1e-5, 1, 2, 0, 1,
    ];
    const edges = new EdgeExtractor(30).extractEdges(mesh(strip, [[0, 3, 4, 1], [1, 4, 5, 2]]));
    const normalsY = edges.flatMap((e) => [e.face0Normal, e.face1Normal]).filter((n) => n !== null).map((n) => n.y);
    expect(normalsY.length).toBeGreaterThan(0);
    expect(normalsY.every((y) => y > 0.99)).toBe(true);
  });
});
