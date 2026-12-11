/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  exactInstancedBoundsScan,
  readOccurrenceOrigin,
  writeCompactOutwardBounds,
  writeInstancedOutwardBounds,
} from './clash-interval-bounds';

describe('clash-interval-bounds — f32 cancellation & outward containment', () => {
  it('encloses materialized 0 under q = 2^25 cancellation', () => {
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

  it('reads canonical f64 occurrence anchors at 88-byte instance stride (matching instanced-render.ts)', () => {
    const STRIDE = 88;
    const buf = new ArrayBuffer(STRIDE * 3);
    const dv = new DataView(buf);
    const anchors = new Float64Array([
      10.123456789012, 20.987654321098, 30.555555555555,
      60.651710510253906, 2.4700000286102295, -16.560546875,
      -500000.125, 123456.75, 42.0625,
    ]);
    const baseline = new Float32Array(anchors.length);
    for (let k = 0; k < 3; k += 1) {
      for (let a = 0; a < 3; a += 1) {
        const f32 = Math.fround(anchors[k * 3 + a]);
        baseline[k * 3 + a] = f32;
        dv.setFloat32(k * STRIDE + 48 + a * 4, f32, true);
      }
    }
    const tpl = {
      modelIndex: 0,
      positions: new Float32Array(0),
      indices: new Uint32Array(0),
      instanceData: buf,
      canonicalAnchors: anchors,
      canonicalMatrixTranslations: baseline,
    };
    for (let k = 0; k < 3; k += 1) {
      const got = readOccurrenceOrigin(tpl, k * STRIDE, dv);
      assert.deepEqual(got, [anchors[k * 3], anchors[k * 3 + 1], anchors[k * 3 + 2]]);
    }
    // Truncated canonicalAnchors must fall back to live f32 translation instead of reading undefined.
    const shortTpl = { ...tpl, canonicalAnchors: anchors.subarray(0, 3) };
    assert.deepEqual(readOccurrenceOrigin(shortTpl, 1 * STRIDE, dv), [baseline[3], baseline[4], baseline[5]]);
  });
});
