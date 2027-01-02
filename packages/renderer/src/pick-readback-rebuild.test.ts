/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Right after a load the renderer builds the same elements again: on the vertex
 * lattice once its pipelines exist, out of the stream's fragments, without their
 * CPU copy. A click or long press that is being read back then must still
 * answer; only a change to what it hit voids it (#15593, #5859).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { Renderer } from './index.js';
import type { Picker } from './picker.js';
import type { RenderPipeline } from './pipeline.js';
import { requantizeEarlyBatches } from './quantized-requantize.js';
import type { Scene } from './scene.js';
import type { PickResult } from './types.js';

(globalThis as Record<string, unknown>).GPUBufferUsage ??= {
  COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128,
};

const WALL = 7, SLAB = 8, DOOR = 9;

function triangle(expressId: number, x = 0): MeshData {
  return { expressId, modelIndex: 0, origin: [x, 0, 0], color: [1, 1, 1, 1],
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]) };
}

/** A loaded wall and slab, batched before the quantized pipelines exist, and a picker whose readback the test completes. */
function setup() {
  const renderer = new Renderer({ width: 256, height: 256,
    getBoundingClientRect: () => ({ width: 256, height: 256 }) } as unknown as HTMLCanvasElement);
  const device = {
    limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 },
    createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, destroy() {} }),
    createBindGroup: () => ({}),
    queue: { writeBuffer() {} },
  } as unknown as GPUDevice;
  const pipeline = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) } as unknown as RenderPipeline;
  const internals = renderer as unknown as { device: { isInitialized(): boolean; getDevice(): GPUDevice }; pipeline: RenderPipeline };
  internals.device = { isInitialized: () => true, getDevice: () => device };
  internals.pipeline = pipeline;
  const scene = renderer.getScene() as Scene;
  scene.appendToBatches([triangle(WALL), triangle(SLAB, 5)], device, pipeline);

  let complete: (() => void) | undefined;
  const drawn: number[][] = [];
  const readback = <T>(value: T, meshes: readonly { expressId: number }[], lanes: unknown) => new Promise<T>((resolve) => {
    assert.equal(lanes, undefined, 'setup: a small model draws its individual pick meshes');
    drawn.push(meshes.map((mesh) => mesh.expressId).sort((a, b) => a - b));
    complete = () => resolve(value);
  });
  const hit: PickResult = { expressId: WALL, modelIndex: 0 };
  const picker = {
    canPickLanes: () => false,
    pick: (...args: Parameters<Picker['pick']>) => readback(hit, args[4], args[11]),
    pickRect: (...args: Parameters<Picker['pickRect']>) => readback(new Set([WALL]), args[6], args[13]),
  } as unknown as Picker;
  const manager = renderer['pickingManager'];
  manager.setPicker(picker);

  /** Start a pick that will hit the wall, let `change` land while it reads back, and return its answer. */
  const during = async <T>(start: () => Promise<T>, change: () => unknown): Promise<T> => {
    const pending = start();
    assert.ok(complete, 'setup: the pick waits for its readback');
    assert.deepEqual(drawn, [[WALL, SLAB]], 'setup: both elements were drawn');
    const before = scene.getPickGeometryRevision();
    change();
    assert.ok(scene.getPickGeometryRevision() > before, 'setup: the change moves the geometry revision');
    complete();
    return pending;
  };
  return { renderer, scene, device, pipeline, during, click: () => manager.pick(128, 128), marquee: () => manager.pickRect(0, 0, 256, 256) };
}
type Setup = ReturnType<typeof setup>;

/** The quantized pipelines arrive, and the batches built without them are built again. */
function requantize({ scene, device, pipeline }: Setup): void {
  scene.setQuantizedBatches(true);
  assert.ok(requantizeEarlyBatches(scene, () => device, pipeline) > 0, 'setup: a batch was built before the pipelines');
}

const SAME_ELEMENTS: [string, (s: Setup) => unknown][] = [
  ['the batches are rebuilt on the vertex lattice', requantize],
  ['another element streams in and the stream is finalized', ({ scene, device, pipeline }) => {
    scene.appendToBatches([triangle(DOOR, 9)], device, pipeline, true);
    scene.finalizeStreaming(device, pipeline);
  }],
  ['the CPU geometry is released', ({ scene }) => scene.releaseGeometryData()],
];
const CHANGED: [string, (s: Setup) => unknown][] = [
  ['the element is deleted', ({ scene }) => scene.removeMeshesForEntities([WALL])],
  ['the element is built again elsewhere', ({ scene, device, pipeline }) => {
    scene.removeMeshesForEntities([WALL]);
    scene.appendToBatches([triangle(WALL, 2)], device, pipeline);
  }],
  ['the element is moved', ({ scene }) => scene.translateMeshesForEntities(new Map([[WALL, [1, 0, 0]]]))],
  ['the model is cleared', ({ scene }) => scene.clear()],
  ['the element is deleted, then the batches are rebuilt', (s) => { s.scene.removeMeshesForEntities([WALL]); requantize(s); }],
  ['the batches are rebuilt, then the element is deleted', (s) => { requantize(s); s.scene.removeMeshesForEntities([WALL]); }],
];

describe('a rebuild while a pick reads back (#15593)', () => {
  for (const [name, change] of SAME_ELEMENTS) {
    it(`keeps the answer when ${name}`, async () => {
      const click = setup();
      assert.deepEqual(await click.during(click.click, () => change(click)), { expressId: WALL, modelIndex: 0 });
      const rect = setup();
      assert.deepEqual(await rect.during(rect.marquee, () => change(rect)), new Set([WALL]));
    });
  }

  for (const [name, change] of CHANGED) {
    it(`gives no answer when ${name}`, async () => {
      const click = setup();
      assert.equal(await click.during(click.click, () => change(click)), null);
      const rect = setup();
      assert.deepEqual(await rect.during(rect.marquee, () => change(rect)), new Set());
    });
  }

  it('keeps a perspective GPU pick when addMeshes or loadGeometry streams another batch (#16139)', async () => {
    const click = setup();
    assert.deepEqual(
      await click.during(click.click, () => { assert.ok(click.renderer.addMeshes([triangle(DOOR, 9)], true).ok); }),
      { expressId: WALL, modelIndex: 0 },
    );
    assert.equal(click.renderer.getCamera().getSceneBounds()?.max.x, 10);

    const rect = setup();
    assert.deepEqual(
      await rect.during(rect.marquee, () => { assert.ok(rect.renderer.loadGeometry([triangle(DOOR, 9)]).ok); }),
      new Set([WALL]),
    );

    // Orthographic near/far depends on sceneBounds, so a bounds update still invalidates an ortho pick.
    const ortho = setup();
    ortho.renderer.getCamera().setProjectionMode('orthographic');
    assert.equal(
      await ortho.during(ortho.click, () => { assert.ok(ortho.renderer.addMeshes([triangle(DOOR, 9)], true).ok); }),
      null,
    );
  });
});
