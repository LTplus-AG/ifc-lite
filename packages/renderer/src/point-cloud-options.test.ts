/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Witness tests for point-cloud render option defaults, stride/deviation range
 * sanitization, and classMask snapshot isolation via `PointCloudRenderer`.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PointCloudRenderer } from './pointcloud/point-cloud-renderer.js';

(globalThis as Record<string, unknown>).GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2 };
(globalThis as Record<string, unknown>).GPUBufferUsage ??= { VERTEX: 32, COPY_DST: 8, COPY_SRC: 4, UNIFORM: 64, STORAGE: 128 };

function pointDevice(): GPUDevice {
  return {
    limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28, maxComputeWorkgroupsPerDimension: 65_535 },
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({}),
    createBindGroup: () => ({}),
    createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, destroy() {} }),
    queue: { writeBuffer() {} },
  } as unknown as GPUDevice;
}

describe('PointCloudRenderer options (#13378)', () => {
  it('resolves all default render options including an all-visible 8-word classMask', () => {
    const renderer = new PointCloudRenderer(pointDevice(), 'rgba8unorm', 'depth32float', 1);
    const opts = renderer.getOptions();

    assert.equal(opts.colorMode, 'rgb');
    assert.deepEqual(opts.fixedColor, [1, 1, 1, 1]);
    assert.equal(opts.pointSize, 4);
    assert.equal(opts.sizeMode, 'attenuated');
    assert.equal(opts.worldRadius, 0.02);
    assert.equal(opts.roundShape, true);
    assert.equal(opts.previewStride, 1);
    assert.deepEqual(opts.deviationRange, { centerOffset: 0, halfRange: 0.05 });
    assert.equal(opts.classMask.length, 8);
    assert.ok(opts.classMask.every((word) => word === 0xFFFFFFFF));
  });

  it('sanitizes previewStride to an integer in 1..256', () => {
    const renderer = new PointCloudRenderer(pointDevice(), 'rgba8unorm', 'depth32float', 1);

    renderer.setOptions({ previewStride: 0 });
    assert.equal(renderer.getOptions().previewStride, 1);

    renderer.setOptions({ previewStride: -4 });
    assert.equal(renderer.getOptions().previewStride, 1);

    renderer.setOptions({ previewStride: Number.NaN });
    assert.equal(renderer.getOptions().previewStride, 1);

    renderer.setOptions({ previewStride: 3.9 });
    assert.equal(renderer.getOptions().previewStride, 3);

    renderer.setOptions({ previewStride: 500 });
    assert.equal(renderer.getOptions().previewStride, 256);

    renderer.setOptions({ previewStride: 4 });
    assert.equal(renderer.getOptions().previewStride, 4);
  });

  it('sanitizes non-finite centerOffset and non-positive or non-finite halfRange', () => {
    const renderer = new PointCloudRenderer(pointDevice(), 'rgba8unorm', 'depth32float', 1);

    renderer.setOptions({ deviationRange: { centerOffset: Number.NaN, halfRange: 0 } });
    assert.deepEqual(renderer.getOptions().deviationRange, { centerOffset: 0, halfRange: 1e-6 });

    renderer.setOptions({ deviationRange: { centerOffset: Number.POSITIVE_INFINITY, halfRange: -0.5 } });
    assert.deepEqual(renderer.getOptions().deviationRange, { centerOffset: 0, halfRange: 1e-6 });

    renderer.setOptions({ deviationRange: { centerOffset: 0.25, halfRange: Number.NaN } });
    assert.deepEqual(renderer.getOptions().deviationRange, { centerOffset: 0.25, halfRange: 1e-6 });

    renderer.setOptions({ deviationRange: { centerOffset: 0.25, halfRange: Number.POSITIVE_INFINITY } });
    assert.deepEqual(renderer.getOptions().deviationRange, { centerOffset: 0.25, halfRange: 1e-6 });

    renderer.setOptions({ deviationRange: { centerOffset: -0.02, halfRange: 0.1 } });
    assert.deepEqual(renderer.getOptions().deviationRange, { centerOffset: -0.02, halfRange: 0.1 });
  });

  it('isolates getOptions().classMask snapshots and preserves legacy 32-bit upper class words', () => {
    const renderer = new PointCloudRenderer(pointDevice(), 'rgba8unorm', 'depth32float', 1);

    const snapshot = renderer.getOptions().classMask;
    snapshot[0] = 0;
    assert.equal(renderer.getOptions().classMask[0], 0xFFFFFFFF);

    const beforeUpdate = renderer.getOptions().classMask;
    renderer.setOptions({ classMask: 0x1234 });
    assert.equal(beforeUpdate[0], 0xFFFFFFFF);

    const afterLegacyUpdate = renderer.getOptions().classMask;
    assert.equal(afterLegacyUpdate[0], 0x1234);
    for (let word = 1; word < 8; word++) {
      assert.equal(afterLegacyUpdate[word], 0xFFFFFFFF);
    }

    renderer.setOptions({ classMask: [0xABCD] });
    const afterArrayUpdate = renderer.getOptions().classMask;
    assert.equal(afterArrayUpdate[0], 0xABCD);
    assert.equal(afterArrayUpdate[1], 0xFFFFFFFF);
  });
});
