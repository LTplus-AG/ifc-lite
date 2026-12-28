/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';

import { sumResidentGpuBytes } from './render-stats.js';

it('counts a shared texture once but keeps every drawable buffer (#15541)', () => {
  const texture = { width: 8, height: 4, depthOrArrayLayers: 2 };
  const input = {
    batches: [{ vertexBuffer: { size: 64 }, indexBuffer: { size: 12 } }],
    partialBatches: [],
    meshes: [],
    instanced: [],
    textured: [
      { texture, vertexBuffer: { size: 96 }, indexBuffer: { size: 12 }, uniformBuffer: { size: 32 } },
      { texture, vertexBuffer: { size: 192 }, indexBuffer: { size: 24 }, uniformBuffer: { size: 32 } },
    ],
  };
  const buffers = 96 + 12 + 32 + 192 + 24 + 32;
  const shared = sumResidentGpuBytes(input);
  assert.equal(shared.textured, buffers + 256);
  assert.equal(shared.total, 76 + buffers + 256);

  // A second allocation with identical dimensions must still count in full.
  const distinct = sumResidentGpuBytes({
    ...input,
    textured: input.textured.map(t => ({ ...t, texture: { ...texture } })),
  });
  assert.equal(distinct.textured, buffers + 512);
  assert.equal(distinct.total, 76 + buffers + 512);
});

it('counts six images across the Convento texture maps (#15541)', () => {
  // IFCINDEXEDTRIANGLETEXTUREMAP references in textures/ifc-hbim-convento-textures.ifczip,
  // in image order #34, #53, #72, #91, #105, #119. Buffer sizes are illustrative.
  const textured = [18, 18, 20, 20, 19, 18].flatMap(count => {
    const texture = { width: 4096, height: 4096, depthOrArrayLayers: 1 };
    return Array.from({ length: count }, () => ({
      texture, vertexBuffer: { size: 96 }, indexBuffer: { size: 12 },
    }));
  });
  const bytes = sumResidentGpuBytes({ batches: [], partialBatches: [], meshes: [], instanced: [], textured });
  const expected = 384 * 1024 * 1024 + 113 * (96 + 12);
  assert.equal(bytes.textured, expected);
  assert.equal(bytes.total, expected);
});
