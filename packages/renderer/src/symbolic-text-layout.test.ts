/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { SymbolicTextPipeline } from './symbolic-overlay-pipelines.js';
import { GLYPH_HALO_PX, type GlyphInfo, type SymbolicTextAtlas } from './symbolic-text-atlas.js';
import type { PickClipState } from './pick-types.js';

// Node has no WebGPU globals. Define the integer flags read by SymbolicTextPipeline.
(globalThis as Record<string, unknown>).GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
(globalThis as Record<string, unknown>).GPUColorWrite ??= { ALL: 15 };
(globalThis as Record<string, unknown>).GPUBufferUsage ??= {
  COPY_DST: 8, VERTEX: 32, UNIFORM: 64, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16,
};
(globalThis as Record<string, unknown>).GPUTextureUsage ??= {
  TEXTURE_BINDING: 4, COPY_DST: 8, RENDER_ATTACHMENT: 16,
};

interface MockBuffer {
  label?: string;
  size: number;
  destroyed: number;
  destroy(): void;
}

interface MockTexture {
  label?: string;
  destroyed: number;
  createView(): GPUTextureView;
  destroy(): void;
}

interface WriteRecord {
  label?: string;
  data: Float32Array;
}

interface DrawCall {
  vertexCount: number;
  instanceCount: number;
  firstVertex: number;
  firstInstance: number;
}

function makeGlyph(u0: number, widthPx = 10): GlyphInfo {
  return {
    u0,
    v0: 0,
    u1: u0 + 0.25,
    v1: 0.25,
    widthPx,
    heightPx: 20,
    advancePx: 20,
    baselinePx: 15,
  };
}

function makeMockAtlas(totalAdvancePx = 40): SymbolicTextAtlas {
  const glyphsForContent = (content: string) => {
    if (content.length === 0) return [];
    if (content === 'AB') {
      return [
        { xOffsetPx: 4, glyph: makeGlyph(0, 10) },
        { xOffsetPx: 16, glyph: makeGlyph(0.25, 10) },
      ];
    }
    return [{ xOffsetPx: 0, glyph: makeGlyph(0, 10) }];
  };
  return {
    atlasSize: 64,
    glyphPx: 48,
    canvas: {},
    getVersion: () => 1,
    getPixels: () => new Uint8ClampedArray(64 * 64 * 4),
    layoutString: (content: string) => ({
      totalAdvancePx,
      glyphs: glyphsForContent(content),
    }),
  } as unknown as SymbolicTextAtlas;
}

function makeDeviceHarness() {
  const buffers: MockBuffer[] = [];
  const textures: MockTexture[] = [];
  const writes: WriteRecord[] = [];

  const device = {
    createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as GPUPipelineLayout,
    createShaderModule: () => ({}) as GPUShaderModule,
    createRenderPipeline: () => ({}) as GPURenderPipeline,
    createSampler: () => ({}) as GPUSampler,
    createBindGroup: () => ({}) as GPUBindGroup,
    createBuffer(desc: GPUBufferDescriptor): GPUBuffer {
      const buf: MockBuffer = {
        label: desc.label,
        size: desc.size,
        destroyed: 0,
        destroy() {
          this.destroyed++;
        },
      };
      buffers.push(buf);
      return buf as unknown as GPUBuffer;
    },
    createTexture(desc: GPUTextureDescriptor): GPUTexture {
      const tex: MockTexture = {
        label: desc.label,
        destroyed: 0,
        createView: () => ({}) as GPUTextureView,
        destroy() {
          this.destroyed++;
        },
      };
      textures.push(tex);
      return tex as unknown as GPUTexture;
    },
    queue: {
      writeBuffer(buffer: GPUBuffer, _offset: number, data: ArrayBufferView) {
        const mock = buffer as unknown as MockBuffer;
        writes.push({
          label: mock.label,
          data: new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)),
        });
      },
      writeTexture() {},
      copyExternalImageToTexture() {},
    },
  } as unknown as GPUDevice;

  return { device, buffers, textures, writes };
}

