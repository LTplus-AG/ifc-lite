/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { computeTransformMatrix, mapAxisPair } from '../src/index.js';

describe('mapAxisPair (#14849)', () => {
  it('returns the stated pair unchanged, and no rotation unless both are stated', () => {
    expect(mapAxisPair(3, 4)).toEqual([3, 4]);
    expect(mapAxisPair(0, 0)).toEqual([0, 0]);
    for (const [a, b] of [[undefined, undefined], [undefined, 1], [0, undefined], [-1, null], [null, 0.5]] as const) {
      expect(mapAxisPair(a, b)).toEqual([1, 0]);
    }
  });

  it('is what the transform matrix uses', () => {
    const placed = { id: 1, sourceCRS: 2, targetCRS: 3, eastings: 0, northings: 0, orthogonalHeight: 0 };
    expect(computeTransformMatrix({ ...placed, xAxisOrdinate: 1 }).slice(0, 2)).toEqual([1, 0]);
    expect(computeTransformMatrix({ ...placed, xAxisAbscissa: 0, xAxisOrdinate: 1 })[1]).toBeCloseTo(1, 15);
  });
});
