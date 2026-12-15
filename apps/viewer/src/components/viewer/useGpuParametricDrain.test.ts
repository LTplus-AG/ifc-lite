/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { IfcParser } from '@ifc-lite/parser';
import { Renderer } from '@ifc-lite/renderer';
import { GpuTessellator, IDENTITY_3X4 } from '@ifc-lite/renderer/gpu-tessellation';
import { setRemeshClientFactory } from '@/lib/remesh/remesh-service';
import { useViewerStore } from '@/store';
import {
  discardGpuParametricBlobs, enqueueGpuParametricBlobs, getGpuParametricCpuReplacedEntityIds, getGpuParametricFailedEntityIds,
  getGpuParametricEntityIds, gpuParametricGeneration, hasPendingGpuParametricBlobs,
  replayRetainedGpuParametricBlobs,
} from '@/store/gpuParametricQueue';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { deferred, type Deferred } from '@/test/race';
import { subscribeGpuParametricDrain, type GpuParametricDrainParams } from './useGpuParametricDrain.js';

const MODEL = 'joined';
const BIAS = 1_000_000;
const BOX = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
const coordinateInfo: CoordinateInfo = {
  originShift: BOX.min, originalBounds: BOX, shiftedBounds: BOX, hasLargeCoordinates: false,
  wasmRtcFrame: { ...BOX.min, needsShift: false },
};

function ifgp(records: readonly { id: number; red: number }[], finish?: { metallic: number; roughness: number }): ArrayBuffer {
  const finishBytes = finish ? 8 : 0;
  const stride = 164 + finishBytes;
  const view = new DataView(new ArrayBuffer(12 + records.length * stride));
  view.setUint32(0, 0x50474649, true);
  view.setUint32(4, 1, true);
  view.setUint32(8, records.length, true);
  records.forEach(({ id, red }, i) => {
    const off = 12 + stride * i;
    if (finish) view.setUint32(off, 0x8000_0000, true);
    view.setUint32(off + 4, id, true);
    view.setFloat32(off + 8, red, true);
    view.setFloat32(off + 20, 1, true);
    IDENTITY_3X4.forEach((value, j) => view.setFloat64(off + 24 + j * 8, j === 3 ? id * 10 : value, true));
    view.setUint32(off + 120, 40 + finishBytes, true);
    if (finish) {
      view.setFloat32(off + 124, finish.metallic, true);
      view.setFloat32(off + 128, finish.roughness, true);
    }
    const payload = off + 124 + finishBytes;
    view.setFloat32(payload + 4, 2, true);
    view.setFloat32(payload + 8, 1, true);
    view.setFloat32(payload + 12, 1, true);
  });
  return view.buffer as ArrayBuffer;
}

function triangle(expressId: number): MeshData {
  return {
    expressId, color: [1, 1, 1, 1],
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]),
  };
}

