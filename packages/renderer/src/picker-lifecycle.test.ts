/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Picker } from './picker.js';
import type { WebGPUDevice } from './device.js';
import type { Mesh } from './types.js';
import type { LanePickInput } from './lane-pick-pass.js';

(globalThis as Record<string, unknown>).GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
(globalThis as Record<string, unknown>).GPUBufferUsage ??= {
  MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16,
  VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512,
};
(globalThis as Record<string, unknown>).GPUTextureUsage ??= {
  COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16,
};
(globalThis as Record<string, unknown>).GPUMapMode ??= { READ: 1, WRITE: 2 };

interface MockBuffer {
  label?: string;
  size: number;
  data: ArrayBuffer;
  destroyed: number;
  getMappedRange(): ArrayBuffer;
  unmap(): void;
  mapAsync(): Promise<void>;
  destroy(): void;
}

interface MockTexture {
  label?: string;
  width: number;
  height: number;
  destroyed: number;
  createView(): Record<string, unknown>;
  destroy(): void;
}

function createPickHarness(options: { deferScopes?: boolean } = {}) {
  const textures: MockTexture[] = [];
  const buffers: MockBuffer[] = [];
  const scissors: { x: number; y: number; width: number; height: number }[] = [];
  const textureCopies: { originX: number; originY: number; width: number; height: number }[] = [];
  const scopeResolvers: ((err: GPUError | null) => void)[] = [];
  let nextSample = 0;
  let nextDepth = 0.5;

  const gpu = {
    limits: { maxBufferSize: 268435456, maxStorageBufferBindingSize: 134217728 },
    lost: new Promise<GPUDeviceLostInfo>(() => {}),
    queue: { writeBuffer() {}, submit() {} },
    pushErrorScope() {},
    popErrorScope() {
      if (!options.deferScopes) return Promise.resolve(null);
      return new Promise<GPUError | null>((resolve) => { scopeResolvers.push(resolve); });
    },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createBindGroup: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBuffer(desc: GPUBufferDescriptor): MockBuffer {
      const buf: MockBuffer = {
        label: desc.label,
        size: desc.size,
        data: new ArrayBuffer(Math.max(4, desc.size)),
        destroyed: 0,
        getMappedRange() { return this.data; },
        unmap() {},
        mapAsync: () => Promise.resolve(),
        destroy() { this.destroyed++; },
      };
      buffers.push(buf);
      return buf;
    },
    createTexture(desc: GPUTextureDescriptor): MockTexture {
      const size = desc.size as { width: number; height: number };
      const tex: MockTexture = {
        label: desc.label,
        width: size.width,
        height: size.height,
        destroyed: 0,
        createView: () => ({}),
        destroy() { this.destroyed++; },
      };
      textures.push(tex);
      return tex;
    },
    createCommandEncoder() {
      return {
        beginRenderPass() {
          return {
            setPipeline() {},
            setBindGroup() {},
            setVertexBuffer() {},
            setIndexBuffer() {},
            setScissorRect(x: number, y: number, width: number, height: number) {
              scissors.push({ x, y, width, height });
            },
            drawIndexed() {},
            end() {},
          };
        },
        beginComputePass() {
          return { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} };
        },
        copyTextureToBuffer(
          src: { origin?: { x?: number; y?: number } },
          dst: { buffer: MockBuffer },
          size: { width: number; height: number },
        ) {
          textureCopies.push({
            originX: src.origin?.x ?? 0,
            originY: src.origin?.y ?? 0,
            width: size.width,
            height: size.height,
          });
          new Uint32Array(dst.buffer.data, 0, 1)[0] = nextSample;
        },
        copyBufferToBuffer(_src: unknown, _srcOffset: number, dst: MockBuffer, dstOffset: number) {
          if (dstOffset + 4 <= dst.data.byteLength) {
            new Float32Array(dst.data, dstOffset, 1)[0] = nextDepth;
          }
        },
        finish: () => ({}),
      };
    },
  } as unknown as GPUDevice;

  const webgpuDevice = { getDevice: () => gpu } as unknown as WebGPUDevice;
  return {
    webgpuDevice,
    textures,
    buffers,
    scissors,
    textureCopies,
    scopeResolvers,
    setSample(sample: number, depth = 0.5) {
      nextSample = sample;
      nextDepth = depth;
    },
  };
}

function makeMesh(expressId: number, modelIndex?: number): Mesh {
  return {
    expressId,
    modelIndex,
    vertexBuffer: {} as GPUBuffer,
    indexBuffer: {} as GPUBuffer,
    indexCount: 3,
    transform: { m: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) },
    color: [1, 1, 1, 1],
  };
}

