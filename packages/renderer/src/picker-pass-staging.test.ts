/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { WebGPUDevice } from './device.js';
import { MathUtils } from './math.js';
import { packPickClip } from './pick-uniforms.js';
import { PickerPass } from './picker-pass.js';
import { MAX_RTE_EYE_RELATIVE_METRES, RelativeToEyeSnapshot, splitFloat64ForRte } from './relative-to-eye.js';
import { packRteClipBox, rtePlaneDistance } from './rte-clip-space.js';
import type { Mesh, PickClipState } from './types.js';

(globalThis as Record<string, unknown>).GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2 };
(globalThis as Record<string, unknown>).GPUBufferUsage ??= { COPY_DST: 8, UNIFORM: 64, STORAGE: 128 };
(globalThis as Record<string, unknown>).GPUTextureUsage ??= { COPY_SRC: 1, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 };

function makeMesh(expressId: number, tx: number, ty: number, tz: number, rteOrigin?: [number, number, number]): Mesh {
  const m = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, tx, ty, tz, 1]);
  return {
    expressId,
    vertexBuffer: {} as GPUBuffer,
    indexBuffer: {} as GPUBuffer,
    indexCount: 3,
    transform: { m },
    rteOrigin,
    color: [1, 1, 1, 1],
  };
}

function referenceRteSlot(mesh: Mesh, snapshot: RelativeToEyeSnapshot, clip: PickClipState | null): Uint8Array {
  const scratch = new Float32Array(64);
  const flags = new Uint32Array(scratch.buffer, 44 * 4, 4);
  const camera = snapshot.getCameraWorld();
  const origin = mesh.rteOrigin ?? [mesh.transform.m[12]!, mesh.transform.m[13]!, mesh.transform.m[14]!];
  for (let axis = 0; axis < 3; axis++) {
    const [hi, lo] = splitFloat64ForRte(origin[axis]! - camera[axis]!);
    scratch[48 + axis] = hi;
    scratch[52 + axis] = lo;
  }
  scratch.set(snapshot.getViewProjection().m, 0);
  scratch.set(mesh.transform.m, 16);
  packPickClip(clip, scratch, flags, 32);
  packRteClipBox(clip?.clipBox, camera, scratch, 32);
  if (clip?.sectionPlane) scratch[43] = rtePlaneDistance(clip.sectionPlane.distance, clip.sectionPlane.normal, camera);
  flags[1] = mesh.expressId;
  return new Uint8Array(scratch.buffer);
}

function referenceLegacySlot(mesh: Mesh, viewProj: Float32Array, clip: PickClipState | null): Uint8Array {
  const scratch = new Float32Array(64);
  const flags = new Uint32Array(scratch.buffer, 44 * 4, 4);
  scratch.set(viewProj, 0);
  scratch[16] = 1; scratch[21] = 1; scratch[26] = 1; scratch[31] = 1;
  packPickClip(clip, scratch, flags, 32);
  flags[1] = mesh.expressId;
  return new Uint8Array(scratch.buffer);
}

interface RecordedWrite {
  label: string | undefined;
  buffer: GPUBuffer;
  offset: number;
  bytes: Uint8Array;
  source: ArrayBufferLike;
}

