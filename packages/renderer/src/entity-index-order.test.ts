/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The elements of a merged batch are drawn by entity id, whatever order they
 * arrived in (#14934). Drawn is what the index buffer names: the tests read it
 * back with the entity lane and the position of each vertex.
 */

import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { entityIndexOrder, mergedIndices } from './entity-index-order.js';
import { INDEX_ORDER_WGSL, orderedPieces } from './gpu-index-order.js';
import type { RenderPipeline } from './pipeline.js';
import { Scene } from './scene.js';
import type { BatchedMesh } from './types.js';

const { WgslExec, WgslParser } = createRequire(import.meta.url)('wgsl_reflect') as typeof import('wgsl_reflect');

(globalThis as Record<string, unknown>).GPUBufferUsage = {
  MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16,
  VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512,
};

type Rgba = [number, number, number, number];
const GLASS: Rgba = [0.6, 0.8, 0.9, 0.4], RED: Rgba = [1, 0, 0, 1];

/** `triangles` separate triangles at `x`, one metre apart in y. */
function mesh(expressId: number, x: number, triangles = 1, color = GLASS): MeshData {
  const positions: number[] = [], normals: number[] = [];
  for (let t = 0; t < triangles; t++) { positions.push(x, t, 0, x + 0.5, t, 0, x, t + 0.5, 0); normals.push(0, 0, 1, 0, 0, 1, 0, 0, 1); }
  return { expressId, positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint32Array(triangles * 3).map((_, i) => i), color };
}

/** A device whose buffers hold their bytes, copies included. */
function byteDevice() {
  const bytes = new WeakMap<object, Uint8Array>();
  let copies = 0;
  const gpu = {
    limits: { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
    createBuffer(desc: { size: number }) { const buffer = { size: desc.size, destroy() {} }; bytes.set(buffer, new Uint8Array(desc.size)); return buffer; },
    createBindGroup: () => ({}),
    createCommandEncoder() {
      return {
        copyBufferToBuffer(from: object, at: number, to: object, offset: number, size: number) { copies++; bytes.get(to)!.set(bytes.get(from)!.subarray(at, at + size), offset); },
        finish: () => ({}),
      };
    },
    queue: {
      writeBuffer(to: object, offset: number, data: ArrayBuffer | ArrayBufferView, from = 0, count?: number) {
        const unit = 'BYTES_PER_ELEMENT' in data ? (data.BYTES_PER_ELEMENT as number) : 1;
        const view = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        bytes.get(to)!.set(view.subarray(from * unit, count === undefined ? undefined : (from + count) * unit), offset);
      },
      submit() {},
    },
  } as unknown as GPUDevice;
  return { gpu, read: (buffer: GPUBuffer) => bytes.get(buffer)!.slice().buffer, copies: () => copies };
}

const pipeline = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) } as unknown as RenderPipeline;

/** Each triangle a batch draws, in its order: entity and the world x and y of its first corner. */
function drawn(device: ReturnType<typeof byteDevice>, batch: BatchedMesh): string[] {
  const vertices = device.read(batch.vertexBuffer), floats = new Float32Array(vertices), lanes = new Uint32Array(vertices);
  const indices = new Uint32Array(device.read(batch.indexBuffer), 0, batch.indexCount), out: string[] = [];
  assert.equal(batch.quantized, undefined, 'the reader below expects plain floats');
  for (let t = 0; t < indices.length; t += 3) {
    const at = indices[t]! * 7;
    out.push(`${lanes[at + 6]! & 0xffffff}@${floats[at]! + batch.origin![0]},${floats[at + 1]! + batch.origin![1]}`);
  }
  return out;
}

/** `meshes` streamed in as `appends`, then settled. */
async function load(appends: readonly (readonly MeshData[])[]): Promise<{ scene: Scene; device: ReturnType<typeof byteDevice>; batches(): BatchedMesh[] }> {
  const scene = new Scene(), device = byteDevice();
  for (const append of appends) scene.appendToBatches([...append], device.gpu, pipeline, true);
  await scene.finalizeStreamingAsync(device.gpu, pipeline, 0);
  return { scene, device, batches: () => scene.getBatchedMeshes() };
}

