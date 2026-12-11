/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, test } from '@playwright/test';
import { MathUtils } from '../../packages/renderer/src/math.js';
import { RasterTemporalHistory } from '../../packages/renderer/src/raster-temporal-history.js';
import { packTemporalParams, TEMPORAL_PARAMS_BYTES, temporalRasterShader } from '../../packages/renderer/src/raster-temporal-shader.js';
import { VisibilityEpochTracker } from '../../packages/renderer/src/visibility-epoch.js';

test('stationary hide rejects every stale temporal pixel (#13207)', async ({ page }) => {
  const visibility = new VisibilityEpochTracker();
  const history = new RasterTemporalHistory();
  const hidden = new Set<number>();
  const frame = () => ({
    width: 3, height: 1, geometryVersion: 1,
    visibilityVersion: visibility.update(hidden, undefined),
    viewProjection: MathUtils.identity(), eye: [0, 0, 0] as const,
  });
  history.submitted(frame());
  const before = history.reproject(frame());
  hidden.add(42);
  const after = history.reproject(frame());
  expect(before).not.toBeNull();
  await page.goto('/');
  const frames = await page.evaluate(async ({ code, paramsBytes, packedParams }) => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) throw new Error('The temporal raster reference requires WebGPU');
    const device = await adapter.requestDevice();
    try {
      const module = device.createShaderModule({ code });
      const layout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
          { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
          { binding: 4, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        ],
      });
      const pipeline = await device.createRenderPipelineAsync({
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: { module, entryPoint: 'vertex' },
        fragment: { module, entryPoint: 'fragment', targets: [{ format: 'rgba8unorm' }, { format: 'r32float' }] },
      });
      const size = { width: 3, height: 1 };
      const texture = (format: GPUTextureFormat, usage: GPUTextureUsageFlags) => device.createTexture({ size, format, usage });
      const sampled = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST;
      const attached = GPUTextureUsage.RENDER_ATTACHMENT;
      const current = texture('rgba8unorm', sampled);
      const previous = texture('rgba8unorm', sampled);
      const previousDepth = texture('r32float', sampled);
      const depth = texture('depth32float', GPUTextureUsage.TEXTURE_BINDING | attached);
      const target = texture('rgba8unorm', attached | GPUTextureUsage.COPY_SRC);
      const targetDepth = texture('r32float', attached);
      const red = [255, 0, 0, 255];
      const black = [0, 0, 0, 255];
      // The middle object's removal reveals a coplanar black surface. A
      // neighboring red pixel prevents neighborhood clamping alone from hiding a ghost.
      device.queue.writeTexture({ texture: current }, new Uint8Array([...red, ...black, ...black]), { bytesPerRow: 12 }, size);
      device.queue.writeTexture({ texture: previous }, new Uint8Array([...red, ...red, ...black]), { bytesPerRow: 12 }, size);
      device.queue.writeTexture({ texture: previousDepth }, new Float32Array([0.5, 0.5, 0.5]), { bytesPerRow: 12 }, size);
      const prepare = device.createCommandEncoder();
      prepare.beginRenderPass({ colorAttachments: [], depthStencilAttachment: {
        view: depth.createView(), depthClearValue: 0.5, depthLoadOp: 'clear', depthStoreOp: 'store',
      } }).end();
      device.queue.submit([prepare.finish()]);

      const params = device.createBuffer({ size: paramsBytes, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const readback = device.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const bind = device.createBindGroup({
        layout, entries: [
          { binding: 0, resource: current.createView() }, { binding: 1, resource: depth.createView() },
          { binding: 2, resource: previous.createView() }, { binding: 3, resource: previousDepth.createView() },
          { binding: 4, resource: { buffer: params } },
        ],
      });
      const output: number[][] = [];
      for (const packed of packedParams) {
        device.queue.writeBuffer(params, 0, new Uint8Array(packed));
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({
          colorAttachments: [target, targetDepth].map((item) => ({ view: item.createView(), loadOp: 'clear', storeOp: 'store' })),
        });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bind);
        pass.draw(3);
        pass.end();
        encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow: 256 }, size);
        device.queue.submit([encoder.finish()]);
        await readback.mapAsync(GPUMapMode.READ);
        output.push([...new Uint8Array(readback.getMappedRange(), 0, 12)]);
        readback.unmap();
      }
      return output;
    } finally {
      device.destroy();
    }
  }, {
    code: temporalRasterShader(1), paramsBytes: TEMPORAL_PARAMS_BYTES,
    // The production packing, so the shader reads exactly what the renderer writes.
    packedParams: [before, after].map((m) => Array.from(new Uint8Array(packTemporalParams(m)))),
  });
  expect(frames[0][4]).toBeGreaterThan(0);
  expect(frames[1]).toEqual([255, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255]);
});