describe('Picker lifecycle, targets, slots, and clamping', () => {
  it('lazily allocates targets, reuses matching dimensions, and destroys prior targets on resize', async () => {
    const h = createPickHarness();
    const picker = new Picker(h.webgpuDevice, 64, 64);
    assert.deepStrictEqual(picker.renderTargets(), [null, null]);
    assert.strictEqual(h.textures.length, 0);

    const viewProj = new Float32Array(16);
    await picker.pick(4, 4, 16, 16, [], viewProj);
    const firstTargets = picker.renderTargets();
    assert.strictEqual(h.textures.length, 2);
    assert.strictEqual(h.textures[0]!.destroyed, 0);
    assert.strictEqual(h.textures[1]!.destroyed, 0);

    await picker.pick(8, 8, 16, 16, [], viewProj);
    assert.strictEqual(h.textures.length, 2, 'matching pick size reuses existing textures');
    assert.strictEqual(picker.renderTargets()[0], firstTargets[0]);
    assert.strictEqual(picker.renderTargets()[1], firstTargets[1]);

    await picker.pick(10, 10, 32, 24, [], viewProj);
    assert.strictEqual(h.textures.length, 4);
    assert.strictEqual(h.textures[0]!.destroyed, 1, 'previous pick-id texture must be destroyed on resize');
    assert.strictEqual(h.textures[1]!.destroyed, 1, 'previous pick-depth texture must be destroyed on resize');
    assert.strictEqual(h.textures[2]!.width, 32);
    assert.strictEqual(h.textures[2]!.height, 24);
    assert.notStrictEqual(picker.renderTargets()[0], firstTargets[0]);

    picker.destroy();
    assert.strictEqual(h.textures[2]!.destroyed, 1);
    assert.strictEqual(h.textures[3]!.destroyed, 1);
  });

  it('allocates MIN_PICK_MESH_SLOTS=256 and grows with 50% headroom while freeing old slot buffers', async () => {
    const h = createPickHarness();
    const picker = new Picker(h.webgpuDevice);
    const viewProj = new Float32Array(16);

    picker.updateUniforms(viewProj);
    const uniform256 = h.buffers.find((b) => b.label === 'pick-mesh-uniforms');
    const ids256 = h.buffers.find((b) => b.label === 'pick-mesh-ids');
    assert.ok(uniform256 && ids256);
    assert.strictEqual(uniform256.size, 256 * 256);
    assert.strictEqual(ids256.size, 256 * 4);

    const meshes = Array.from({ length: 300 }, (_, i) => makeMesh(i + 1));
    await picker.pick(1, 1, 8, 8, meshes, viewProj);

    assert.strictEqual(uniform256.destroyed, 1, 'old uniform slot buffer destroyed on growth');
    assert.strictEqual(ids256.destroyed, 1, 'old id slot buffer destroyed on growth');
    const grownUniform = h.buffers.filter((b) => b.label === 'pick-mesh-uniforms').at(-1);
    const grownIds = h.buffers.filter((b) => b.label === 'pick-mesh-ids').at(-1);
    assert.strictEqual(grownUniform?.size, 450 * 256);
    assert.strictEqual(grownIds?.size, 450 * 4);
    picker.destroy();
  });

  it('stays unready if destroyed before validation settles and makes destroy() idempotent', async () => {
    const liveHarness = createPickHarness({ deferScopes: true });
    const livePicker = new Picker(liveHarness.webgpuDevice);
    assert.strictEqual(livePicker['pass'].instancedReady, false);
    for (const resolve of liveHarness.scopeResolvers) resolve(null);
    for (let i = 0; i < 6; i++) await Promise.resolve();
    assert.strictEqual(
      livePicker['pass'].instancedReady,
      true,
      'live PickerPass.instancedReady must become true once validation settles',
    );
    livePicker.destroy();

    const h = createPickHarness({ deferScopes: true });
    const picker = new Picker(h.webgpuDevice);
    const viewProj = new Float32Array(16);

    await picker.pick(0, 0, 8, 8, [], viewProj);
    const ownedTargets = [...h.textures];
    const ownedSlots = h.buffers.filter((b) => b.label?.startsWith('pick-mesh-'));

    picker.destroy();
    for (const resolve of h.scopeResolvers) resolve(null);
    for (let i = 0; i < 6; i++) await Promise.resolve();

    assert.strictEqual(
      picker['pass'].instancedReady,
      false,
      'PickerPass.instancedReady must stay false when validation settles after destroy()',
    );
    assert.strictEqual(picker.canPickLanes(true), false);
    assert.strictEqual(picker.canPickLanes(false), false);
    for (const tex of ownedTargets) assert.strictEqual(tex.destroyed, 1);
    for (const buf of ownedSlots) assert.strictEqual(buf.destroyed, 1);

    picker.destroy();
    for (const tex of ownedTargets) assert.strictEqual(tex.destroyed, 1);
    assert.strictEqual(await picker.pick(0, 0, 8, 8, [], viewProj), null);
    assert.deepStrictEqual(await picker.pickRect(0, 0, 4, 4, 8, 8, [], viewProj), new Set());
  });

  it('throws when non-empty lane draws lack an RTE snapshot and clamps pick coordinates', async () => {
    const h = createPickHarness();
    const picker = new Picker(h.webgpuDevice);
    const viewProj = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const mesh = makeMesh(42, 3);

    const lanes: LanePickInput = {
      draws: [{
        layout: 'flat',
        vertexBuffer: {} as GPUBuffer,
        indexBuffer: {} as GPUBuffer,
        indexCount: 3,
        origin: [0, 0, 0],
        anchor: 0,
      }],
    };
    await assert.rejects(
      () => picker.pick(2, 2, 10, 10, [mesh], viewProj, undefined, undefined, undefined, null, undefined, lanes),
      /Batch pick requested without its pipelines or an RTE snapshot/,
    );

    h.setSample(1, 0.5);
    const hit = await picker.pick(999, -5, 10, 12, [mesh], viewProj);
    assert.deepStrictEqual(h.scissors.at(-1), { x: 9, y: 0, width: 1, height: 1 });
    assert.deepStrictEqual(h.textureCopies.at(-1), { originX: 9, originY: 0, width: 1, height: 1 });
    assert.strictEqual(hit?.expressId, 42);
    assert.strictEqual(hit?.modelIndex, 3);
    picker.destroy();
  });
});