function createHarness() {
  const labels = new Map<GPUBuffer, string | undefined>();
  const writes: RecordedWrite[] = [];
  const bindings: { offset: number; rawOffsets: unknown; start: number | undefined; length: number | undefined }[] = [];
  const drawnInstances: number[] = [];
  const pipelinesSet: unknown[] = [];
  const createdBuffers: { label?: string; size: number }[] = [];

  const queue: Partial<GPUQueue> = {
    writeBuffer(buffer, offset, data, start = 0, size) {
      const source = ArrayBuffer.isView(data) ? data.buffer : data;
      const unit = data instanceof Float32Array || data instanceof Uint32Array ? 4 : 1;
      const byteStart = (ArrayBuffer.isView(data) ? data.byteOffset : 0) + start * unit;
      const length = size === undefined ? data.byteLength - start * unit : size * unit;
      writes.push({
        label: labels.get(buffer),
        buffer,
        offset,
        bytes: new Uint8Array(source, byteStart, length).slice(),
        source,
      });
    },
  };

  const device = {
    queue: queue as GPUQueue,
    pushErrorScope() {},
    popErrorScope: async () => null,
    createShaderModule: () => ({} as GPUShaderModule),
    createBindGroupLayout: () => ({} as GPUBindGroupLayout),
    createPipelineLayout: () => ({} as GPUPipelineLayout),
    createBindGroup: () => ({} as GPUBindGroup),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({} as GPUBindGroupLayout) } as unknown as GPURenderPipeline),
    createBuffer(desc: GPUBufferDescriptor) {
      const buf = { size: desc.size, destroy() {} } as unknown as GPUBuffer;
      labels.set(buf, desc.label);
      createdBuffers.push({ label: desc.label, size: desc.size });
      return buf;
    },
    createTexture(desc: GPUTextureDescriptor) {
      const size = desc.size as { width: number; height: number };
      return { width: size.width, height: size.height, createView: () => ({}), destroy() {} } as unknown as GPUTexture;
    },
    createCommandEncoder() {
      return {
        beginRenderPass() {
          return {
            setPipeline(p: unknown) { pipelinesSet.push(p); },
            setBindGroup(index: number, _group: unknown, offsets?: Iterable<number>, start?: number, length?: number) {
              if (index !== 0) return;
              const offset = offsets instanceof Uint32Array
                ? offsets[start ?? 0]!
                : Array.isArray(offsets) ? offsets[0]! : -1;
              bindings.push({ offset, rawOffsets: offsets, start, length });
            },
            setVertexBuffer() {},
            setIndexBuffer() {},
            setScissorRect() {},
            drawIndexed(_count: number, _inst?: number, _firstIdx?: number, _baseVert?: number, firstInstance = 0) {
              drawnInstances.push(firstInstance);
            },
            end() {},
          };
        },
        finish: () => ({}),
      };
    },
  } as unknown as GPUDevice;

  const webgpuDevice = { getDevice: () => device } as unknown as WebGPUDevice;
  return {
    webgpuDevice,
    writes,
    bindings,
    drawnInstances,
    pipelinesSet,
    createdBuffers,
    clear() {
      writes.length = 0;
      bindings.length = 0;
      drawnInstances.length = 0;
      pipelinesSet.length = 0;
    },
  };
}

describe('PickerPass flat-mesh consolidated staging', () => {
  it('uploads all RTE flat-mesh uniforms in one writeBuffer with bit-exact slots and reused buffers', () => {
    const h = createHarness();
    const pass = new PickerPass(h.webgpuDevice);
    const snapshot = new RelativeToEyeSnapshot(
      1,
      [500000.25, 12.5, 4200000.75],
      MathUtils.perspective(Math.PI / 4, 1.5, 0.1, 1000),
    );
    const clip: PickClipState = {
      sectionPlane: { normal: [0, 1, 0], distance: 15, flipped: true },
      clipBox: { min: [499990, 0, 4199990], max: [500010, 30, 4200010], enabled: true },
    };
    const far = 500000.25 + MAX_RTE_EYE_RELATIVE_METRES + 1000;
    const meshes: Mesh[] = [
      makeMesh(0x7fc00001, 500001, 10, 4200001),
      makeMesh(42, far, 10, 4200001), // outside RTE envelope -> skipped
      makeMesh(105, 1, 2, 3, [500003.5, 14.25, 4200002.125]),
    ];

    pass.encode({
      width: 16, height: 16, meshes, viewProj: snapshot.getViewProjection().m,
      clip, pointRteSnapshot: snapshot, lanePass: null, instancePoolProvider: null,
    });

    const uniformWrites = h.writes.filter((w) => w.label === 'pick-mesh-uniforms');
    const idWrites = h.writes.filter((w) => w.label === 'pick-mesh-ids');
    assert.equal(uniformWrites.length, 1, 'flat RTE pick must consolidate uniform uploads into one writeBuffer');
    assert.equal(idWrites.length, 1);
    assert.equal(uniformWrites[0]!.offset, 0);
    assert.equal(uniformWrites[0]!.bytes.byteLength, 3 * 256);
    assert.deepEqual(
      Array.from(uniformWrites[0]!.bytes.subarray(0, 256)),
      Array.from(referenceRteSlot(meshes[0]!, snapshot, clip)),
    );
    assert.deepEqual(
      Array.from(uniformWrites[0]!.bytes.subarray(2 * 256, 3 * 256)),
      Array.from(referenceRteSlot(meshes[2]!, snapshot, clip)),
    );
    assert.deepEqual(Array.from(new Uint32Array(idWrites[0]!.bytes.buffer)), [1, 2, 3]);
    assert.deepEqual(h.drawnInstances, [0, 2]);
    assert.equal(h.bindings.length, 2);
    assert.equal(h.bindings[0]!.offset, 0);
    assert.equal(h.bindings[1]!.offset, 2 * 256);
    assert.ok(h.bindings[0]!.rawOffsets instanceof Uint32Array, 'dynamic offsets must reuse a Uint32Array');
    assert.equal(h.bindings[0]!.rawOffsets, h.bindings[1]!.rawOffsets);

    // Second pass reuses the same staging ArrayBuffers and zeroes origin words on legacy non-RTE fallback.
    const firstUniformSource = uniformWrites[0]!.source;
    const firstIdSource = idWrites[0]!.source;
    h.clear();
    const legacyViewProj = MathUtils.perspective(Math.PI / 3, 1, 0.5, 500).m;
    pass.encode({
      width: 16, height: 16, meshes: [meshes[0]!, meshes[2]!], viewProj: legacyViewProj,
      clip: null, lanePass: null, instancePoolProvider: null,
    });

    const legacyWrites = h.writes.filter((w) => w.label === 'pick-mesh-uniforms');
    const legacyIdWrites = h.writes.filter((w) => w.label === 'pick-mesh-ids');
    assert.equal(legacyWrites.length, 1);
    assert.equal(legacyWrites[0]!.source, firstUniformSource);
    assert.equal(legacyIdWrites[0]!.source, firstIdSource);
    assert.deepEqual(
      Array.from(legacyWrites[0]!.bytes.subarray(0, 256)),
      Array.from(referenceLegacySlot(meshes[0]!, legacyViewProj, null)),
    );
    assert.deepEqual(
      Array.from(legacyWrites[0]!.bytes.subarray(256, 512)),
      Array.from(referenceLegacySlot(meshes[2]!, legacyViewProj, null)),
    );
    pass.destroy();
  });

  it('skips flat slot allocation and flat pipeline binding when meshes is empty', () => {
    const h = createHarness();
    const pass = new PickerPass(h.webgpuDevice);
    pass.encode({
      width: 8, height: 8, meshes: [], viewProj: new Float32Array(16),
      lanePass: null, instancePoolProvider: null,
    });
    assert.equal(h.createdBuffers.some((b) => b.label === 'pick-mesh-uniforms'), false);
    assert.equal(h.createdBuffers.some((b) => b.label === 'pick-mesh-ids'), false);
    assert.equal(h.pipelinesSet.length, 0);
    pass.destroy();
  });
});