const expected = ['1@8,0', '2@0,0', '2@0,1', '3@4,0', '3@4,1', '3@4,2'];
const parts = () => [mesh(3, 4, 3), mesh(1, 8), mesh(2, 0, 2)] as const;

describe('entityIndexOrder (#14934)', () => {
  it('is null for meshes that are in order, so nothing is sorted again', () => {
    assert.equal(entityIndexOrder([]), null);
    assert.equal(entityIndexOrder([mesh(1, 0), mesh(1, 0), mesh(1, 5), mesh(7, 0)]), null);
  });

  it('orders by entity, for ids of every size, and settles one entity\'s meshes by what they hold', () => {
    const ids = [2 ** 32 - 1, 5, -3, 2 ** 29 + 1, 2 ** 29, 0];
    assert.deepEqual([...entityIndexOrder(ids.map((id) => mesh(id, 0)))!].map((i) => ids[i]), [-3, 0, 5, 2 ** 29, 2 ** 29 + 1, 2 ** 32 - 1]);
    const own = [mesh(4, 0, 2), mesh(4, 9), mesh(4, 1), mesh(2, 0)], other = [own[1]!, own[0]!, own[3]!, own[2]!];
    const of = (list: MeshData[]) => [...entityIndexOrder(list)!].map((i) => list[i]);
    assert.deepEqual(of(own), [own[3], own[2], own[1], own[0]]);
    assert.deepEqual(of(other), of(own));
  });

  it('names every mesh once when id times count is too large for an exact number', () => {
    // Larger ids than a file has, in place of the two million meshes that ids near 2^32 would need.
    const big = 2 ** 51, ids = [big + 3, big + 1, -big - 1, big + 2, 7, big, big + 1];
    const meshes = ids.map((id, i) => mesh(id, 10 - i)), order = [...entityIndexOrder(meshes)!];
    assert.deepEqual(order, [2, 4, 5, 6, 1, 3, 0]);
  });

  it('orders same-entity meshes that share positions and indices by their normals', async () => {
    const up = mesh(4, 2);
    const down: MeshData = { ...mesh(4, 2), normals: new Float32Array([0, 0, -1, 0, 0, -1, 0, 0, -1]) };
    assert.equal(entityIndexOrder([down, up]), null);
    assert.deepEqual(entityIndexOrder([up, down]), new Uint32Array([1, 0]));

    const drawnNormals = async (pair: readonly MeshData[]) => {
      const { device, batches } = await load([pair]);
      const batch = batches()[0]!;
      const floats = new Float32Array(device.read(batch.vertexBuffer));
      const indices = new Uint32Array(device.read(batch.indexBuffer), 0, batch.indexCount);
      const nz: number[] = [];
      for (let t = 0; t < indices.length; t += 3) nz.push(floats[indices[t]! * 7 + 5]!);
      return nz;
    };
    assert.deepEqual(await drawnNormals([up, down]), [-1, 1]);
    assert.deepEqual(await drawnNormals([down, up]), [-1, 1]);
  });
});

