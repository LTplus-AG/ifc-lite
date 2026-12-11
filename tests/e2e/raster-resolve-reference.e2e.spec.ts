/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, test } from '@playwright/test';
import { RASTER_RESOLVE_SHADER } from '../../packages/renderer/src/raster-resolve.js';

test('HDR resolve matches reference pixels at two exposures (#13207)', async ({ page }) => {
  await page.goto('/');
  const frames = await page.evaluate(async (code) => {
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
      // Four neutral half-float swatches. Two are brighter than SDR white.
      const rgb = [0x2800, 0x3400, 0x4000, 0x4800];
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
  }, RASTER_RESOLVE_SHADER);

  // Reference swatches for the neutral shoulder, ACES fit, and AgX in sRGB,
  // independently evaluated at 0 EV and +1 EV.
  const reference = [
    [49, 137, 251, 254], [71, 188, 253, 255],
    [40, 165, 245, 255], [71, 206, 252, 255],
    [52, 143, 224, 248], [79, 174, 239, 254],
  ];
  for (const [index, grayscale] of reference.entries()) {
    const expected = grayscale.flatMap((v) => [v, v, v, 255]);
    expect(frames[index]).toHaveLength(expected.length);
    for (const [channel, value] of expected.entries()) {
      expect(Math.abs(frames[index][channel] - value), `frame ${index}, channel ${channel}`).toBeLessThanOrEqual(2);
    }
  }
});