async function testDrain(t: TestContext, { cpuProducesMeshes = true } = {}) {
  const initialState = useViewerStore.getState();
  const globals = {
    navigator: { gpu: {} }, __IFC_LITE_GPU_TESSELLATION: 1,
    GPUBufferUsage: { COPY_SRC: 4, COPY_DST: 8, INDEX: 16, UNIFORM: 64 },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  t.after(() => { setRemeshClientFactory(null); discardGpuParametricBlobs(); useViewerStore.setState(initialState); });

  const step = new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#11=IFCWALL('0YvctVUKr0kugbFTf53O9L',$,'First',$,$,$,$,$,.NOTDEFINED.);
#12=IFCWALL('2hQBAVPOr5VxhS3Jl0O47h',$,'Second',$,$,$,$,$,.NOTDEFINED.);
#13=IFCWALL('0kTvXnbbzCWw8lcMd1dR4o',$,'Third',$,$,$,$,$,.NOTDEFINED.);
ENDSEC;
END-ISO-10303-21;`);
  const ifcDataStore = await new IfcParser().parseColumnar(step.buffer, { disableWorkerScan: true });
  const model = {
    ...fixtureModel(MODEL, { idOffset: BIAS }), ifcDataStore,
    geometryResult: { meshes: [], totalTriangles: 0, totalVertices: 0, coordinateInfo },
  };
  useViewerStore.setState(fixtureModels(fixtureModel('anchor'), model));

  const cpuRequests: number[][] = [];
  setRemeshClientFactory(async () => ({
    alive: true,
    remesh: async ({ targets }) => {
      cpuRequests.push([...targets]);
      return { meshes: cpuProducesMeshes ? Array.from(targets, triangle) : [], csgFailures: 0, ms: { prepass: 0, produce: 0 } };
    },
    styleWire: async () => ({
      styleIds: new Uint32Array(), styleColors: new Uint8Array(),
      materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Uint8Array(),
    }),
    dispose() {}, setConfig() {},
  }));

  const destroyed: GPUBuffer[] = [];
  const copies: number[][] = [];
  const buffer = (size: number, usage: number) => {
    const value = { size, usage, destroy: () => { destroyed.push(value); } } as GPUBuffer;
    return value;
  };
  const makeDevice = () => ({
    createBuffer: ({ size, usage }: GPUBufferDescriptor) => buffer(size, usage),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({
      copyBufferToBuffer: (_src: GPUBuffer, src: number, _dst: GPUBuffer, dst: number, size: number) => copies.push([src, dst, size]),
      finish: () => ({}),
    }),
    queue: { submit() {}, writeBuffer() {} },
  }) as unknown as GPUDevice;
  let device = makeDevice();
  const renderer = new Renderer({ width: 10, height: 10 } as HTMLCanvasElement, { gpuTessellation: true });
  const pipeline = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) };
  t.mock.method(renderer, 'getGPUDevice', () => device);
  t.mock.method(renderer, 'getPipeline', () => pipeline);
  t.mock.method(renderer, 'requestRender', () => {});
  const refs: GpuParametricDrainParams = {
    rendererRef: { current: renderer }, isInitialized: true, gpuRecoveryEpoch: 0,
    modelIdToIndex: new Map([[MODEL, 1]]), modelIdToOffset: new Map([[MODEL, BIAS]]),
    cameraFittedRef: { current: true }, cameraSnapshotRef: { current: null },
    geometryBoundsRef: { current: BOX }, lastFitPolicyKindRef: { current: null },
  };
  const inputs: { device: GPUDevice; flags: Deferred<Uint32Array>; vertices: GPUBuffer }[] = [];
  const makeTessellator = (owner: GPUDevice) => {
    const tess = new GpuTessellator(owner);
    t.mock.method(tess, 'dispatchParametricExtrusions', (...[packed, options]: Parameters<typeof tess.dispatchParametricExtrusions>) => {
      assert.equal(options?.readFallbackFlags, true);
      const vertices = buffer(packed.totalVertices * 28, 36);
      const indices = buffer(packed.totalIndices * 4, 28);
      const flags = deferred<Uint32Array>();
      inputs.push({ device: owner, flags, vertices });
      return {
        result: {
          vertexBuffer: vertices, indexBuffer: indices, vertexCount: packed.totalVertices, indexCount: packed.totalIndices,
          spans: packed.spans, fallbackIndices: packed.fallbackIndices, gpuTimeMs: null,
          destroy() { vertices.destroy(); indices.destroy(); },
        },
        fallbackBuffer: buffer(packed.count * 4, 4), fallbackFlags: flags.promise,
        gpuTimePromise: Promise.resolve(null), ready: Promise.resolve(null),
      };
    });
    return tess;
  };
  let tess = makeTessellator(device);
  t.mock.method(renderer, 'getGpuTessellator', () => tess);
  t.after(subscribeGpuParametricDrain({ current: refs }, { current: null }));
  const replaceDevice = () => {
    device = makeDevice();
    tess = makeTessellator(device);
    return device;
  };
  return { inputs, destroyed, copies, cpuRequests, tess, replaceDevice, scene: renderer.getScene() };
}

const local = (id: number) => BIAS + id;
const enqueue = (...args: Parameters<typeof ifgp>) => enqueueGpuParametricBlobs(MODEL, [ifgp(...args)], gpuParametricGeneration());

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail('GPU parametric drain did not reach the expected state');
}

test('IFGP fallback keeps good neighbours and remeshes a multi-colour federated entity once (#13182)', async (t) => {
  const { inputs, copies, cpuRequests, scene } = await testDrain(t);
  // #13658: the surviving batch must retain the authored finish after compaction.
  const finish = { metallic: 0.5, roughness: 0.25 };
  enqueue([{ id: 11, red: 0 }, { id: 12, red: 0 }, { id: 13, red: 0 }, { id: 12, red: 1 }], finish);
  await waitFor(() => inputs.length === 2);
  inputs[0]!.flags.resolve(new Uint32Array(3));
  assert.deepEqual(scene.getGpuTessellatedBatches?.(), []);
  inputs[1]!.flags.resolve(Uint32Array.of(1));
  await waitFor(() => !hasPendingGpuParametricBlobs(MODEL));

  assert.deepEqual(cpuRequests, [[12]]);
  assert.deepEqual([...getGpuParametricCpuReplacedEntityIds(MODEL) ?? []], [local(12)]);
  assert.deepEqual([...getGpuParametricEntityIds(MODEL) ?? []], [local(11), local(13)]);
  assert.deepEqual(scene.getGpuTessellatedBatches?.().map((batch) => ({ ids: batch.expressIds, models: batch.modelIndices })), [
    { ids: [local(11), local(13)], models: [1, 1] },
  ]);
  assert.deepEqual(scene.getGpuTessellatedBatches?.()[0]?.finish, finish);
  assert.deepEqual(copies, [[0, 0, 144], [288, 144, 144]]);
  for (const id of [11, 13]) {
    assert.ok(scene.getGpuTessellatedEntityBounds?.(local(id), 1));
    assert.equal(scene.getGpuTessellatedEntityBounds?.(local(id), 0), null);
  }
  assert.equal(scene.getGpuTessellatedEntityBounds?.(local(12), 1), null);
  assert.equal(useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes[0]?.expressId, local(12));
});

test('a device-lost flag readback routes every affected entity to CPU (#13182)', async (t) => {
  const { inputs, destroyed, cpuRequests, scene } = await testDrain(t);
  enqueue([{ id: 11, red: 0 }, { id: 12, red: 0 }]);
  await waitFor(() => inputs.length === 1);
  inputs[0]!.flags.reject(new Error('device lost while mapping flags'));
  await waitFor(() => !hasPendingGpuParametricBlobs(MODEL));
  assert.deepEqual(cpuRequests, [[11, 12]]);
  assert.deepEqual(scene.getGpuTessellatedBatches?.(), []);
  assert.ok(destroyed.includes(inputs[0]!.vertices));
});

test('a failed index copy preserves independent GPU entities in another bucket (#13182)', async (t) => {
  const { inputs, cpuRequests, scene, tess } = await testDrain(t);
  const retain = tess.retainSpans.bind(tess);
  t.mock.method(tess, 'retainSpans', async (...args: Parameters<typeof retain>) => {
    if (args[0].spans.some((span) => span.entityId === local(12))) throw new Error('injected index allocation failure');
    return retain(...args);
  });
  enqueue([{ id: 11, red: 0 }, { id: 12, red: 0 }, { id: 11, red: 1 }, { id: 13, red: 1 }]);
  await waitFor(() => inputs.length === 2);
  inputs[0]!.flags.resolve(Uint32Array.of(0, 1));
  inputs[1]!.flags.resolve(Uint32Array.of(0, 0));
  await waitFor(() => !hasPendingGpuParametricBlobs(MODEL));
  assert.deepEqual(cpuRequests, [[11, 12]]);
  assert.deepEqual(scene.getGpuTessellatedBatches?.().flatMap((batch) => batch.expressIds), [local(13)]);
});

test('GPU recovery can restore a product when the earlier CPU attempt produced nothing (#13182)', async (t) => {
  const { inputs, cpuRequests, scene, replaceDevice } = await testDrain(t, { cpuProducesMeshes: false });
  enqueue([{ id: 11, red: 0 }]);
  await waitFor(() => inputs.length === 1);
  inputs[0]!.flags.reject(new Error('device lost while mapping flags'));
  await waitFor(() => !hasPendingGpuParametricBlobs(MODEL));
  assert.deepEqual(cpuRequests, [[11]]);
  assert.ok(getGpuParametricFailedEntityIds(MODEL)?.has(local(11)));

  const newDevice = replaceDevice();
  assert.equal(replayRetainedGpuParametricBlobs(new Set([MODEL])), 1);
  await waitFor(() => inputs.length === 2);
  assert.notEqual(inputs[0]!.device, newDevice);
  assert.equal(inputs[1]!.device, newDevice);
  inputs[1]!.flags.resolve(Uint32Array.of(0));
  await waitFor(() => !hasPendingGpuParametricBlobs(MODEL));
  assert.deepEqual(scene.getGpuTessellatedBatches?.().flatMap((batch) => batch.expressIds), [local(11)]);
  assert.equal(getGpuParametricFailedEntityIds(MODEL), undefined);
});

test('a model alignment change fences pending flag reads before GPU adoption (#13182)', async (t) => {
  const { inputs, destroyed, scene } = await testDrain(t);
  enqueue([{ id: 11, red: 0 }]);
  await waitFor(() => inputs.length === 1);
  useViewerStore.getState().updateModel(MODEL, { federationAlignmentStatus: 'none' });
  inputs[0]!.flags.resolve(Uint32Array.of(0));
  await waitFor(() => inputs.length === 2);
  assert.ok(destroyed.includes(inputs[0]!.vertices));
  assert.deepEqual(scene.getGpuTessellatedBatches?.(), []);
  inputs[1]!.flags.resolve(Uint32Array.of(0));
  await waitFor(() => !hasPendingGpuParametricBlobs(MODEL));
  assert.equal(scene.getGpuTessellatedBatches?.().length, 1);
});

test('a disabled class waits for the complete model before remeshing on CPU (#13182)', async (t) => {
  const { inputs, cpuRequests } = await testDrain(t);
  Object.defineProperty(globalThis, '__IFC_LITE_GPU_TESSELLATION', { configurable: true, value: 'revolved' });
  useViewerStore.getState().updateModel(MODEL, { loadState: 'hydrating-metadata' });
  enqueue([{ id: 11, red: 0 }]);
  await waitFor(() => getGpuParametricFailedEntityIds(MODEL)?.has(local(11)) === true);
  assert.deepEqual(cpuRequests, []);
  assert.equal(inputs.length, 0);

  useViewerStore.getState().updateModel(MODEL, { loadState: 'complete' });
  await waitFor(() => !hasPendingGpuParametricBlobs(MODEL));
  assert.deepEqual(cpuRequests, [[11]]);
  assert.deepEqual([...getGpuParametricCpuReplacedEntityIds(MODEL) ?? []], [local(11)]);
});

test('removing a federated model during flag readback releases its buffers without publishing geometry (#13182)', async (t) => {
  const { inputs, destroyed, cpuRequests, scene } = await testDrain(t);
  enqueue([{ id: 11, red: 0 }]);
  await waitFor(() => inputs.length === 1);
  discardGpuParametricBlobs(MODEL);
  useViewerStore.setState(fixtureModels(fixtureModel('anchor')));
  inputs[0]!.flags.resolve(Uint32Array.of(0));
  await waitFor(() => destroyed.includes(inputs[0]!.vertices));
  assert.deepEqual(scene.getGpuTessellatedBatches?.(), []);
  assert.deepEqual(cpuRequests, []);
});