function makePassRecorder(): { pass: GPURenderPassEncoder; draws: DrawCall[] } {
  const draws: DrawCall[] = [];
  const pass = {
    setPipeline() {},
    setBindGroup() {},
    setVertexBuffer() {},
    draw(vertexCount: number, instanceCount = 1, firstVertex = 0, firstInstance = 0) {
      draws.push({ vertexCount, instanceCount, firstVertex, firstInstance });
    },
  } as unknown as GPURenderPassEncoder;
  return { pass, draws };
}

describe('SymbolicTextPipeline layout and uniform packing', () => {
  it('centers horizontally using visual glyph span rather than totalAdvancePx and clears on empty upload', () => {
    const { device, buffers, writes } = makeDeviceHarness();
    const pipeline = new SymbolicTextPipeline(device, 'bgra8unorm', 1, makeMockAtlas(40));

    pipeline.upload([{
      ownerId: 7,
      worldPos: [0, 0, 0],
      dirX: 1,
      dirZ: 0,
      height: 0.48,
      content: 'AB',
      alignment: 'center',
    }]);

    const instanceWrite = writes.find((w) => w.label === 'symbolic-text-instances');
    assert.ok(instanceWrite, 'must write static glyph instance buffer');
    assert.equal(instanceWrite.data.length, 54, '2 glyphs * 27 floats');

    // Visual span: first.xOffsetPx (4) to last.xOffsetPx + widthPx (16 + 10 = 26) => 22 px (not totalAdvancePx = 40).
    const wScale = 0.48 / 48;
    const expectedOffsetX = (4 - 22 * 0.5 - GLYPH_HALO_PX) * wScale;
    assert.ok(
      Math.abs(instanceWrite.data[22] - expectedOffsetX) < 1e-6,
      `expected visual-centered offsetX ${expectedOffsetX}, got ${instanceWrite.data[22]}`,
    );

    assert.equal(pipeline.hasGeometry(), true);
    assert.equal(pipeline.pickGlyphs.length, 2);
    assert.equal(pipeline.pickGlyphs[0].ownerId, 7);
    assert.equal(pipeline.pickGlyphs[0].targetPx, 14);
    assert.ok(Math.abs(pipeline.pickGlyphs[0].offsetSize[0] - expectedOffsetX) < 1e-6);

    const instanceBuf = buffers.find((b) => b.label === 'symbolic-text-instances');
    const rteBuf = buffers.find((b) => b.label === 'symbolic-text-rte-deltas');
    assert.ok(instanceBuf && rteBuf);

    pipeline.upload([]);
    assert.equal(pipeline.hasGeometry(), false);
    assert.equal(pipeline.pickGlyphs.length, 0);
    assert.equal(instanceBuf.destroyed, 1);
    assert.equal(rteBuf.destroyed, 1);
  });

  it('omits whitespace-only and zero-alpha labels from pickGlyphs while preserving billboard and targetPx override', () => {
    const { device, writes } = makeDeviceHarness();
    const pipeline = new SymbolicTextPipeline(device, 'bgra8unorm', 1, makeMockAtlas());

    pipeline.upload([
      {
        ownerId: 11,
        worldPos: [1, 0, 0],
        dirX: 1,
        dirZ: 0,
        height: 0.48,
        content: '  ',
        alignment: 'bottom-left',
      },
      {
        ownerId: 12,
        worldPos: [2, 0, 0],
        dirX: 1,
        dirZ: 0,
        height: 0.48,
        content: 'X',
        alignment: 'bottom-left',
        color: [1, 0, 0, 0],
      },
      {
        ownerId: 13,
        worldPos: [3, 0, 0],
        dirX: 1,
        dirZ: 0,
        height: 0.48,
        content: 'Y',
        alignment: 'bottom-left',
        billboard: true,
        targetPx: 32,
      },
    ]);

    assert.equal(pipeline.hasGeometry(), true);
    assert.equal(pipeline.pickGlyphs.length, 1);
    assert.equal(pipeline.pickGlyphs[0].ownerId, 13);
    assert.equal(pipeline.pickGlyphs[0].billboard, true);
    assert.equal(pipeline.pickGlyphs[0].targetPx, 32);

    const instanceWrite = writes.find((w) => w.label === 'symbolic-text-instances');
    assert.ok(instanceWrite);
    assert.equal(instanceWrite.data.length, 81, '3 glyphs * 27 floats');
    const thirdGlyphOffset = 2 * 27;
    assert.equal(instanceWrite.data[thirdGlyphOffset + 21], 1, 'billboard lane must be 1');
    assert.equal(instanceWrite.data[thirdGlyphOffset + 26], 32, 'targetPx override lane must be 32');
  });

  it('packs 208-byte uniform ABI with viewport, camera basis, and f64 RTE camera split', () => {
    const { device, writes } = makeDeviceHarness();
    const pipeline = new SymbolicTextPipeline(device, 'bgra8unorm', 1, makeMockAtlas());

    pipeline.upload([{
      origin: [100, 200, 300],
      worldPos: [0, 0, 0],
      dirX: 1,
      dirZ: 0,
      height: 0.48,
      content: 'A',
      alignment: 'bottom-left',
    }]);

    const viewProj = Float32Array.from({ length: 16 }, (_, i) => i + 1);
    const rteViewProj = Float32Array.from({ length: 16 }, (_, i) => i + 101);
    const rteCamera: [number, number, number] = [1_000_000.125, -500_000.0625, 42.25];
    const { pass } = makePassRecorder();

    pipeline.render(
      pass,
      viewProj,
      1280,
      720,
      [0, 0, -1],
      [0, 1, 0],
      18,
      rteViewProj,
      rteCamera,
    );

    const uniformWrite = writes.find((w) => w.label === 'symbolic-text-camera');
    assert.ok(uniformWrite, 'must upload camera uniform buffer');
    assert.equal(uniformWrite.data.length, 52, '208 bytes / 4');
    assert.deepEqual([...uniformWrite.data.subarray(0, 16)], [...viewProj]);
    assert.deepEqual([...uniformWrite.data.subarray(16, 32)], [...rteViewProj]);
    assert.deepEqual([uniformWrite.data[32], uniformWrite.data[33], uniformWrite.data[34]], [1280, 720, 18]);
    assert.deepEqual([uniformWrite.data[36], uniformWrite.data[37], uniformWrite.data[38]], [0, 0, -1]);
    assert.deepEqual([uniformWrite.data[40], uniformWrite.data[41], uniformWrite.data[42]], [0, 1, 0]);
    for (let axis = 0; axis < 3; axis++) {
      const high = Math.fround(rteCamera[axis]);
      const low = Math.fround(rteCamera[axis] - high);
      assert.equal(uniformWrite.data[44 + axis], high);
      assert.equal(uniformWrite.data[48 + axis], low);
    }
  });

  it('suppresses section-clipped glyph runs during render and destroys GPU resources idempotently', () => {
    const { device, buffers, textures } = makeDeviceHarness();
    const pipeline = new SymbolicTextPipeline(device, 'bgra8unorm', 1, makeMockAtlas());

    pipeline.upload([
      {
        ownerId: 1,
        worldPos: [0, 10, 0],
        dirX: 1,
        dirZ: 0,
        height: 0.48,
        content: 'C',
        alignment: 'bottom-left',
        sectionClipped: true,
      },
      {
        ownerId: 2,
        worldPos: [0.5, 0.5, 0.5],
        dirX: 1,
        dirZ: 0,
        height: 0.48,
        content: 'V',
        alignment: 'bottom-left',
        sectionClipped: true,
      },
    ]);

    const clip: PickClipState = {
      clipBox: { enabled: true, min: [0, 0, 0], max: [1, 1, 1] },
    };
    const { pass, draws } = makePassRecorder();
    pipeline.render(
      pass,
      new Float32Array(16),
      800,
      600,
      [1, 0, 0],
      [0, 1, 0],
      14,
      new Float32Array(16),
      [0, 0, 0],
      clip,
    );

    assert.deepEqual(draws, [{
      vertexCount: 4,
      instanceCount: 1,
      firstVertex: 0,
      firstInstance: 1,
    }]);

    pipeline.destroy();
    pipeline.destroy();
    assert.equal(pipeline.hasGeometry(), false);
    assert.equal(pipeline.pickGlyphs.length, 0);
    assert.ok(buffers.length >= 4);
    assert.equal(textures.length, 1);
    for (const buf of buffers) assert.equal(buf.destroyed, 1);
    for (const tex of textures) assert.equal(tex.destroyed, 1);
  });
});
