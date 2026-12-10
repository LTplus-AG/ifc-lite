/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The 3D section cap strokes a joined cut by its outline, as the 2D drawing does (#13061): two layered walls of one
 * build-up meeting at a mitred L show no line along the mitre, neither from a layer's ring nor from the wall's base
 * polygon (the opaque union under its layers).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { Drawing2DGenerator, type SectionConfig } from '@ifc-lite/drawing-2d';
import { buildDrawingOutlineVertices } from '../../../../../packages/renderer/src/section-2d-lift.js';
import { capOverlayInput } from './cap-overlay.js';

type XZ = [number, number];

/** A vertical prism over the convex plan `footprint` (x, z), from y = 0 to 3. */
function prism(expressId: number, footprint: XZ[], materialId: number): MeshData {
  const n = footprint.length;
  const positions = new Float32Array([...footprint.flatMap(([x, z]) => [x, 0, z]), ...footprint.flatMap(([x, z]) => [x, 3, z])]);
  const indices: number[] = [];
  for (let i = 1; i + 1 < n; i++) indices.push(0, i + 1, i, n, n + i, n + i + 1);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    indices.push(i, j, n + j, i, n + j, n + i);
  }
  return {
    expressId, ifcType: 'IfcWall', modelIndex: 0, positions, normals: new Float32Array(positions.length),
    indices: new Uint32Array(indices), color: [0.7, 0.7, 0.7, 1], materialId,
  } as MeshData;
}

const PLAN: SectionConfig = {
  plane: { axis: 'y', position: 1.5, flipped: false },
  projectionDepth: 3, includeHiddenLines: false, creaseAngle: 30, scale: 100,
};

/** Two walls at an L, an outer layer (material 11) 0.1 thick and an inner one (12) 0.2 thick, mitred along x = z. */
async function layeredL(likeCuts?: false) {
  const generator = new Drawing2DGenerator();
  await generator.initialize();
  try {
    return await generator.generate([
      prism(1, [[0, 0], [4, 0], [4, 0.1], [0.1, 0.1]], 11),
      prism(1, [[0.1, 0.1], [4, 0.1], [4, 0.3], [0.3, 0.3]], 12),
      prism(2, [[0, 0], [0.1, 0.1], [0.1, 4], [0, 4]], 11),
      prism(2, [[0.1, 0.1], [0.3, 0.3], [0.3, 4], [0.1, 4]], 12),
    ], PLAN, {
      useGPU: false, includeProjection: false, includeEdges: false, includeHiddenLines: false, mergeLines: false,
      ...(likeCuts === false ? { likeCuts } : {}),
    });
  } finally {
    generator.dispose();
  }
}

/** The cap's stroked segments that run along the mitre (x = y in the plan's 2D frame). */
function mitreSegments(cut: Awaited<ReturnType<typeof layeredL>>): number {
  const { polygons, lines } = capOverlayInput(cut, false);
  const v = buildDrawingOutlineVertices(polygons, lines, (x, y) => [x, y, 0]) ?? new Float32Array();
  let n = 0;
  for (let i = 0; i < v.length; i += 6) {
    const [x1, y1, x2, y2] = [v[i], v[i + 1], v[i + 3], v[i + 4]];
    if (Math.abs(x1 - y1) < 1e-5 && Math.abs(x2 - y2) < 1e-5 && Math.abs(x1 - x2) > 1e-5) n++;
  }
  return n;
}

describe('section cap of like cuts joined at a mitre (#13061)', () => {
  it('strokes no line along the mitre of two layered walls of one build-up', async () => {
    const cut = await layeredL();
    assert.ok((cut.layerBaseCutPolygons ?? []).length > 0, 'each wall has a base polygon under its layers');
    assert.ok(cut.cutPolygons.some((p) => p.outline), 'the layers are joined');
    assert.equal(mitreSegments(cut), 0);
  });

  it('strokes the mitre when the walls are drawn one by one', async () => {
    assert.ok(mitreSegments(await layeredL(false)) > 0);
  });
});
