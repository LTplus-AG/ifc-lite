/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import { CoordinateHandler } from './coordinate-handler.js';
import type { MeshData } from './types.js';

function makeMesh(
  expressId: number,
  verts: number[],
  origin?: [number, number, number],
): MeshData {
  return {
    expressId,
    positions: new Float32Array(verts),
    normals: new Float32Array(verts.length),
    indices: new Uint32Array([0, 1, 2]),
    color: [1, 1, 1, 1],
    ...(origin ? { origin } : {}),
  };
}

describe('CoordinateHandler bounds and shifting helpers', () => {
  it('folds per-mesh origin into filtered bounds and shifts large-coordinate meshes to centroid', () => {
    const handler = new CoordinateHandler();
    const mesh = makeMesh(1, [0, 0, 0, 2, 0, 0, 0, 4, 0], [50_000, 0, 0]);

    const info = handler.processMeshes([mesh]);

    expect(info.hasLargeCoordinates).toBe(true);
    expect(info.originalBounds.min).toEqual({ x: 50_000, y: 0, z: 0 });
    expect(info.originalBounds.max).toEqual({ x: 50_002, y: 4, z: 0 });
    expect(info.originShift).toEqual({ x: 50_001, y: 2, z: 0 });
    expect(info.shiftedBounds).toEqual({
      min: { x: -1, y: -2, z: 0 },
      max: { x: 1, y: 2, z: 0 },
    });
    // The shift goes to the f64 origin; the f32 vertices keep their values (#15633).
    expect(mesh.origin).toEqual([-1, -2, 0]);
    expect(Array.from(mesh.positions)).toEqual([0, 0, 0, 2, 0, 0, 0, 4, 0]);
    expect(handler.toWorldCoordinates({ x: -1, y: 0, z: 0 })).toEqual({ x: 50_000, y: 2, z: 0 });
    expect(handler.toLocalCoordinates({ x: 50_000, y: 0, z: 0 })).toEqual({ x: -1, y: -2, z: 0 });
  });

  it('zeroes corrupted and non-finite vertices in-place during shiftPositions while preserving valid vertices', () => {
    const handler = new CoordinateHandler();
    const positions = new Float32Array([
      110, 220, 330,
      Number.NaN, 1, 2,
      20_000, 0, 0,
      105, 205, 305,
    ]);

    handler.shiftPositions(positions, { x: 100, y: 200, z: 300 }, 10_000);

    expect(Array.from(positions)).toEqual([
      10, 20, 30,
      0, 0, 0,
      0, 0, 0,
      5, 5, 5,
    ]);
  });

  it('accumulates trusted incremental batches and preserves origin', () => {
    const handler = new CoordinateHandler();

    handler.processTrustedMeshesIncremental([]);
    expect(handler.getCurrentCoordinateInfo()).toBeNull();

    handler.processTrustedMeshesIncremental([makeMesh(10, [0, 0, 0, 1, 2, 3], [100, 200, 300])]);
    handler.processTrustedMeshesIncremental([makeMesh(11, [-2, 0, 0, 4, 5, 6], [100, 200, 300])]);

    const current = handler.getCurrentCoordinateInfo();
    expect(current).not.toBeNull();
    expect(current?.hasLargeCoordinates).toBe(false);
    expect(current?.originShift).toEqual({ x: 0, y: 0, z: 0 });
    expect(current?.originalBounds).toEqual({
      min: { x: 98, y: 200, z: 300 },
      max: { x: 104, y: 205, z: 306 },
    });
    expect(handler.getFinalCoordinateInfo().originalBounds).toEqual(current?.originalBounds);

    handler.reset();
    expect(handler.getCurrentCoordinateInfo()).toBeNull();
  });

  it('preserves wasmMetadataProps on empty sync processMeshes and fallback getFinalCoordinateInfo', () => {
    const handler = new CoordinateHandler();
    handler.setWasmMetadata(0.001, { x: 500_000, y: 1_000_000, z: 0 }, undefined, [500_000, 1_000_000, 0]);

    const syncEmpty = handler.processMeshes([]);
    const fallbackFinal = handler.getFinalCoordinateInfo();

    for (const info of [syncEmpty, fallbackFinal]) {
      expect(info.hasLargeCoordinates).toBe(false);
      expect(info.lengthUnitScale).toBe(0.001);
      expect(info.wasmRtcOffset).toEqual({ x: 500_000, y: 1_000_000, z: 0 });
      expect(info.siteOrigin).toEqual({ x: 500_000, y: 1_000_000, z: 0 });
      expect(info.wasmRtcFrame).toBeDefined();
    }
  });
});
