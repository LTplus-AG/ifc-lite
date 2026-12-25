/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as meshGeometryHash from './mesh-geometry-hash.js';

describe('sampleGeometryHash', () => {
  it('gives extrusions of one profile that differ only in height their own bucket', () => {
    // 96 vertices need a sampled stride; every third word (one axis) would miss the height.
    const prism = (h: number) => new Float32Array(Array.from({ length: 96 }, (_, v) => [v % 7, v % 2 ? h : 0, v % 5]).flat());
    const normals = new Float32Array(288), indices = new Uint32Array(288);
    const keys = [1, 2, 3, 4, 5].map((h) => meshGeometryHash.sampleGeometryHash(prism(h), normals, indices));
    assert.equal(new Set(keys).size, 5);
    assert.equal(meshGeometryHash.sampleGeometryHash(prism(3), normals, indices), keys[2]);
  });
});
