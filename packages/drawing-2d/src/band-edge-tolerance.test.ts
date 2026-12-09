/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A slab whose top lies exactly on the plan's band edge. The viewer derives the cut height as
 * `min + (percent / 100) * (max - min)`, so a 1.2 m cut over a 0 to 3 m model is 0.4 * 3 = 1.2000000000000002,
 * and a 1.2 m view depth puts the band edge one rounding error above the slab's top. The viewer derives a section's
 * or an elevation's position the same way, so a wall whose face lies on a section's band edge is the same case.
 */

import { describe, it, expect } from 'vitest';
import type { MeshData } from '@ifc-lite/geometry';
import { Drawing2DGenerator } from './drawing-generator.js';
import { createSectionConfig } from './section-config.js';

function box(expressId: number, ifcType: string, min: [number, number, number], max: [number, number, number]): MeshData {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const positions = new Float32Array([x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
    3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
  ]);
  return {
    expressId, ifcType, modelIndex: 0, positions, normals: new Float32Array(positions.length), indices,
    color: [1, 1, 1, 1], origin: [0, 0, 0],
  } as unknown as MeshData;
}

const CUT = 0 + (40 / 100) * (3 - 0);
const OPTIONS = { useGPU: false, mergeLines: false, includeProjection: true, includeEdges: true, includeHiddenLines: false } as const;

/** The projection lines drawn for a 0.3 m slab with its top at `slabTop`, on a plan cut at `CUT` with a 1.2 m view depth. */
async function slabLines(slabTop: number, clipProjectionBands: boolean): Promise<number> {
  const slab = box(7, 'IfcSlab', [0, slabTop - 0.3, 0], [4, slabTop, 4]);
  const config = createSectionConfig('y', CUT, {
    projectionDepth: 1.2, projectionBelowDepth: 1.2, projectionAboveDepth: 0.5, clipProjectionBands,
  });
  const generator = new Drawing2DGenerator();
  try {
    const drawing = await generator.generate([slab], config, OPTIONS);
    return drawing.lines.filter((l) => l.entityId === 7 && l.category === 'projection').length;
  } finally {
    generator.dispose();
  }
}

describe('a slab on the plan band edge', () => {
  it('the cut height carries the rounding the test is about', () => {
    expect(CUT).toBe(1.2000000000000002);
  });

  it('is drawn when its top lies on the band edge, clipped to the view depth or not', async () => {
    expect(await slabLines(0, true)).toBeGreaterThan(0);
    expect(await slabLines(0, false)).toBeGreaterThan(0);
  });

  it('is not drawn when its top is 1 µm under the band edge', async () => {
    expect(await slabLines(-1e-6, true)).toBe(0);
    expect(await slabLines(-1e-6, false)).toBe(0);
  });
});

/** The projection lines drawn for a 0.3 m wall with its face at `face`, on an `axis` section at `CUT` with a 1.2 m view depth. */
async function wallLines(axis: 'x' | 'z', face: number): Promise<number> {
  const lo: [number, number, number] = [0, 0, 0];
  const hi: [number, number, number] = [4, 3, 4];
  const i = axis === 'x' ? 0 : 2;
  lo[i] = face - 0.3;
  hi[i] = face;
  const wall = box(9, 'IfcWall', lo, hi);
  const config = createSectionConfig(axis, CUT, { projectionDepth: 1.2, clipProjectionBands: true });
  const generator = new Drawing2DGenerator();
  try {
    const drawing = await generator.generate([wall], config, OPTIONS);
    return drawing.lines.filter((l) => l.entityId === 9 && l.category === 'projection').length;
  } finally {
    generator.dispose();
  }
}

describe('a wall on a section\'s band edge', () => {
  it('is drawn when its face lies on the band edge', async () => {
    expect(await wallLines('x', 0)).toBeGreaterThan(0);
    expect(await wallLines('z', 0)).toBeGreaterThan(0);
  });

  it('is not drawn when its face is 1 µm short of the band edge', async () => {
    expect(await wallLines('x', -1e-6)).toBe(0);
    expect(await wallLines('z', -1e-6)).toBe(0);
  });
});
