/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { CoordinateHandler } from './coordinate-handler.js';
import type { MeshData } from './types.js';

function mesh(verts: number[], origin?: [number, number, number]): MeshData {
  return {
    expressId: 1, positions: new Float32Array(verts), normals: new Float32Array(verts.length),
    indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1], ...(origin ? { origin } : {}),
  };
}

/** 1 cm wide and 1 m high. */
const SLIVER = [0, 0, 0, 0.01, 0, 0, 0, 1, 0];
const FAR: [number, number, number] = [1_000_000, 0, 0];

function widthOf({ positions }: MeshData): number {
  const xs = [positions[0], positions[3], positions[6]];
  return Math.max(...xs) - Math.min(...xs);
}

/** Where a vertex is once the shift is undone. */
function worldX(handler: CoordinateHandler, m: MeshData, vertex: number): number {
  return (m.origin?.[0] ?? 0) + m.positions[vertex * 3] + handler.getOriginShift().x;
}

describe('recentring a mesh that has its own origin (#15633)', () => {
  it.each(['processMeshes', 'processMeshesIncremental'] as const)('%s keeps a 1 cm triangle 1 cm wide at 1000 km', (path) => {
    const handler = new CoordinateHandler();
    const sliver = mesh(SLIVER, [...FAR]);
    handler[path]([sliver]);

    expect(handler.getOriginShift().x).toBeCloseTo(1_000_000.005, 6);
    expect(widthOf(sliver)).toBeCloseTo(0.01, 8);
    expect(Array.from(sliver.positions)).toEqual(Array.from(new Float32Array(SLIVER)));
    expect(sliver.origin![0]).toBeCloseTo(-0.005, 6);
    expect(worldX(handler, sliver, 0)).toBeCloseTo(1_000_000, 6);
    expect(worldX(handler, sliver, 1)).toBeCloseTo(1_000_000.01, 6);
  });

  it('writes a new origin and leaves the array it was given alone', () => {
    const given: [number, number, number] = [...FAR];
    new CoordinateHandler().processMeshes([mesh(SLIVER, given)]);
    expect(given).toEqual(FAR);
  });

  it('keeps a mesh with an origin beside one without', () => {
    const handler = new CoordinateHandler();
    const local = mesh([0, 0, 0, 2, 0, 0, 0, 2, 0], [50_000, 0, 0]);
    const absolute = mesh([50_000, 0, 0, 50_002, 0, 0, 50_000, 2, 0]);
    handler.processMeshes([local, absolute]);
    for (const vertex of [0, 1, 2]) expect(worldX(handler, local, vertex)).toBe(worldX(handler, absolute, vertex));
    expect(absolute.origin).toBeUndefined();
    expect(Array.from(absolute.positions)).toEqual([-1, -1, 0, 1, -1, 0, -1, 1, 0]);
  });

  it('puts an unusable vertex at the local zero, near the model', () => {
    const handler = new CoordinateHandler();
    const damaged = mesh([0, 0, 0, Number.NaN, 0, 0, 2, 2, 0], [50_000, 0, 0]);
    handler.processMeshes([damaged]);
    expect(Array.from(damaged.positions)).toEqual([0, 0, 0, 0, 0, 0, 2, 2, 0]);
    expect(damaged.origin).toEqual([-1, -1, 0]);
  });
});
