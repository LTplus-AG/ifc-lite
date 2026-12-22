/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14443: geometry workers finish in any order, so a model's bounds must not
 * depend on which batch arrives first. Later batches used to sample only the
 * first and last vertex of each mesh: a mesh whose extreme vertex sits in the
 * middle counted in full only when its batch happened to be the first one.
 */

import { describe, it, expect } from 'vitest';
import { CoordinateHandler } from './coordinate-handler.js';
import type { MeshData } from './types.js';

/** A triangle whose middle vertex alone reaches `y`. */
function mesh(expressId: number, y: number, origin?: [number, number, number]): MeshData {
  return {
    expressId,
    positions: new Float32Array([0, 0, 0, 1, y, 0, 1, 0, 1]),
    normals: new Float32Array(9),
    indices: new Uint32Array([0, 1, 2]),
    color: [1, 1, 1, 1],
    ...(origin ? { origin } : {}),
  };
}

const MODEL: Array<() => MeshData> = [
  () => mesh(1, 5),
  () => mesh(2, 1),
  () => mesh(3, -3, [10, 0, 0]),
];
const ORDERS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
const EXPECTED = { min: { x: 0, y: -3, z: 0 }, max: { x: 11, y: 5, z: 1 } };

describe('model bounds in every batch order (#14443)', () => {
  it.each(ORDERS)('no RTC shift applied: %i, %i, %i', (...order) => {
    const handler = new CoordinateHandler();
    handler.setWasmMetadata(1, null);
    for (const k of order) handler.processMeshesIncremental([MODEL[k]()]);
    expect(handler.getFinalCoordinateInfo().shiftedBounds).toEqual(EXPECTED);
  });

  it.each(ORDERS)('RTC shift applied: %i, %i, %i', (...order) => {
    const handler = new CoordinateHandler();
    handler.setWasmMetadata(1, { x: 2_600_000, y: 1_200_000, z: 0 });
    for (const k of order) handler.processMeshesIncremental([MODEL[k]()]);
    expect(handler.getFinalCoordinateInfo().shiftedBounds).toEqual(EXPECTED);
  });

  it.each(ORDERS)('trusted native batches: %i, %i, %i', (...order) => {
    const handler = new CoordinateHandler();
    for (const k of order) handler.processTrustedMeshesIncremental([MODEL[k]()]);
    expect(handler.getFinalCoordinateInfo().shiftedBounds).toEqual(EXPECTED);
  });
});
