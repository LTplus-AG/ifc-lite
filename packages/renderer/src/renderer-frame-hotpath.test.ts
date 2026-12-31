/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { WebGPUDevice } from './device.js';
import { preloadGpuCodecRuntime } from './gpu-codec-loader.js';
import { createInstancedRteDeltaStream } from './instanced-rte.js';
import { MathUtils } from './math.js';
import { MESH_FLAGS_BYTE_OFFSET, MESH_UNIFORM_FLOATS } from './mesh-rte-uniforms.js';
import { RenderPipeline } from './pipeline.js';
import { octEncode, quantizeInterleaved } from './quantize.js';
import { sectionExclusions } from './section-exclusions.js';
import { collectShadowOccluders } from './shadow-occluders.js';
import { ShadowPass } from './shadow-pass.js';
import type { ShadowOccluderDraw } from './shadow-types.js';
import { timingDevice } from './test/frame-timing-device.js';
import type { BatchedMesh, Mesh } from './types.js';

Object.assign(globalThis, {
  GPUBufferUsage: { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 },
  GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
  GPUTextureUsage: { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 },
});

function createComputeShadowDevice(failingDstBuffer?: () => GPUBuffer | null, deferScopes = false) {
  const base = timingDevice();
  const baseCreateBuffer = base.device.createBuffer.bind(base.device);
  const writes: Array<{ buffer: GPUBuffer; label: string; offset: number; bytes: Uint8Array }> = [];
  const pendingScopes: Array<() => void> = [];
  let computeEncoders = 0, computeSubmits = 0, computeDispatches = 0, errorScopes = 0;
  let scopeFailed = false;

  const device = Object.assign(base.device, {
    limits: { minUniformBufferOffsetAlignment: 256, maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 27, maxTextureDimension2D: 8192, maxComputeWorkgroupsPerDimension: 65535 },
    createBuffer(desc: GPUBufferDescriptor): GPUBuffer {
      const size = Number(desc.size);
      return Object.assign(baseCreateBuffer({ size: Math.min(size, 4), usage: desc.usage }), { label: desc.label ?? '', size, usage: desc.usage, destroy() {} });
    },
    createTexture: (desc: GPUTextureDescriptor) => ({ label: desc.label ?? '', createView: () => ({ label: `${desc.label ?? ''}-view` }), destroy() {} }),
    createSampler: (desc?: GPUSamplerDescriptor) => ({ label: desc?.label ?? '' }),
    createShaderModule: (desc: GPUShaderModuleDescriptor) => ({ label: desc.label ?? '' }),
    createBindGroupLayout: (desc: GPUBindGroupLayoutDescriptor) => ({ label: desc.label ?? '' }),
    createPipelineLayout: (desc: GPUPipelineLayoutDescriptor) => ({ label: desc.label ?? '' }),
    createBindGroup: (desc: GPUBindGroupDescriptor) => ({ label: desc.label ?? '', entries: [...desc.entries] }),
    createRenderPipeline: (desc: GPURenderPipelineDescriptor) => ({ label: desc.label ?? '', getBindGroupLayout: () => ({}) }),
    createRenderPipelineAsync: (desc: GPURenderPipelineDescriptor) => Promise.resolve({ label: desc.label ?? '', getBindGroupLayout: () => ({}) }),
    createComputePipeline: (desc: GPUComputePipelineDescriptor) => ({ label: desc.label ?? '' }),
    pushErrorScope() { errorScopes++; scopeFailed = false; },
    popErrorScope: () => {
      const result = scopeFailed ? { message: 'isolated-template-validation' } : null;
      scopeFailed = false;
      if (!deferScopes) return Promise.resolve(result);
      return new Promise<{ message: string } | null>((resolve) => { pendingScopes.push(() => resolve(result)); });
    },
    createCommandEncoder(desc?: GPUCommandEncoderDescriptor): GPUCommandEncoder {
      if (desc?.label === 'inst-rte-deltas-compute') computeEncoders++;
      return Object.assign(base.encoder(), {
        beginComputePass: () => ({
          setPipeline() {},
          setBindGroup(_slot: number, bg: { entries?: readonly GPUBindGroupEntry[] }) {
            const bad = failingDstBuffer?.();
            if (bad && bg?.entries?.some((e) => typeof e.resource === 'object' && e.resource !== null && 'buffer' in e.resource && e.resource.buffer === bad)) {
              scopeFailed = true;
            }
          },
          dispatchWorkgroups() { computeDispatches++; },
          end() {},
        }),
        finish: () => ({ label: desc?.label ?? '' }),
      });
    },
    queue: Object.assign(base.device.queue, {
      writeBuffer(buffer: GPUBuffer, offset: number, data: ArrayBuffer | ArrayBufferView, dataOffset = 0, size?: number) {
        const view = ArrayBuffer.isView(data) ? data : new Uint8Array(data);
        const width = 'BYTES_PER_ELEMENT' in view && typeof view.BYTES_PER_ELEMENT === 'number' ? view.BYTES_PER_ELEMENT : 1;
        const start = view.byteOffset + dataOffset * width;
        const length = size === undefined ? view.byteLength - dataOffset * width : size * width;
        writes.push({ buffer, label: buffer.label ?? '', offset, bytes: new Uint8Array(view.buffer.slice(start, start + length)) });
      },
      submit(commands: Iterable<unknown>) {
        for (const cmd of commands) if (cmd && typeof cmd === 'object' && 'label' in cmd && cmd.label === 'inst-rte-deltas-compute') computeSubmits++;
      },
    }),
  });
  return {
    device, writes,
    get computeEncoders() { return computeEncoders; },
    get computeSubmits() { return computeSubmits; },
    get computeDispatches() { return computeDispatches; },
    get errorScopes() { return errorScopes; },
    async flushScopes() { while (pendingScopes.length > 0) pendingScopes.shift()!(); await Promise.resolve(); await Promise.resolve(); },
    resetCompute() { computeEncoders = 0; computeSubmits = 0; computeDispatches = 0; errorScopes = 0; writes.length = 0; },
  };
}

