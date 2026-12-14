/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { startViewerDevServer } from './viewer-dev-server.js';
import { reflectionShader } from '../../packages/renderer/src/raster-reflections.js';

// The old resolution-dependent step was 1, 2.005 and 5.625 pixels respectively.
for (const size of [{ width: 65, height: 17 }, { width: 577, height: 385 }, { width: 1920, height: 1080 }]) {
  test(`reflection rays stop at thin occluders at ${size.width}×${size.height} (#13207)`, async ({ page }) => {
    await checkReflectionRay(page, size);
  });
}

async function checkReflectionRay(page: import('@playwright/test').Page, size: { width: number; height: number }) {
  await page.goto('/');
  const frames = await page.evaluate(async ({ shaders, size }) => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) throw new Error('Reflection reference requires WebGPU');
    const device = await adapter.requestDevice();
    try {
      device.pushErrorScope('validation');
      const x = Math.floor(size.width / 2);
      const y = Math.floor(size.height / 2);
      const wall = x + 12;
      const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
      const scene = device.createTexture({ size, format: 'rgba16float', usage: usage | GPUTextureUsage.COPY_DST });
      // A bright red wall starts twelve pixels to the right of the centre.
      const colors = new Uint16Array(size.width * size.height * 4);
      for (let i = 0; i < colors.length; i += 4) {
        if ((i / 4) % size.width >= wall) colors[i] = 0x4400; // 4.0 linear HDR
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
        const surface = device.createTexture({ size, format: 'rgba8unorm', sampleCount: samples, usage });
        const bind = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [
          { binding: 0, resource: scene.createView() }, { binding: 1, resource: depth.createView() },
          { binding: 2, resource: { buffer: camera } }, { binding: 3, resource: surface.createView() },
        ] });
        for (const scenario of ['visible', 'hidden', 'occluded', 'later', 'self', 'satin', 'matte'] as const) {
          // The HDR object ID attachment stores opaque roughness in alpha.
          const roughness = scenario === 'matte' ? 0.9 : scenario === 'satin' ? 0.4 : 0.1;
          // Compress depth for the self-hit control. The first sample is just
          // behind a surface within the thickness tolerance. The opposite
          // neighbour still supplies the original mirror tangent in both cases.
          const scale = scenario === 'self' ? 0.01 : 1;
          const matrices = Float32Array.from({ length: 32 }, (_, i) => Number(i % 16 % 5 === 0));
          // Keep the same world-space distance per column at every resolution.
          matrices[0] = 65 / size.width;
          matrices[16] = size.width / 65;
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
              ${first === null ? '' : `if (floor(p.x) == ${x + 1}.0) { return ${first}; }`}
              ${scenario === 'later' ? `if (floor(p.x) == ${x + 7}.0) { return 0.9; }` : ''}
              if (p.x >= ${x - 3}.0 && p.x < ${x + 1}.0) { return 0.7 - (p.x - ${x}.5) * 1.7320508 / 32.5 * ${scale}; }
              if (p.x >= ${wall}.0) { return ${scenario === 'hidden' ? '0.0' : 0.7 - 0.22 * scale}; }
              return 0.0;
            }` });
          const setup = await device.createRenderPipelineAsync({
            layout: 'auto', vertex: { module: fixture, entryPoint: 'vs' },
            fragment: { module: fixture, entryPoint: 'fs', targets: [{ format: 'rgba8unorm', writeMask: 0 }] },
            depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
            multisample: { count: samples },
          });
          const out = device.createTexture({ size, format: 'rgba8unorm', usage: usage | GPUTextureUsage.COPY_SRC });
          const encoder = device.createCommandEncoder();
          const fill = encoder.beginRenderPass({ colorAttachments: [{
            view: surface.createView(), loadOp: 'clear', clearValue: [0, 0, 0, roughness], storeOp: 'store',
          }], depthStencilAttachment: {
            view: depth.createView(), depthLoadOp: 'clear', depthClearValue: 0, depthStoreOp: 'store',
          } });
          fill.setPipeline(setup);
          fill.draw(3);
          fill.end();
          const pass = encoder.beginRenderPass({ colorAttachments: [{ view: out.createView(), loadOp: 'clear', storeOp: 'store' }] });
          pass.setPipeline(pipe);
          pass.setBindGroup(0, bind);
          // Only the reference row is read. Keep the full depth field for neighbours.
          pass.setScissorRect(0, y, size.width, 1);
          pass.draw(3);
          pass.end();
          const bytesPerRow = Math.ceil(size.width * 4 / 256) * 256;
          const read = device.createBuffer({ size: bytesPerRow, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
          encoder.copyTextureToBuffer({ texture: out, origin: [0, y] }, { buffer: read, bytesPerRow }, [size.width, 1]);
          device.queue.submit([encoder.finish()]);
          await read.mapAsync(GPUMapMode.READ);
          const bytes = new Uint8Array(read.getMappedRange());
          result.push({ samples, scenario, centre: [...bytes.slice(x * 4, x * 4 + 4)], sky: [...bytes.slice(0, 4)] });
          read.unmap();
          read.destroy();
          out.destroy();
        }
      }
      const error = await device.popErrorScope();
      if (error) throw new Error(error.message);
      return result;
    } finally {
      device.destroy();
    }
  }, { size, shaders: [1, 4].map(samples => ({ samples, code: reflectionShader(samples) })) });
  expect(frames).toHaveLength(14);
  for (const frame of frames) {
    // Schlick at cos(theta)=0.5 gives 7% of 4.0, or 71/255.
    // At roughness 0.4 the smoothstep fade retains 28% of the reflection.
    const expected = frame.scenario === 'visible' || frame.scenario === 'self' ? 71
      : frame.scenario === 'satin' ? 20 : 0;
    expect.soft(frame.centre[0], `${frame.samples}× ${frame.scenario}`).toBe(expected);
    expect(frame.centre.slice(1)).toEqual([0, 0, 255]);
    expect(frame.sky).toEqual([0, 0, 0, 255]);
  }
}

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
