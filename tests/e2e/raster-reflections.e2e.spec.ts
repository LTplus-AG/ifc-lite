/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { startViewerDevServer } from './viewer-dev-server.js';
import { reflectionShader } from '../../packages/renderer/src/raster-reflections.js';

test('reflection rays reject first-step occluders and miss empty depth (#13207)', async ({ page }) => {
  await page.goto('/');
  const frames = await page.evaluate(async (shaders) => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) throw new Error('Reflection reference requires WebGPU');
    const device = await adapter.requestDevice();
    try {
      const size = { width: 65, height: 17 };
      const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
      const scene = device.createTexture({ size, format: 'rgba16float', usage: usage | GPUTextureUsage.COPY_DST });
      // A bright red wall starts twelve pixels to the right of the centre.
      const colors = new Uint16Array(size.width * size.height * 4);
      for (let i = 0; i < colors.length; i += 4) {
        if ((i / 4) % size.width >= 44) colors[i] = 0x4400; // 4.0 linear HDR
        colors[i + 3] = 0x3c00;
      }
      device.queue.writeTexture({ texture: scene }, colors, { bytesPerRow: size.width * 8 }, size);
      const camera = device.createBuffer({ size: 128, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const result = [];
      for (const { samples, code } of shaders) {
        const module = device.createShaderModule({ code });
        const pipe = await device.createRenderPipelineAsync({
          layout: 'auto', vertex: { module, entryPoint: 'vertex' },
          fragment: { module, entryPoint: 'fragment', targets: [{ format: 'rgba8unorm' }] },
        });
        const depth = device.createTexture({ size, format: 'depth32float', sampleCount: samples, usage });
        const bind = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [
          { binding: 0, resource: scene.createView() }, { binding: 1, resource: depth.createView() },
          { binding: 2, resource: { buffer: camera } },
        ] });
        for (const scenario of ['visible', 'hidden', 'occluded', 'self'] as const) {
          // Compress depth for the self-hit control. The first sample is just
          // behind a surface within the thickness tolerance. The opposite
          // neighbour still supplies the original mirror tangent in both cases.
          const scale = scenario === 'self' ? 0.01 : 1;
          const matrices = Float32Array.from({ length: 32 }, (_, i) => Number(i % 16 % 5 === 0));
          matrices[10] = scale;
          matrices[26] = 1 / scale;
          device.queue.writeBuffer(camera, 0, matrices);
          const first = scenario === 'occluded' ? 0.9 : scenario === 'self' ? 0.7006 : null;
          // Orthographic reverse Z. The mirror at centre has dz/dx = -sqrt(3),
          // so its reflected ray drops 1/sqrt(3) per horizontal unit.
          const fixture = device.createShaderModule({ code: `
            @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
              return vec4f(vec2f(f32(i & 1u), f32(i >> 1u)) * 4.0 - 1.0, 0.0, 1.0);
            }
            @fragment fn fs(@builtin(position) p: vec4f) -> @builtin(frag_depth) f32 {
              ${first === null ? '' : `if (floor(p.x) == 33.0) { return ${first}; }`}
              if (p.x >= 29.0 && p.x < 33.0) { return 0.7 - (p.x - 32.5) * 1.7320508 / 32.5 * ${scale}; }
              if (p.x >= 44.0) { return ${scenario === 'hidden' ? '0.0' : 0.7 - 0.22 * scale}; }
              return 0.0;
            }` });
          const setup = await device.createRenderPipelineAsync({
            layout: 'auto', vertex: { module: fixture, entryPoint: 'vs' },
            fragment: { module: fixture, entryPoint: 'fs', targets: [] },
            depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
            multisample: { count: samples },
          });
          const out = device.createTexture({ size, format: 'rgba8unorm', usage: usage | GPUTextureUsage.COPY_SRC });
          const encoder = device.createCommandEncoder();
          const fill = encoder.beginRenderPass({ colorAttachments: [], depthStencilAttachment: {
            view: depth.createView(), depthLoadOp: 'clear', depthClearValue: 0, depthStoreOp: 'store',
          } });
          fill.setPipeline(setup);
          fill.draw(3);
          fill.end();
          const pass = encoder.beginRenderPass({ colorAttachments: [{ view: out.createView(), loadOp: 'clear', storeOp: 'store' }] });
          pass.setPipeline(pipe);
          pass.setBindGroup(0, bind);
          pass.draw(3);
          pass.end();
          const read = device.createBuffer({ size: 512, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
          encoder.copyTextureToBuffer({ texture: out, origin: [0, 8] }, { buffer: read, bytesPerRow: 512 }, [65, 1]);
          device.queue.submit([encoder.finish()]);
          await read.mapAsync(GPUMapMode.READ);
          const bytes = new Uint8Array(read.getMappedRange());
          result.push({ samples, scenario, centre: [...bytes.slice(128, 132)], sky: [...bytes.slice(0, 4)] });
          read.unmap();
          read.destroy();
          out.destroy();
        }
      }
      return result;
    } finally {
      device.destroy();
    }
  }, [1, 4].map(samples => ({ samples, code: reflectionShader(samples) })));
  expect(frames).toHaveLength(8);
  for (const frame of frames) {
    // Schlick at cos(theta)=0.5 gives 7% of 4.0, or 71/255.
    const expected = frame.scenario === 'visible' || frame.scenario === 'self' ? 71 : 0;
    expect.soft(frame.centre[0], `${frame.samples}× ${frame.scenario}`).toBe(expected);
    expect(frame.centre.slice(1)).toEqual([0, 0, 255]);
    expect(frame.sky).toEqual([0, 0, 0, 255]);
  }
});

test('hiding a wall clears its reflection through glass on the first TAA frame (#13207)', async ({ page }, info) => {
  const server = await startViewerDevServer('raster-reflections', { scanViewerEntries: false });
  try {
    await page.goto(new URL('/oauth/autodesk/callback', server.url).href);
    const url = `/@fs/${fileURLToPath(new URL('./raster-reflections.gpu.ts', import.meta.url))}`;
    const report = await page.evaluate(async path => {
      const witness: typeof import('./raster-reflections.gpu.js') = await import(path);
      return witness.reflectionHide();
    }, url);
    await info.attach('reflection-hide', { body: JSON.stringify(report), contentType: 'application/json' });
    expect(report.error).toBeUndefined();
    expect(report.accumulated).toBe(true);
    expect(report.reusedAfterHide).toBe(false);
    expect(report.wall).toBeGreaterThan(100);
    expect(report.reflected).toBeGreaterThan(100);
    expect(report.stale).toBe(0);
  } finally {
    await server.close();
  }
});
