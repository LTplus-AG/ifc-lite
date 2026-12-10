/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  exactInstancedBoundsScan,
  writeCompactOutwardBounds,
  writeInstancedOutwardBounds,
} from './clash-interval-bounds';

describe('clash-interval-bounds — f32 cancellation & outward containment', () => {
  it('encloses materialized 0 under q = 2^25 cancellation (GPT-6.2 Sol Finding #1)', () => {
    // q = 2^25: transformed local = q + 1, origin = -q.
    // Raw f64 corner math gives 1, while materializeInstances (f32 store -> q) + (-q) gives 0!
    const q = 2 ** 25;
    const localMin: [number, number, number] = [q + 1, 0, 0];
    const localMax: [number, number, number] = [q + 1, 0, 0];
    const mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const origin: [number, number, number] = [-q, 0, 0];

    const outward = new Float64Array(6);
    assert.equal(writeInstancedOutwardBounds(localMin, localMax, mat3, origin, outward, 0), true);

    // Exact two-step materialized coordinate is Math.fround(Math.fround(q + 1) - q) === 0
    const actual = Math.fround(Math.fround(q + 1) + -q);
    assert.equal(actual, 0);
    assert.ok(outward[0] <= actual && actual <= outward[3], `expected [${outward[0]}, ${outward[3]}] to contain ${actual}`);
  });

  it('encloses two-step compact decode under q = 2^25 cancellation', () => {
    const q = 2 ** 25;
    const compactBox = new Float64Array([q + 1, 0, 0, q + 1, 1, 1]);
    const decodeOrigin: [number, number, number] = [0, 0, 0];
    const placedOrigin: [number, number, number] = [-q, 0, 0];

    const outward = new Float64Array(6);
    assert.equal(writeCompactOutwardBounds(compactBox, decodeOrigin, placedOrigin, outward, 0), true);

    const actual = Math.fround(Math.fround(q + 1 - 0) + -q);
    assert.equal(actual, 0);
    assert.ok(outward[0] <= actual && actual <= outward[3]);
  });

  it('always encloses exactInstancedBoundsScan across 200 randomized rotated/shifted transforms', () => {
    let seed = 0x1337_beef;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0xffff_ffff;
    };
    const proto = new Float32Array([
      -1, -2, -0.5,  3, -2, -0.5,  3, 4, -0.5,  -1, 4, -0.5,
      -1, -2,  2.5,  3, -2,  2.5,  3, 4,  2.5,  -1, 4,  2.5,
    ]);
    const localMin: [number, number, number] = [-1, -2, -0.5];
    const localMax: [number, number, number] = [3, 4, 2.5];
    const outward = new Float64Array(6);
    const exact = new Float64Array(6);

    for (let t = 0; t < 200; t += 1) {
      const ang = rand() * Math.PI * 2;
      const c = Math.fround(Math.cos(ang));
      const s = Math.fround(Math.sin(ang));
      const mat3 = [c, s, 0, -s, c, 0, 0, 0, 1];
      const origin: [number, number, number] = [
        (rand() - 0.5) * 1e6,
        (rand() - 0.5) * 1e6,
        (rand() - 0.5) * 1e4,
      ];
      assert.equal(writeInstancedOutwardBounds(localMin, localMax, mat3, origin, outward, 0), true);
      assert.equal(exactInstancedBoundsScan(proto, mat3, origin, exact, 0), true);
      for (let a = 0; a < 3; a += 1) {
        assert.ok(outward[a] <= exact[a], `axis ${a} min ${outward[a]} > exact ${exact[a]}`);
        assert.ok(outward[a + 3] >= exact[a + 3], `axis ${a} max ${outward[a + 3]} < exact ${exact[a + 3]}`);
      }
    }
  });
});
