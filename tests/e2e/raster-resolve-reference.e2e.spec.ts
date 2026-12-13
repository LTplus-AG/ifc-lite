/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, test } from '@playwright/test';
import { RASTER_RESOLVE_SHADER } from '../../packages/renderer/src/raster-resolve.js';
import { RESOLVE_SWATCH_HALF, RESOLVE_SWATCH_REFERENCE } from '../../packages/renderer/src/__fixtures__/raster-resolve-swatches.js';

test('HDR resolve matches reference pixels at two exposures (#13207)', async ({ page }) => {
  await page.goto('/');
  const frames = await page.evaluate(async ({ code, rgb }) => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) throw new Error('The raster resolve reference requires a WebGPU adapter');
    const device = await adapter.requestDevice();
    try {
      const shader = device.createShaderModule({ code });
      const pipeline = await device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: shader, entryPoint: 'vertex' },
        fragment: { module: shader, entryPoint: 'fragment', targets: [{ format: 'rgba8unorm' }] },
      });
      const size = { width: 4, height: 1 };
      const scene = device.createTexture({
        size, format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      device.queue.writeTexture({ texture: scene }, new Uint16Array(rgb.flatMap((c) => [c, c, c, 0x3c00])),
        { bytesPerRow: 32 }, size);
      const target = device.createTexture({
        size, format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      });
      const params = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.UNIFORM });
      const pixels = device.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const binding = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: scene.createView() }, { binding: 1, resource: { buffer: params } }],
      });
      const frames: number[][] = [];
      for (const [mode, exposure] of [[0, 1], [0, 2], [1, 1], [1, 2], [2, 1], [2, 2]]) {
        device.queue.writeBuffer(params, 0, new Float32Array([mode, exposure, 0, 0]));
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({
          colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store' }],
        });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, binding);
        pass.draw(3);
        pass.end();
        encoder.copyTextureToBuffer({ texture: target }, { buffer: pixels, bytesPerRow: 256 }, size);
        device.queue.submit([encoder.finish()]);
        await pixels.mapAsync(GPUMapMode.READ);
        frames.push(Array.from(new Uint8Array(pixels.getMappedRange(), 0, 16)));
        pixels.unmap();
      }
      return frames;
    } finally {
      device.destroy();
    }
  }, { code: RASTER_RESOLVE_SHADER, rgb: [...RESOLVE_SWATCH_HALF] });

  // Frames run none, ACES, AgX, each at 0 EV then +1 EV.
  const reference = (['none', 'aces', 'agx'] as const).flatMap((mode) => RESOLVE_SWATCH_REFERENCE[mode]);
  for (const [index, grayscale] of reference.entries()) {
    const expected = grayscale.flatMap((v) => [v, v, v, 255]);
    expect(frames[index]).toHaveLength(expected.length);
    for (const [channel, value] of expected.entries()) {
      expect(Math.abs(frames[index][channel] - value), `frame ${index}, channel ${channel}`).toBeLessThanOrEqual(2);
    }
  }
});
