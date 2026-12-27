/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { Scene } from './scene.js';
import type { RenderPipeline } from './pipeline.js';
import type { ModelTranslations } from './model-translation.js';
import type { BoundingBox } from './scene-raycaster.js';
import type { BatchedMesh } from './types.js';
import { originPreservesTriangleTopology } from './scene-precision.js';

Object.assign(globalThis, { GPUBufferUsage: { COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 } });

function fakeGpu(): { device: GPUDevice; pipeline: RenderPipeline } {
  const device = {
    limits: { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
    createBuffer(descriptor: GPUBufferDescriptor) {
      return { size: descriptor.size, usage: descriptor.usage, destroyed: false, destroy() { this.destroyed = true; } };
    },
    createBindGroup() { return {}; },
    createCommandEncoder() { return { copyBufferToBuffer() {}, finish: () => [] }; },
    queue: { writeBuffer() {}, submit() {} },
  } as unknown as GPUDevice;
  const pipeline = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) } as unknown as RenderPipeline;
  return { device, pipeline };
}

const GREY: [number, number, number, number] = [0.5, 0.5, 0.5, 1];
const FAR = 6.5e6; // a georeferenced easting, metres

/** A 10 m triangle plus a 1 mm one at its corner: the small one collapses in f32 if drawn ~FAR from its frame. */
function mesh(expressId: number, origin: [number, number, number]): MeshData {
  const positions = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 0.001, 0, 0, 0, 0.001, 0, 0, 0, 0.001]);
  return { expressId, modelIndex: 0, color: GREY, origin, positions, normals: new Float32Array(positions.length),
    indices: new Uint32Array([0, 1, 2, 0, 3, 4, 0, 4, 5]) } as MeshData;
}

describe('a model placement moves its buckets\' routing frames', () => {
  it('routes a later arrival against the frame the bucket draws in, so the rebuild finds one', () => {
    const gpu = fakeGpu(), scene = new Scene();
    scene.appendToBatches([mesh(1, [0, 0, 0])], gpu.device, gpu.pipeline, false);
    // The model moves FAR along x (a federation placement): its batch moves with it.
    scene.setModelTranslation(0, [FAR, 0, 0]);
    // An element of the same model and colour whose placed origin is where the bucket USED to draw (0, 0, 0).
    // Routed against the frame the bucket was left with, it joined, and the rebuild had no frame holding both
    // pieces: "Unable to resolve a topology-safe GPU frame for mesh geometry."
    assert.doesNotThrow(() => scene.appendToBatches([mesh(2, [-FAR, 0, 0])], gpu.device, gpu.pipeline, false));
    const batches = scene.getBatchedMeshes();
    for (const id of [1, 2]) {
      const batch = batches.find((candidate) => candidate.expressIds.includes(id));
      assert.ok(batch?.origin, `element ${id} is drawn`);
      const placed = mesh(id, id === 1 ? [FAR, 0, 0] : [0, 0, 0]);
      assert.ok(originPreservesTriangleTopology([placed], batch.origin), `element ${id}'s batch frame keeps its millimetre triangle`);
    }
  });

  it('moves the frames of the placed model only', () => {
    const gpu = fakeGpu(), scene = new Scene();
    scene.appendToBatches([mesh(1, [0, 0, 0]), { ...mesh(11, [0, 0, 0]), modelIndex: 1 }], gpu.device, gpu.pipeline, false);
    const frames = () => [...(scene as unknown as { buckets: Map<string, { key: string; frameOrigin?: number[] }> }).buckets.values()]
      .map((bucket) => [bucket.key.startsWith('model1~') ? 1 : 0, bucket.frameOrigin?.[0]] as const).sort();
    const before = frames();
    scene.setModelTranslation(1, [25, 0, 0]);
    assert.deepEqual(frames(), before.map(([model, x]) => [model, model === 1 ? x! + 25 : x]));
    scene.setModelTranslation(1, [25, 0, 0]); // unchanged: nothing moves twice
    assert.deepEqual(frames(), before.map(([model, x]) => [model, model === 1 ? x! + 25 : x]));
  });
});

