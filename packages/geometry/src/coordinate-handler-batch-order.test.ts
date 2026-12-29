/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14443: geometry workers finish in any order, so a model's bounds must not
 * depend on which batch arrives first. Later batches used to sample only the
 * first and last vertex of each mesh: a mesh whose extreme vertex sits in the
 * middle counted in full only when its batch happened to be the first one.
 *
 * For a model the WASM moved to the origin, the limit for stray vertices
 * differed too: 10 km in the first batch, 10,000 km in every later one.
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

/** A mesh reaching from the origin to `x`, with the extreme vertex in the middle. */
function reach(expressId: number, x: number): MeshData {
  return { ...mesh(expressId, 1), positions: new Float32Array([0, 0, 0, x, 1, 0, 1, 0, 1]) };
}

describe('model already moved to the origin: one limit in every batch (#14443)', () => {
  const RTC = { x: 2_600_000, y: 1_200_000, z: 0 };
  const load = (...batches: MeshData[][]) => {
    const handler = new CoordinateHandler();
    handler.setWasmMetadata(1, RTC);
    for (const batch of batches) handler.processMeshesIncremental(batch);
    return handler.getFinalCoordinateInfo().shiftedBounds;
  };
  const building = () => reach(1, 40);
  // Strays sit where the model was before the move: its map coordinates.
  const strays = [['UTM, lowest easting', 166_000], ['LV95 northing', 1_200_000], ['LV95 easting', 2_600_000]] as const;

  it.each(strays)('leaves out a stray vertex in the first or a later batch: %s', (_name, x) => {
    const first = load([reach(2, x)], [building()]);
    const later = load([building()], [reach(2, x)]);
    const together = load([building(), reach(2, x)]);
    expect(first.max.x).toBe(40);
    expect(later).toEqual(first);
    expect(together).toEqual(first);
  });

  it('covers geometry that lies beyond the limit as a whole, in every order', () => {
    const far = [500_000, 500_100, 500_050].map((x, i) => () => mesh(i + 1, 1, [x, 0, 0]));
    for (const [a, b, c] of ORDERS) {
      const { min, max } = load([far[a]()], [far[b]()], [far[c]()]);
      expect([min.x, max.x]).toEqual([500_000, 500_101]);
    }
  });

  it('reports nothing while only geometry beyond the limit has arrived', () => {
    const handler = new CoordinateHandler();
    handler.setWasmMetadata(1, RTC);
    handler.processMeshesIncremental([mesh(1, 1, [500_000, 0, 0])]);
    expect(handler.getCurrentCoordinateInfo()).toBeNull();
    const far = handler.getFinalCoordinateInfo().shiftedBounds;
    expect([far.min.x, far.max.x]).toEqual([500_000, 500_001]);

    handler.processMeshesIncremental([building()]);
    expect(handler.getCurrentCoordinateInfo()?.shiftedBounds.max.x).toBe(40);
    expect(handler.getFinalCoordinateInfo().shiftedBounds.max.x).toBe(40);
  });

  it('keeps a 30 km railway whole, whichever end arrives first', () => {
    const pieces = [() => reach(1, 1_000), () => reach(2, 15_000), () => reach(3, 30_000)];
    for (const [a, b, c] of ORDERS) {
      expect(load([pieces[a]()], [pieces[b]()], [pieces[c]()]).max.x).toBe(30_000);
    }
  });

  it('keeps the railway and drops the stray when both are present', () => {
    const pieces = [() => building(), () => reach(2, 30_000), () => reach(3, 2_600_000)];
    for (const [a, b, c] of ORDERS) {
      expect(load([pieces[a]()], [pieces[b]()], [pieces[c]()]).max.x).toBe(30_000);
    }
  });

  it('gives a native model without a reported frame the same box, whichever part arrives first', () => {
    const near = () => mesh(1, 1), far = () => mesh(2, 1, [500_000, 0, 0]);
    for (const batches of [[[near()], [far()]], [[far()], [near()]], [[near(), far()]]]) {
      const handler = new CoordinateHandler();
      for (const batch of batches) handler.processMeshesIncremental(batch);
      const { min, max } = handler.getFinalCoordinateInfo().originalBounds;
      expect([min.x, max.x]).toEqual([0, 500_001]);
    }
  });

  it('leaves a stray out of a native model that lies mostly at the origin, in every order', () => {
    const parts = [() => mesh(1, 1), () => mesh(2, 5), () => mesh(3, 1, [500_000, 0, 0])];
    for (const order of ORDERS) {
      const handler = new CoordinateHandler();
      for (const k of order) handler.processMeshesIncremental([parts[k]()]);
      const { min, max } = handler.getFinalCoordinateInfo().originalBounds;
      expect([min.x, max.x, max.y]).toEqual([0, 1, 5]);
    }
  });

  it('keeps a native model that spans 100 km whole, in every order and grouping', () => {
    const parts = [() => mesh(1, 1, [99_997, 0, 0]), () => mesh(2, 5, [99_998, 0, 0]), () => mesh(3, 1, [100_000, 0, 0])];
    const groupings = ORDERS.flatMap(([a, b, c]) => [[[a], [b], [c]], [[a, b], [c]], [[a], [b, c]], [[a, b, c]]]);
    for (const batches of groupings) {
      const handler = new CoordinateHandler();
      for (const batch of batches) handler.processMeshesIncremental(batch.map((k) => parts[k]()));
      const { min, max } = handler.getFinalCoordinateInfo().originalBounds;
      expect([min.x, max.x, max.y], JSON.stringify(batches)).toEqual([99_997, 100_001, 5]);
    }
  });

  it('gives a mesh without a finite vertex no vote, and reads past a leading one', () => {
    const unusable = () => ({ ...mesh(1, 1), positions: new Float32Array(9).fill(NaN) });
    const leadingNaN = () => ({ ...mesh(2, 5), positions: new Float32Array([NaN, 0, 0, 0, 0, 0, 1, 5, 1]) });
    // One mesh at the origin, one stray: a tie, so the stray stays. Any vote of the unusable mesh would break it.
    const tie = [unusable, () => mesh(2, 5), () => mesh(3, 1, [500_000, 0, 0])];
    // Two at the origin against one stray, once the leading NaN is skipped.
    const local = [leadingNaN, () => mesh(4, 1), () => mesh(3, 1, [500_000, 0, 0])];
    for (const [parts, maxX] of [[tie, 500_001], [local, 1]] as const) {
      for (const order of ORDERS) {
        const handler = new CoordinateHandler();
        for (const k of order) handler.processMeshesIncremental([parts[k]()]);
        expect(handler.getFinalCoordinateInfo().originalBounds.max.x).toBe(maxX);
      }
    }
  });

  it('keeps every batch of a native model whose element origins are map coordinates', () => {
    const handler = new CoordinateHandler();
    for (const e of [500_000, 500_100, 500_050]) handler.processMeshesIncremental([mesh(1, 1, [e, 5_000_000, 0])]);
    const { min, max } = handler.getFinalCoordinateInfo().originalBounds;
    expect([min.x, max.x]).toEqual([500_000, 500_101]);
  });
});
