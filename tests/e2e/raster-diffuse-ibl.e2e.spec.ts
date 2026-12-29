/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, test } from '@playwright/test';
import { loadRasterRuntime } from '../../packages/renderer/src/raster-runtime.js';
import { mainShaderSource } from '../../packages/renderer/src/shaders/main.wgsl.js';
import { rasterSceneShader } from '../../packages/renderer/src/shaders/color-transfer.wgsl.js';
import { packEnvironmentUniforms, resolveEnvironment } from '../../packages/renderer/src/environment.js';
import { projectRasterDiffuseIrradiance } from '../../packages/renderer/src/core.js';

test('HDR diffuse lighting follows the probe and SDR ignores it (#13207)', async ({ page }) => {
  await loadRasterRuntime();
  const rgb = Float32Array.from({ length: 4 * 3 * 3 }, (_, i) => i < 12 && i % 3 === 0 ? 1 : 0);
  const diffuseIrradiance = projectRasterDiffuseIrradiance(4, 3, rgb);
  const env = { skyColor: [0.25, 0.25, 0.25] as [number, number, number], groundColor: [0.25, 0.25, 0.25] as [number, number, number] };
  const uniforms = [env, { ...env, diffuseIrradiance }].map((input) => Array.from(packEnvironmentUniforms(resolveEnvironment(input))));
  await page.goto('/');
  const frames = await page.evaluate(async ({ sources, uniforms }) => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) throw new Error('Diffuse IBL reference requires WebGPU');
    const device = await adapter.requestDevice();
    try {
      // Compile the production mesh shader, then sample its actual diffuse
      // helper on two unit normals through a small dedicated fragment entry.
      const witness = `
        @vertex fn witnessVertex(@builtin(vertex_index) id: u32) -> @builtin(position) vec4f {
          return vec4f(vec2f(f32(id & 1u), f32(id >> 1u)) * 4.0 - 1.0, 0.0, 1.0);
        }
        @fragment fn witnessFragment(@builtin(position) pixel: vec4f) -> @location(0) vec4f {
          let n = vec3f(0.0, select(-1.0, 1.0, pixel.x < 1.0), 0.0);
          return vec4f(diffuseIrradiance(n, mix(env.groundColor, env.skyColor, n.y * 0.5 + 0.5)), 1.0);
        }
      `;
      const output: number[][] = [];
      for (const [index, source] of sources.entries()) {
        const hdr = index === 2;
        const format = hdr ? 'rgba16float' : 'rgba8unorm';
        const module = device.createShaderModule({ code: source + witness });
        const pipeline = await device.createRenderPipelineAsync({
          layout: 'auto', vertex: { module, entryPoint: 'witnessVertex' },
          fragment: { module, entryPoint: 'witnessFragment', targets: [{ format }] },
        });
        const environment = new Float32Array(uniforms[index === 0 ? 0 : 1]);
        const uniform = device.createBuffer({ size: environment.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        device.queue.writeBuffer(uniform, 0, environment);
        const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(1), entries: [{ binding: 0, resource: { buffer: uniform } }] });
        const size = { width: 2, height: 1 };
        const target = device.createTexture({ size, format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
        const readback = device.createBuffer({ size: 256, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store' }] });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [] }));
        pass.setBindGroup(1, group);
        pass.draw(3);
        pass.end();
        encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow: 256 }, size);
        device.queue.submit([encoder.finish()]);
        await readback.mapAsync(GPUMapMode.READ);
        const data = readback.getMappedRange();
        output.push(hdr ? Array.from(new Uint16Array(data, 0, 8)) : Array.from(new Uint8Array(data, 0, 8)));
        readback.unmap();
      }
      return output;
    } finally {
      device.destroy();
    }
  }, { sources: [mainShaderSource, mainShaderSource, rasterSceneShader(mainShaderSource, 'rgba16float')], uniforms });

  expect(frames[0]).toEqual([64, 64, 64, 255, 64, 64, 64, 255]);
  expect(frames[1]).toEqual(frames[0]);
  const hdr = frames[2];
  expect(hdr[0]).toBeGreaterThan(0x3800); // Half-float 0.5.
  expect(hdr[4]).toBeLessThan(0x2e66); // Half-float 0.1.
  expect([hdr[1], hdr[2], hdr[5], hdr[6]]).toEqual([0, 0, 0, 0]);
});
