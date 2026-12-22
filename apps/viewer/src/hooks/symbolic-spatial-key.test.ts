/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { spatialBucketKey } from './symbolic-parse-cache-keys.js';

it('gives equal lookups one key whatever their insertion order', () => {
  const maps = [undefined, new Map<number, number>(), new Map([[9, -0.25], [2, 1e20], [0, -1000], [42, 1.123456789]])];
  for (const a of maps) for (const b of maps) {
    assert.equal(spatialBucketKey(a && new Map([...a].reverse()), b && new Map([...b].reverse())), spatialBucketKey(a, b));
  }
  assert.equal(spatialBucketKey(new Map([[1, -0]]), undefined), spatialBucketKey(new Map([[1, 0]]), undefined));
});

it('keeps an absent lookup, an empty one and the two lookups apart', () => {
  const pairs = new Map([[1, 2]]);
  const keys = [
    spatialBucketKey(undefined, undefined), spatialBucketKey(new Map(), undefined),
    spatialBucketKey(undefined, new Map()), spatialBucketKey(new Map(), new Map()),
    spatialBucketKey(pairs, undefined), spatialBucketKey(undefined, pairs), spatialBucketKey(pairs, pairs),
  ];
  assert.equal(new Set(keys).size, keys.length);
});

it('changes with any single id or value, however small the change', () => {
  const base = new Map(Array.from({ length: 2_000 }, (_, i) => [i * 7 + 1, (i % 12) + 1] as const));
  const seen = new Set([spatialBucketKey(base, undefined)]);
  let expected = 1;
  const add = (map: Map<number, number>) => { seen.add(spatialBucketKey(map, undefined)); expected += 1; };
  for (const [id, value] of base) {
    add(new Map(base).set(id, value + 12)); // moved to a storey no element has
    const renumbered = new Map(base);
    renumbered.delete(id);
    renumbered.set(id + 1, value);
    add(renumbered);
  }
  // Swapping two elements' storeys keeps every id and every value in the maps.
  add(new Map(base).set(1, 2).set(8, 1));
  // Fractions and exponents, as storey elevations have.
  add(new Map(base).set(1, 1 + Number.EPSILON));
  add(new Map(base).set(1, 1e300));
  add(new Map(base).set(1, -1));
  assert.equal(seen.size, expected);
});