describe('a merged batch draws its elements by entity id (#14934)', () => {
  it('whatever order they arrived in, in one part or in several', async () => {
    const [three, one, two] = parts();
    for (const appends of [[[three, one, two]], [[one, two, three]], [[three], [one], [two]], [[two, three], [one]]]) {
      const { device, batches } = await load(appends);
      assert.equal(batches().length, 1);
      assert.deepEqual(drawn(device, batches()[0]!), expected);
    }
  });

  it('while the final batch is still put together from what was streamed, and its lists pair up as they arrived', async () => {
    const [three, one, two] = parts();
    const { scene, device, batches } = await load([[three, one], [two]]);
    assert.equal(device.copies(), 2, 'the vertices of both parts are copied, not built again');
    assert.deepEqual(batches()[0]!.expressIds, [3, 1, 2]);
    assert.deepEqual([...scene['buckets'].values()][0]!.meshData.map((part) => part.expressId), [3, 1, 2]);
  });

  it('for the opaque ones and for the visible part of a batch too', async () => {
    const red = parts().map((part) => ({ ...part, color: RED }));
    const { device, batches, scene } = await load([red]);
    const [batch] = batches();
    assert.deepEqual(drawn(device, batch!), expected);
    const part = scene.getOrCreatePartialBatch(`${batch!.colorKey}:${batch!.id}`, batch!.colorKey, new Set([3, 2]), device.gpu, pipeline);
    assert.deepEqual(drawn(device, part!), expected.slice(1));
  });

  it('and moving, colouring and picking still find each element', async () => {
    const [three, one, two] = parts();
    const { scene, device, batches } = await load([[three, one], [two]]);
    const down = { x: 0, y: 0, z: -1 };
    const at = (x: number) => scene.raycast({ x: x + 0.1, y: 0.1, z: 2 }, down)?.expressId;
    assert.deepEqual([at(8), at(0), at(4)], [1, 2, 3]);

    assert.equal(scene.translateMeshesForEntity(1, [20, 0, 0]), true);
    scene.rebuildPendingBatches(device.gpu, pipeline);
    assert.deepEqual(batches().map((batch) => drawn(device, batch)), [['1@28,0', ...expected.slice(1)]]);
    assert.deepEqual([at(28), at(8), at(0), at(4)], [1, undefined, 2, 3]);

    scene.updateMeshColors(new Map([[2, RED]]), device.gpu, pipeline);
    const of = (color: Rgba) => batches().filter((batch) => batch.color.join() === color.join()).map((batch) => drawn(device, batch));
    assert.deepEqual(of(RED), [['2@0,0', '2@0,1']]);
    assert.deepEqual(of(GLASS), [['1@28,0', ...expected.slice(3)]]);
    assert.deepEqual([at(28), at(0), at(4)], [1, 2, 3]);

    scene.updateMeshColors(new Map([[2, GLASS]]), device.gpu, pipeline);
    assert.deepEqual(of(GLASS), [['1@28,0', ...expected.slice(1)]], 'back in its group, back at its place');
  });
});

describe('the index order on the graphics card (#14934)', () => {
  // wgsl_reflect reads a lone size digit by digit, `64` as 6 x 4; with all three written out it reads 64.
  const code = INDEX_ORDER_WGSL.replace('@workgroup_size(64)', '@workgroup_size(64, 1, 1)');

  it('writes what the processor writes, for parts of several meshes and one without triangles', () => {
    const empty = { ...mesh(5, 0), indices: new Uint32Array(0) };
    const runs = [{ meshes: [mesh(9, 0, 3), empty, mesh(2, 1)] }, { meshes: [mesh(7, 2, 40)] }, { meshes: [mesh(1, 3, 2), mesh(8, 4)] }];
    const meshes = runs.flatMap((run) => run.meshes), order = entityIndexOrder(meshes)!, count = meshes.reduce((n, m) => n + m.indices.length, 0);
    const pieces = orderedPieces(runs, order), dst = new Uint32Array(count);
    let firstPiece = 0, baseVertex = 0;
    runs.forEach((run, r) => {
      const src = mergedIndices(run.meshes, run.meshes.reduce((n, m) => n + m.indices.length, 0), null); // a fragment as it was uploaded
      const params = new Uint32Array([firstPiece, pieces.counts[r]!, src.length, baseVertex, Math.ceil(src.length / 64) * 64, 0, 0, 0]);
      new WgslExec(new WgslParser().parse(code)).dispatchWorkgroups('main', Math.ceil(src.length / 64), { 0: { 0: params, 1: src, 2: dst, 3: pieces.words } });
      firstPiece += pieces.counts[r]!;
      baseVertex += run.meshes.reduce((n, m) => n + m.positions.length / 3, 0);
    });
    assert.deepEqual(dst, mergedIndices(meshes, count, order));
  });
});
