/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #5210: one garbage vertex used to widen the accumulated bounds for the rest
 * of the load, and every later clean batch compared against it and lost. A
 * later batch now drops the garbage vertex, keeps the rest, and is counted in
 * `boundsRecoveryFallbackCount`.
 */

import { describe, it, expect } from 'vitest';
import { CoordinateHandler } from './coordinate-handler.js';
import type { MeshData } from './types.js';

const GARBAGE = 1.0e30;

/** One triangle with the given vertices (x,y,z triples). */
function mesh(expressId: number, verts: number[], origin?: [number, number, number]): MeshData {
  return {
    expressId,
    positions: new Float32Array(verts),
    normals: new Float32Array(verts.length),
    indices: new Uint32Array([0, 1, 2]),
    color: [1, 1, 1, 1],
    ...(origin ? { origin } : {}),
  };
}

function meshAt(x: number, y: number, z: number): MeshData {
  return mesh(1, [x, y, z, x, y, z, x, y, z]);
}

/** A handler past its first-batch decision, with a validated frame (WASM RTC applied). */
function establishedHandler(): CoordinateHandler {
  const handler = new CoordinateHandler();
  handler.setWasmMetadata(1, { x: 2_600_000, y: 1_200_000, z: 0 });
  handler.processMeshesIncremental([meshAt(100, 0, 0), meshAt(-100, 0, 0)]);
  return handler;
}

describe('CoordinateHandler bounds recovery (#5210)', () => {
  it('one garbage batch does not poison the bounds of the rest of the load', () => {
    const handler = establishedHandler();
    handler.processMeshesIncremental([meshAt(GARBAGE, GARBAGE, GARBAGE)]);
    handler.processMeshesIncremental([meshAt(50, 20, 3)]);

    const info = handler.getFinalCoordinateInfo();
    expect(info.originalBounds.max.x).toBe(100);
    expect(info.originalBounds.max.y).toBe(20);
    expect(info.originalBounds.max.z).toBe(3);
    expect(info.originalBounds.min.x).toBe(-100);
    expect(info.boundsRecoveryFallbackCount).toBe(1);
    expect(handler.getCurrentCoordinateInfo()?.boundsRecoveryFallbackCount).toBe(1);
  });

  it('keeps the clean vertices of a batch whose last vertex is garbage', () => {
    const handler = establishedHandler();
    handler.processMeshesIncremental([mesh(2, [300, 0, 0, 300, 0, 0, GARBAGE, GARBAGE, GARBAGE])]);
    expect(handler.getFinalCoordinateInfo().originalBounds.max.x).toBe(300);
  });

  it('drops only the garbage, not geometry past the 10 km threshold', () => {
    // A long infrastructure model can legitimately reach past the 10 km
    // post-RTC threshold. A later batch keeps such a vertex, also when an
    // unrelated vertex of the same batch is garbage.
    const handler = establishedHandler();
    handler.processMeshesIncremental([meshAt(20_000, 0, 0), meshAt(GARBAGE, 0, 0)]);
    const info = handler.getFinalCoordinateInfo();
    expect(info.originalBounds.max.x).toBe(20_000);
    expect(info.boundsRecoveryFallbackCount).toBe(1);
  });

  it('counts once per poisoned batch, never for clean or empty batches, and resets', () => {
    const handler = establishedHandler();
    handler.processMeshesIncremental([meshAt(10, 0, 0)]);
    handler.processMeshesIncremental([]);
    handler.processMeshesIncremental([mesh(3, [])]);
    expect(handler.getFinalCoordinateInfo().boundsRecoveryFallbackCount).toBe(0);

    handler.processMeshesIncremental([meshAt(GARBAGE, 0, 0), meshAt(0, GARBAGE, 0)]);
    handler.processMeshesIncremental([meshAt(Infinity, 0, 0)]);
    expect(handler.getFinalCoordinateInfo().boundsRecoveryFallbackCount).toBe(2);

    // NaN on one axis leaves that axis looking empty while the others carry
    // garbage; the batch is still poisoned, and the garbage never lands.
    handler.processMeshesIncremental([meshAt(Number.NaN, GARBAGE, GARBAGE)]);
    const info = handler.getFinalCoordinateInfo();
    expect(info.boundsRecoveryFallbackCount).toBe(3);
    expect(info.originalBounds.max.y).toBeLessThan(1e7);

    handler.reset();
    handler.processMeshesIncremental([meshAt(10, 0, 0)]);
    expect(handler.getFinalCoordinateInfo().boundsRecoveryFallbackCount).toBe(0);
  });

  it('counts a garbage vertex in the middle of a mesh, which sampling missed (#14443)', () => {
    const handler = establishedHandler();
    handler.processMeshesIncremental([mesh(2, [10, 0, 0, GARBAGE, 0, 0, 300, 0, 0])]);
    const info = handler.getFinalCoordinateInfo();
    expect(info.originalBounds.max.x).toBe(300);
    expect(info.boundsRecoveryFallbackCount).toBe(1);
  });

  it('does not count clean batches at UTM-scale world coordinates', () => {
    // world = origin + position. A native producer (no setWasmMetadata) with
    // metre-scale positions is inferred RTC-applied even though its world
    // coordinates sit at real eastings/northings. A check against the 10 km
    // threshold would count every batch here.
    const handler = new CoordinateHandler();
    const utm = (id: number, e: number, n: number) =>
      mesh(id, [0, 0, 0, 1, 1, 0, 2, 0, 0.5], [e, n, 0]);
    for (let i = 0; i < 6; i++) {
      handler.processMeshesIncremental([utm(1 + i, 500_000 + i * 10, 5_000_000 + i * 10)]);
    }
    const info = handler.getFinalCoordinateInfo();
    expect(info.boundsRecoveryFallbackCount).toBe(0);
    expect(info.originalBounds.max.x).toBe(500_052);
  });
});