function createPassRecorder(base: ReturnType<typeof timingDevice>) {
  let pipelineChanges = 0;
  const bindGroupCounts = [0, 0, 0, 0];
  const dynamicOffsets: number[] = [];
  const drawPipelines: string[] = [];
  let activePipeline = '';
  const pass = {
    setPipeline(p: { label?: string }) { pipelineChanges++; activePipeline = p.label ?? ''; },
    setBindGroup(group: number, _bg: unknown, offsets?: number[]) {
      if (group >= 0 && group < bindGroupCounts.length) bindGroupCounts[group]!++;
      if (offsets) dynamicOffsets.push(...offsets);
    },
    setVertexBuffer() {}, setIndexBuffer() {},
    drawIndexed() { drawPipelines.push(activePipeline); },
    end() {},
  };
  return {
    encoder: Object.assign(base.encoder(), { beginRenderPass: () => pass }),
    get pipelineChanges() { return pipelineChanges; },
    bindGroupCounts, dynamicOffsets, drawPipelines,
  };
}

describe('ShadowPass batching, pipeline uniform upload, and zero-alloc hot paths', () => {
  it('batches all instanced occluders into one GPU RTE compute dispatch per ShadowPass frame', async () => {
    await preloadGpuCodecRuntime();
    const h = createComputeShadowDevice();
    const shadow = new ShadowPass(h.device, 512);
    const vb = h.device.createBuffer({ label: 'vb', size: 64, usage: GPUBufferUsage.VERTEX });
    const ib = h.device.createBuffer({ label: 'ib', size: 64, usage: GPUBufferUsage.INDEX });
    const draws: ShadowOccluderDraw[] = Array.from({ length: 6 }, (_, i) => ({
      kind: 'instanced', vertexBuffer: vb, indexBuffer: ib, indexCount: 24,
      instanceBuffer: h.device.createBuffer({ label: `inst-${i}`, size: 88 * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.STORAGE }),
      instanceCount: 4, canonicalAnchors: new Float64Array([i, 0, 0, i + 1, 0, 0, i + 2, 0, 0, i + 3, 0, 0]),
      rteDeltas: createInstancedRteDeltaStream(h.device, 4),
    }));

    const rec = createPassRecorder(timingDevice());
    shadow.render(rec.encoder, MathUtils.identity(), draws, null, { cameraWorld: [10, 20, 30] });

    assert.equal(rec.drawPipelines.length, 6);
    assert.equal(h.computeSubmits, 1);
    assert.equal(h.computeEncoders, 1);
    assert.equal(h.errorScopes, 1);
    assert.equal(h.computeDispatches, 6);
    assert.equal(h.writes.filter((w) => w.label === 'inst-rte-camera-uniform').length, 1);
    shadow.destroy();
  });

  it('isolates a single bad instanced template until solo scopes confirm without demoting healthy siblings', async () => {
    await preloadGpuCodecRuntime();
    let badBuffer: GPUBuffer | null = null;
    const h = createComputeShadowDevice(() => badBuffer, true);
    const shadow = new ShadowPass(h.device, 512);
    const vb = h.device.createBuffer({ label: 'vb', size: 64, usage: GPUBufferUsage.VERTEX });
    const ib = h.device.createBuffer({ label: 'ib', size: 64, usage: GPUBufferUsage.INDEX });
    const streams = [0, 1, 2].map(() => createInstancedRteDeltaStream(h.device, 2));
    badBuffer = streams[1]!.buffer;
    const draws: ShadowOccluderDraw[] = streams.map((rteDeltas, i) => ({
      kind: 'instanced', vertexBuffer: vb, indexBuffer: ib, indexCount: 12,
      instanceBuffer: h.device.createBuffer({ label: `inst-${i}`, size: 88 * 2, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.STORAGE }),
      instanceCount: 2, canonicalAnchors: new Float64Array([i, 0, 0, i + 1, 0, 0]), rteDeltas,
    }));

    // Frame 1: batched submit fails validation -> quarantines all 3 for solo probing.
    shadow.render(createPassRecorder(timingDevice()).encoder, MathUtils.identity(), draws, null, { cameraWorld: [1, 0, 0] });
    assert.equal(h.computeSubmits, 1);
    await h.flushScopes();

    // Frame 2 + Frame 2b (before solo popErrorScope settles): streams MUST stay isolated across overlapping frames.
    h.resetCompute();
    shadow.render(createPassRecorder(timingDevice()).encoder, MathUtils.identity(), draws, null, { cameraWorld: [2, 0, 0] });
    assert.equal(h.computeSubmits, 3);
    h.resetCompute();
    shadow.render(createPassRecorder(timingDevice()).encoder, MathUtils.identity(), draws, null, { cameraWorld: [2.5, 0, 0] });
    assert.equal(h.computeSubmits, 3, 'unconfirmed streams must stay isolated until popErrorScope settles clean');
    assert.equal(h.computeDispatches, 3);
    await h.flushScopes();

    // Frame 3: confirmed healthy streams #0 and #2 resume one batched GPU submit; only stream #1 uses CPU writeBuffer.
    h.resetCompute();
    shadow.render(createPassRecorder(timingDevice()).encoder, MathUtils.identity(), draws, null, { cameraWorld: [3, 0, 0] });
    await h.flushScopes();
    assert.equal(h.computeSubmits, 1, 'healthy siblings must resume single batched compute submit');
    assert.equal(h.computeDispatches, 2, 'only healthy streams #0 and #2 dispatch on GPU');
    const cpuDeltaTargets = h.writes.filter((w) => w.label === 'instanced-rte-deltas').map((w) => w.buffer);
    assert.deepEqual(cpuDeltaTargets, [streams[1]!.buffer], 'only the offending stream demotes to CPU fallback');
    shadow.destroy();
  });

  it('hoists groups 1-3 once per shadow pass and deduplicates consecutive setPipeline calls', () => {
    const h = createComputeShadowDevice();
    const shadow = new ShadowPass(h.device, 512);
    const vb = h.device.createBuffer({ label: 'vb', size: 64, usage: GPUBufferUsage.VERTEX });
    const ib = h.device.createBuffer({ label: 'ib', size: 64, usage: GPUBufferUsage.INDEX });
    const draws: ShadowOccluderDraw[] = [
      ...Array.from({ length: 10 }, () => ({ kind: 'flat' as const, vertexBuffer: vb, indexBuffer: ib, indexCount: 12, origin: [1, 2, 3] as [number, number, number] })),
      ...Array.from({ length: 5 }, () => ({ kind: 'quantized' as const, vertexBuffer: vb, indexBuffer: ib, indexCount: 12, origin: [4, 5, 6] as [number, number, number], quantParams: [0, 0, 0, 1 / 1024] as [number, number, number, number] })),
      ...Array.from({ length: 3 }, () => ({ kind: 'textured' as const, vertexBuffer: vb, indexBuffer: ib, indexCount: 12, origin: [7, 8, 9] as [number, number, number] })),
    ];
    const rec = createPassRecorder(timingDevice());
    shadow.render(rec.encoder, MathUtils.identity(), draws);

    assert.equal(rec.drawPipelines.length, 18);
    assert.equal(rec.pipelineChanges, 3);
    assert.deepEqual(rec.bindGroupCounts, [18, 1, 1, 1]);
    assert.deepEqual(rec.dynamicOffsets, Array.from({ length: 18 }, (_, i) => i * 256));
    shadow.destroy();
  });

  it('shares one identity model matrix across batch and textured shadow occluders while preserving RTE origins', () => {
    const h = createComputeShadowDevice();
    const vb = h.device.createBuffer({ label: 'vb', size: 64, usage: GPUBufferUsage.VERTEX });
    const ib = h.device.createBuffer({ label: 'ib', size: 64, usage: GPUBufferUsage.INDEX });
    const batches: BatchedMesh[] = Array.from({ length: 4 }, (_, i) => ({
      id: i + 1, colorKey: `c${i}`, vertexBuffer: vb, indexBuffer: ib, indexCount: 12,
      color: [1, 1, 1, 1], expressIds: [i + 1], origin: [100 + i * 0.25, 0, 0],
    }));
    const customModel = new Float32Array([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 9, 8, 7, 1]);
    const mesh: Mesh = { expressId: 50, vertexBuffer: vb, indexBuffer: ib, indexCount: 6, color: [1, 1, 1, 1], transform: { m: customModel } };
    const draws = collectShadowOccluders({ batches, instanced: [], textured: [], meshes: [mesh] });

    assert.equal(draws.length, 5);
    assert.strictEqual(draws[0]!.model, draws[1]!.model);
    assert.strictEqual(draws[1]!.model, draws[3]!.model);
    assert.strictEqual(draws[4]!.model, customModel);

    const shadow = new ShadowPass(h.device, 512);
    shadow.render(createPassRecorder(timingDevice()).encoder, MathUtils.identity(), draws, null, { cameraWorld: [100, 0, 0] });
    const floats = new Float32Array(h.writes.find((w) => w.label === 'shadow-per-draw-uniform')!.bytes.buffer);
    for (let i = 0; i < 4; i++) assert.equal(floats[i * 64 + 20] + floats[i * 64 + 24], i * 0.25);
    shadow.destroy();
  });

  it('uploads RenderPipeline.writeRawUniforms in one writeBuffer and restores caller flags', () => {
    const h = createComputeShadowDevice();
    const webgpu = Object.assign(new WebGPUDevice(), { getDevice: () => h.device, getFormat: (): GPUTextureFormat => 'bgra8unorm' });
    const pipeline = new RenderPipeline(webgpu, 32, 32);
    const tpl = new Float32Array(MESH_UNIFORM_FLOATS);
    tpl[0] = 3.5;
    const tplWords = new Uint32Array(tpl.buffer);
    tplWords[MESH_FLAGS_BYTE_OFFSET / 4] = 0x20;
    h.writes.length = 0;
    pipeline.writeRawUniforms(tpl, 0x4 | 0x8);

    assert.equal(h.writes.length, 1);
    assert.equal(h.writes[0]!.offset, 0);
    assert.equal(new Float32Array(h.writes[0]!.bytes.buffer)[0], 3.5);
    assert.equal(new Uint32Array(h.writes[0]!.bytes.buffer)[MESH_FLAGS_BYTE_OFFSET / 4], 0x20 | 0x4 | 0x8);
    assert.equal(tplWords[MESH_FLAGS_BYTE_OFFSET / 4], 0x20);

    const origWrite = h.device.queue.writeBuffer;
    h.device.queue.writeBuffer = () => { throw new Error('queue error'); };
    assert.throws(() => pipeline.writeRawUniforms(tpl, 0x4), /queue error/);
    assert.equal(tplWords[MESH_FLAGS_BYTE_OFFSET / 4], 0x20);
    h.device.queue.writeBuffer = origWrite;
    pipeline.destroy();
  });

  it('does not poison RenderPipeline.writeRawUniforms cache when flags view construction throws', () => {
    const h = createComputeShadowDevice();
    const webgpu = Object.assign(new WebGPUDevice(), { getDevice: () => h.device, getFormat: (): GPUTextureFormat => 'bgra8unorm' });
    const pipeline = new RenderPipeline(webgpu, 32, 32);
    const shortData = new Float32Array(4);
    const tpl = new Float32Array(MESH_UNIFORM_FLOATS);
    const tplWords = new Uint32Array(tpl.buffer);
    tplWords[MESH_FLAGS_BYTE_OFFSET / 4] = 0x20;
    h.writes.length = 0;

    // Fresh pipeline: repeated invalid calls must keep throwing RangeError (not TypeError on null view).
    assert.throws(() => pipeline.writeRawUniforms(shortData, 0x4), RangeError);
    assert.throws(() => pipeline.writeRawUniforms(shortData, 0x4), RangeError);
    assert.equal(h.writes.length, 0);

    // Primed cache: invalid buffer must not overwrite lastRawData or reuse the prior template's flags view.
    pipeline.writeRawUniforms(tpl, 0x4);
    h.writes.length = 0;
    assert.throws(() => pipeline.writeRawUniforms(shortData, 0x8), RangeError);
    assert.throws(() => pipeline.writeRawUniforms(shortData, 0x8), RangeError);
    assert.equal(h.writes.length, 0);
    assert.equal(tplWords[MESH_FLAGS_BYTE_OFFSET / 4], 0x20);

    // Valid template still uploads cleanly after rejected calls.
    pipeline.writeRawUniforms(tpl, 0x8);
    assert.equal(h.writes.length, 1);
    assert.equal(new Uint32Array(h.writes[0]!.bytes.buffer)[MESH_FLAGS_BYTE_OFFSET / 4], 0x20 | 0x8);
    assert.equal(tplWords[MESH_FLAGS_BYTE_OFFSET / 4], 0x20);
    pipeline.destroy();
  });

  it('preserves SectionExclusions in-place mutation tracking and bit-identical quantizeInterleaved normals', () => {
    const h = createComputeShadowDevice();
    const exclusions = sectionExclusions(h.device);
    exclusions.retain();
    const ids = new Set([10, 20, 30]);
    h.writes.length = 0;
    exclusions.update(ids);
    exclusions.update(new Set([30, 10, 20]));
    assert.equal(h.writes.filter((w) => w.label === 'section-excluded-ids').length, 1);
    ids.add(40);
    exclusions.update(ids);
    assert.equal(h.writes.filter((w) => w.label === 'section-excluded-ids').length, 2);
    exclusions.release();

    const normals: ReadonlyArray<[number, number, number]> = [
      [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [0.57735027, -0.57735027, -0.57735027], [0, 0, 0],
    ];
    const interleaved = new Float32Array(normals.length * 7);
    for (let i = 0; i < normals.length; i++) {
      interleaved[i * 7] = i * 0.25;
      interleaved[i * 7 + 3] = normals[i]![0]; interleaved[i * 7 + 4] = normals[i]![1]; interleaved[i * 7 + 5] = normals[i]![2];
    }
    const q = quantizeInterleaved(interleaved, 7);
    assert.ok(q);
    const u16 = new Uint16Array(q.vertexData);
    for (let i = 0; i < normals.length; i++) {
      const [ox, oy] = octEncode(interleaved[i * 7 + 3]!, interleaved[i * 7 + 4]!, interleaved[i * 7 + 5]!);
      assert.equal(u16[i * 6 + 3], (ox << 8) | oy);
    }
  });
});
