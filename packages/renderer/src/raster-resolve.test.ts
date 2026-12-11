/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as rasterResolve from './raster-resolve.js';

(globalThis as Record<string, unknown>).GPUBufferUsage = { UNIFORM: 64, COPY_DST: 8 };
(globalThis as Record<string, unknown>).GPUTextureUsage = { RENDER_ATTACHMENT: 16, TEXTURE_BINDING: 4 };

function mockDevice() {
  const writes: Float32Array[] = [];
  let destroyedBuffers = 0;
  const device = {
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBuffer: ({ size }: { size: number }) => ({
      size,
      destroy() { destroyedBuffers++; },
    }),
    createTexture: ({ size }: { size: { width: number; height: number } }) => ({
      width: size.width,
      height: size.height,
      createView: () => ({}),
      destroy() {},
    }),
    createBindGroup: () => ({}),
    queue: {
      writeBuffer(_buf: unknown, _offset: number, data: ArrayBuffer, byteOffset = 0, byteLength = data.byteLength) {
        writes.push(new Float32Array(data.slice(byteOffset, byteOffset + byteLength)));
      },
    },
  } as unknown as GPUDevice;
  return { device, writes, getDestroyedBuffers: () => destroyedBuffers };
}

describe('RasterResolve tone mapping and exposure (#12435)', () => {
  it('matches display-encoded swatches for all curves and exposures (#13207)', () => {
    const references = {
      none: [[49, 137, 251, 254], [71, 188, 253, 255]],
      aces: [[40, 165, 245, 255], [71, 206, 252, 255]],
      agx: [[52, 143, 224, 248], [79, 174, 239, 254]],
    };
    for (const mode of ['none', 'aces', 'agx'] as const) {
      for (const [ev, expected] of references[mode].entries()) {
        for (const [index, linear] of [0.03125, 0.25, 2, 8].entries()) {
          const rgb = rasterResolve.resolveToneMapRgb(linear, linear, linear, mode, ev);
          assert.ok(rgb.every((v) => Math.abs(v * 255 - expected[index]) <= 2), `${mode} at ${ev} EV, linear ${linear}: ${rgb}`);
        }
      }
    }
  });

  it('compresses HDR highlights monotonically into [0, 1] for both ACES and AgX', () => {
    for (const mode of ['aces', 'agx'] as const) {
      const black = rasterResolve.resolveToneMapRgb(0, 0, 0, mode, 0);
      assert.ok(black.every((c) => c >= 0 && c < 0.02), `${mode} maps black near 0`);
      let prev = -1;
      for (const lum of [0.05, 0.2, 0.5, 1.0, 2.0, 4.0, 10.0]) {
        const [r, g, b] = rasterResolve.resolveToneMapRgb(lum, lum, lum, mode, 0);
        assert.ok(r >= 0 && r <= 1 && g >= 0 && g <= 1 && b >= 0 && b <= 1, `${mode} stays in [0, 1] at lum=${lum}`);
        assert.ok(r > prev, `${mode} must be strictly monotonic (${r} > ${prev} at lum=${lum})`);
        prev = r;
      }
      // Bright HDR input (4.0) should remain below 1.0 (soft roll-off, no hard clip at 1.0).
      const [bright] = rasterResolve.resolveToneMapRgb(4.0, 4.0, 4.0, mode, 0);
      assert.ok(bright > 0.7 && bright <= 1.0, `${mode} rolls off bright HDR highlights cleanly`);
    }
  });

  it('packs uniforms, updates GPU buffer on setOptions, and cleans up on destroy', () => {
    const { device, writes, getDestroyedBuffers } = mockDevice();
    const resolve = new rasterResolve.RasterResolve(device, 'bgra8unorm');
    assert.equal(writes.length, 1);
    assert.deepEqual(Array.from(writes[0]), [0, 1, 0, 0], 'defaults to none (0) at exposure 1.0');

    assert.equal(typeof resolve.setOptions, 'function');
    resolve.setOptions({ toneMapping: 'aces', exposureEv: 1 });
    assert.deepEqual(Array.from(writes[1]), [1, 2, 0, 0]);

    resolve.setOptions({ toneMapping: 'agx', exposureEv: -1 });
    assert.deepEqual(Array.from(writes[2]), [2, 0.5, 0, 0]);

    // Extreme or non-finite exposure is clamped safely.
    resolve.setOptions({ exposureEv: 99 });
    assert.equal(writes[3][1], 256);
    resolve.setOptions({ exposureEv: Number.NaN });
    assert.equal(writes[4][1], 1);

    resolve.sceneView(640, 480);
    resolve.destroy();
    assert.equal(getDestroyedBuffers(), 1);
  });
});