describe('flat pick uniforms and the RTE eye envelope (#6128)', () => {
  it('writes a mesh at the exact camera-relative envelope boundary through PickerPass.encode', () => {
    const h = createHarness();
    const pass = new PickerPass(h.webgpuDevice);
    const snapshot = new RelativeToEyeSnapshot(1, [0, 0, 0], MathUtils.identity());
    const meshes: Mesh[] = [];
    meshes[3] = makeMesh(7, 0, 0, 0, [MAX_RTE_EYE_RELATIVE_METRES, 0, 0]);

    pass.encode({
      width: 8, height: 8, meshes, viewProj: snapshot.getViewProjection().m,
      clip: null, pointRteSnapshot: snapshot, lanePass: null, instancePoolProvider: null,
    });

    const uniformWrites = h.writes.filter((w) => w.label === 'pick-mesh-uniforms');
    assert.deepEqual(uniformWrites.map((w) => w.offset), [3 * 256]);
    assert.equal(uniformWrites[0]!.bytes.byteLength, 256);
    assert.deepEqual(
      Array.from(uniformWrites[0]!.bytes),
      Array.from(referenceRteSlot(meshes[3]!, snapshot, null)),
    );
    assert.deepEqual(h.drawnInstances, [3]);
    assert.deepEqual(h.bindings.map((b) => b.offset), [3 * 256]);
    pass.destroy();
  });

  it('skips, rather than throws on, a mesh just beyond the envelope through PickerPass.encode', () => {
    const h = createHarness();
    const pass = new PickerPass(h.webgpuDevice);
    const snapshot = new RelativeToEyeSnapshot(1, [0, 0, 0], MathUtils.identity());
    const meshes: Mesh[] = [];
    meshes[3] = makeMesh(7, 0, 0, 0, [MAX_RTE_EYE_RELATIVE_METRES + 1, 0, 0]);

    pass.encode({
      width: 8, height: 8, meshes, viewProj: snapshot.getViewProjection().m,
      clip: null, pointRteSnapshot: snapshot, lanePass: null, instancePoolProvider: null,
    });

    const uniformWrites = h.writes.filter((w) => w.label === 'pick-mesh-uniforms');
    assert.deepEqual(uniformWrites, []);
    assert.deepEqual(h.drawnInstances, []);
    assert.deepEqual(h.bindings, []);
    pass.destroy();
  });
});
