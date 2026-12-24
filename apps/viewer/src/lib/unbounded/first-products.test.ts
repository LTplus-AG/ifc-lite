/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FirstProducts } from './first-products.js';

describe('numbers of products seen before (#14796)', () => {
  it('tells them apart over their whole range', () => {
    const ids = [0, 31, 32, 65_535, 65_536, 2 ** 31, 2 ** 32 - 1];
    assert.deepEqual(new FirstProducts().rows(Uint32Array.from([...ids, ...ids])), ids.map((_, row) => row));
  });

  it('takes every row beyond its limit', () => {
    const limited = new FirstProducts(1);
    assert.deepEqual(limited.rows(Uint32Array.of(5, 70_000, 5, 70_000)), [0, 1, 3]);
  });

  it('goes on with the pages it has when there is no memory for more', () => {
    let asked = 0;
    const seen = new FirstProducts(undefined, () => {
      if (++asked > 1) throw new RangeError('Array buffer allocation failed');
      return new Uint32Array(2048);
    });
    assert.deepEqual(seen.rows(Uint32Array.of(5, 70_000, 5, 70_000)), [0, 1, 3]);
    assert.deepEqual(seen.rows(Uint32Array.of(5, 6, 140_000)), [1, 2]);
    assert.equal(asked, 2, 'it does not ask again');
  });
});