describe('a model placement that memory runs out in', () => {
  type Inside = { buckets: Map<string, { frameOrigin?: number[] }>; modelTranslations: Pick<ModelTranslations, 'stageMesh'>; evictHighlightMeshes(id: number): void;
    gpuBatches: { batchEntityBoxes: Map<BatchedMesh, Map<number, BoundingBox[]>> } };
  const drawn = (scene: Scene) => ({ frames: [...(scene as unknown as Inside).buckets.values()].map(({ frameOrigin }) => frameOrigin),
    batches: scene.getBatchedMeshes().map(({ origin, bounds }) => ({ origin, bounds })), offset: scene.getModelTranslation(0),
    boxes: [1, 2, 3, 4, 5, 8, 9, 10].map((id) => scene.getEntityBoundingBox(id)),
    tessellated: [...(scene as unknown as Inside).gpuBatches.batchEntityBoxes.values()].map((boxes) => [...boxes]) });
  /** An element tessellated on the GPU. */
  const tessellated = (scene: Scene, id: number) => scene.addGpuTessellatedBatch({ expressIds: [id], modelIndices: [0], indexCount: 3, color: GREY,
    bounds: { min: [id, 0, 0], max: [id + 1, 1, 1] } } as unknown as BatchedMesh);
  const append = (scene: Scene, meshes: MeshData[]) => { const { device, pipeline } = fakeGpu(); scene.appendToBatches(meshes, device, pipeline, false); };
  const build = () => {
    const scene = new Scene();
    append(scene, [mesh(1, [0, 0, 0]), mesh(2, [20, 0, 0]), mesh(3, [40, 0, 0])]);
    for (const id of [8, 9]) tessellated(scene, id);
    scene.setModelTranslation(0, [7, 0, 0]);
    return scene;
  };
  it('#14787 restores the routing frames and both edges of GPU boxes after an offset beyond unit precision', () => {
    const scene = build();
    scene.setModelTranslation(0, [0, 0, 0]);
    const before = drawn(scene);
    scene.setModelTranslation(0, [2 ** 54, 0, 0]);
    scene.setModelTranslation(0, [0, 0, 0]);
    assert.deepEqual(drawn(scene), before);
  });

  const full = () => { throw new RangeError('Array buffer allocation failed'); };
  for (const [at, runOut] of [
    ['between two shapes', ({ modelTranslations }: Inside, t: TestContext) => {
      const place = modelTranslations.stageMesh.bind(modelTranslations);
      let placed = 0;
      const mocked = t.mock.method(modelTranslations, 'stageMesh', (piece: MeshData) => (++placed === 2 ? full() : place(piece)));
      return () => mocked.mock.restore();
    }],
    ['after the shapes, while the rest follows them,', (scene: Inside, t: TestContext) => {
      const mocked = t.mock.method(scene, 'evictHighlightMeshes', full);
      return () => mocked.mock.restore();
    }],
    ['between the boxes of two elements tessellated on the GPU', ({ gpuBatches }: Inside) => {
      const boxes = [...gpuBatches.batchEntityBoxes.values()][1].get(9)! as { map?: unknown };
      boxes.map = full;
      return () => { delete boxes.map; };
    }],
  ] as const) for (const [next, offset] of [['the same place', [25, 0, 0]], ['a further one', [40, 5, 0]], ['where it came from', [7, 0, 0]], ['a far one', [FAR, 0, 0]]] as const) for (const arrives of [false, true]) {
    it(`#14787 ${at} is finished by the next one, to ${next}${arrives ? ', also for what arrived in between' : ''}`, (t) => {
      const expected = build(), scene = build();
      const freed = runOut(scene as unknown as Inside, t);
      assert.throws(() => scene.setModelTranslation(0, [25, 0, 0]), RangeError);
      freed();
      if (arrives) for (const each of [scene, expected]) {
        tessellated(each, 10);
        append(each, [mesh(4, [60, 0, 0])]); // its batch is built again with the shapes that stand there
        append(each, [{ ...mesh(5, [0, 0, 0]), color: [1, 0, 0, 1] }]);
      }
      expected.setModelTranslation(0, offset);
      scene.setModelTranslation(0, offset);
      assert.deepEqual(drawn(scene), drawn(expected));
      assert.equal(scene.setModelTranslation(0, offset), false, 'and then nothing is left to do');
    });
  }
});

describe('an element move re-routes a mesh its bucket\'s frame no longer holds', () => {
  // Element 2 carries its own far anchor (origin ~70 km out) with positions pulling it back near the model frame,
  // so routing puts it in the same bucket as element 1. Moving it 65,535 m out keeps its own f32 positions exact
  // (they land near 0) but takes it ~70 km from the bucket's frame, where its 1/256 m triangle collapses in f32.
  const STEP = 2 ** -8;
  function anchored(): MeshData {
    const b = -65535;
    const positions = new Float32Array([b, 0, 0, b + STEP, 0, 0, b, 0.001, 0, b, 0, 0, b + 10, 0, 0, b, 10, 0]);
    return { expressId: 2, modelIndex: 0, color: GREY, origin: [69999.9999, 0, 0], positions,
      normals: new Float32Array(positions.length), indices: new Uint32Array([0, 1, 2, 3, 4, 5]) } as MeshData;
  }

  it('keeps every bucket buildable after the move', () => {
    const gpu = fakeGpu(), scene = new Scene();
    scene.appendToBatches([mesh(1, [0, 0, 0]), anchored()], gpu.device, gpu.pipeline, false);
    const before = scene.getBatchedMeshes();
    assert.equal(before.length, 1, 'both elements start in one bucket');
    scene.translateMeshesForEntities(new Map([[2, [65535, 0, 0]]]));
    // The placement drain's rebuild: it threw "Unable to resolve a topology-safe GPU frame for mesh geometry."
    assert.doesNotThrow(() => scene.rebuildPendingBatches(gpu.device, gpu.pipeline));
    for (const id of [1, 2]) {
      const batch = scene.getBatchedMeshes().find((candidate) => candidate.expressIds.includes(id));
      assert.ok(batch?.origin, `element ${id} is drawn`);
      const piece = scene.getMeshData(id) ?? (scene as unknown as { meshDataMap: Map<number, MeshData[]> }).meshDataMap.get(id)![0];
      assert.ok(originPreservesTriangleTopology([piece], batch.origin), `element ${id}'s batch frame keeps its smallest triangle`);
    }
  });
});
