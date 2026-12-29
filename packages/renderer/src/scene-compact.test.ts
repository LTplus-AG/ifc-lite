/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { adoptCompactMeshes, compactHydrationStats, loadCompactGeometry, type CompactPayload } from '@ifc-lite/geometry/compact';
import { createCompactPages, loadCompactPages } from './compact-page-deps.js';
import type { SceneCompactHost } from './scene-compact.js';
import { batchEntityIdAnchor } from './entity-color-table.js';
import { BatchVisibilityCache, type PartlyVisibleBatch } from './batch-visibility.js';
import { EntityLayers } from './entity-layers.js';
import { flushMeshUniforms, meshUniformArena } from './mesh-uniform-arena.js';
import { PartialBatchRequests } from './partial-batch-requests.js';
import { Scene } from './scene.js';
import type { RenderPipeline } from './pipeline.js';
import { colorSaltByte, packEntityLane } from './scene-geometry.js';
import type { BatchedMesh } from './types.js';
import { XRayAlpha } from './xray-alpha.js';

Object.assign(globalThis, { GPUBufferUsage: { COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 } });

type Rgba = [number, number, number, number];
const GREY: Rgba = [0.5, 0.5, 0.5, 1];
const RED: Rgba = [1, 0, 0, 1];

interface FakeBuffer { size: number; usage: number; data: Uint8Array; destroyed: boolean; destroy(): void }
const bytesOf = (buffer: GPUBuffer): Uint8Array => (buffer as unknown as FakeBuffer).data;
const isDestroyed = (buffer: GPUBuffer): boolean => (buffer as unknown as FakeBuffer).destroyed;

/** A device that keeps what is written to each buffer, so a test can read a page back. */
function fakeGpu(): { device: GPUDevice; pipeline: RenderPipeline } {
  const device = {
    limits: { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
    createBuffer(descriptor: GPUBufferDescriptor): FakeBuffer {
      return { size: descriptor.size, usage: descriptor.usage, data: new Uint8Array(descriptor.size), destroyed: false, destroy() { this.destroyed = true; } };
    },
    createBindGroup() { return {}; },
    createCommandEncoder() {
      const copies: Array<() => void> = [];
      return {
        copyBufferToBuffer(src: FakeBuffer, srcOffset: number, dst: FakeBuffer, dstOffset: number, size: number) {
          copies.push(() => dst.data.set(src.data.subarray(srcOffset, srcOffset + size), dstOffset));
        },
        finish: () => copies,
      };
    },
    queue: {
      // A typed array's offset and size are in elements, as in WebGPU.
      writeBuffer(buffer: FakeBuffer, offset: number, data: ArrayBufferView | ArrayBuffer, dataOffset = 0, size?: number) {
        const view = ArrayBuffer.isView(data) ? data : new Uint8Array(data);
        const width = 'BYTES_PER_ELEMENT' in view ? (view as Uint8Array).BYTES_PER_ELEMENT : 1;
        const from = view.byteOffset + dataOffset * width;
        const length = size === undefined ? view.byteLength - dataOffset * width : size * width;
        buffer.data.set(new Uint8Array(view.buffer, from, length), offset);
      },
      submit(commands: Array<Array<() => void>>) { for (const copies of commands) for (const copy of copies) copy(); },
    },
  } as unknown as GPUDevice;
  const pipeline = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) } as unknown as RenderPipeline;
  return { device, pipeline };
}

interface Box { expressId: number; at: [number, number, number]; size: number; color: Rgba }

/** A box's 12 triangles over corners 0-7 (bit `axis` of a corner: at the far side on that axis). */
const BOX_TRIANGLES = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5];
/** World coordinate of `corner` of `box` on `axis`. */
const boxCorner = (box: Box, corner: number, axis: number): number => box.at[axis] + ((corner >> axis) & 1) * box.size;

/**
 * A worker batch of welded boxes in the layout the wasm encoder writes: level 10, every box in the
 * window of cell 0 (16 m below the origin), lanes stamped with the id and colour salt.
 */
function compactBatch(boxes: readonly Box[], cellX = 0, reverseNormals = false): MeshData[] {
  const scale = 1024, window = -16 * scale, windowX = (cellX * 32 - 16) * scale;
  const payload: CompactPayload = {
    lodNormals: new Float32Array(boxes.length * 8 * 3),
    records: new Uint8Array(boxes.length * 8 * 12), indices: new Uint16Array(boxes.length * 36),
    table: new Uint32Array(boxes.length * 7), windows: new Float64Array(boxes.length * 3).fill(window),
    bounds: new Float64Array(boxes.length * 6), cells: new Int32Array(boxes.length * 3),
  };
  // `cellX`: the compact cell on x ([32 * cellX - 16, 32 * cellX + 16) m), whose window the boxes are written in.
  for (let row = 0; row < boxes.length; row++) { payload.windows[row * 3] = windowX; payload.cells[row * 3] = cellX; }
  const view = new DataView(payload.records.buffer);
  boxes.forEach((box, row) => {
    payload.table.set([row, row * 8, 8, row * 36, 36, 10, 24], row * 7);
    payload.bounds.set([...box.at, box.at[0] + box.size, box.at[1] + box.size, box.at[2] + box.size], row * 6);
    payload.indices.set(BOX_TRIANGLES, row * 36);
    for (let corner = 0; corner < 8; corner++) {
      const at = (row * 8 + corner) * 12;
      for (let axis = 0; axis < 3; axis++) {
        view.setUint16(at + axis * 2, Math.round(boxCorner(box, corner, axis) * scale) - (axis === 0 ? windowX : window), true);
      }
      // Outward corner normal, oct-encoded: +-1/3 on each axis folds to bytes 85/170 (or their mirror for -z).
      const sign = [(corner & 1) * 2 - 1, ((corner >> 1) & 1) * 2 - 1, ((corner >> 2) & 1) * 2 - 1];
      if (reverseNormals) for (let k = 0; k < 3; k++) sign[k] *= -1;
      const faceNormals = [[sign[0], 0, 0], [0, sign[1], 0], [0, 0, sign[2]]];
      faceNormals.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
      payload.lodNormals!.set(faceNormals[0], (row * 8 + corner) * 3);
      const oct = (v: number) => Math.round((v * 0.5 + 0.5) * 255);
      const ox = sign[2] > 0 ? sign[0] / 3 : sign[0] * (2 / 3), oy = sign[2] > 0 ? sign[1] / 3 : sign[1] * (2 / 3);
      view.setUint16(at + 6, (oct(ox) << 8) | oct(oy), true);
      view.setUint32(at + 8, packEntityLane(box.expressId, colorSaltByte(box.color)), true);
    }
  });
  const meshes = boxes.map((box, row) => ({
    expressId: box.expressId, modelIndex: 0, color: box.color,
    positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0),
    compact: { batch: 0, row },
  })) as unknown as MeshData[];
  adoptCompactMeshes(meshes, [payload]);
  return meshes;
}

/** The boxes `compactBatch` writes, as the ordinary f32 meshes the bucket path gets with the flag off. */
function f32Boxes(boxes: readonly Box[]): MeshData[] {
  return boxes.map((box) => {
    const positions = new Float32Array(24), normals = new Float32Array(24);
    for (let corner = 0; corner < 8; corner++) {
      for (let axis = 0; axis < 3; axis++) {
        positions[corner * 3 + axis] = boxCorner(box, corner, axis);
        normals[corner * 3 + axis] = (((corner >> axis) & 1) * 2 - 1) / Math.sqrt(3);
      }
    }
    return { expressId: box.expressId, modelIndex: 0, color: box.color, positions, normals, indices: new Uint32Array(BOX_TRIANGLES) } as MeshData;
  });
}

/** The first `count` vertex positions of a quantized batch in its own frame, as the shader forms them: `min + q * step` in f32. */
function localPositions(batch: BatchedMesh, count: number): number[] {
  const { min, step } = batch.quantized!, data = bytesOf(batch.vertexBuffer), view = new DataView(data.buffer, data.byteOffset);
  const out: number[] = [];
  for (let v = 0; v < count; v++) {
    for (let axis = 0; axis < 3; axis++) out.push(Math.fround(Math.fround(min[axis]) + view.getUint16(v * 12 + axis * 2, true) * step));
  }
  return out;
}

/** Flush until the queue is empty; a queue that never empties is a failure, not a hang. */
function flushAll(scene: Scene, gpu: ReturnType<typeof fakeGpu>): void {
  for (let pass = 0; scene.hasQueuedMeshes(); pass++) {
    assert.ok(pass < 1000, 'the mesh queue never drained');
    scene.flushPending(gpu.device, gpu.pipeline, 0);
  }
}

function upload(scene: Scene, gpu: ReturnType<typeof fakeGpu>, meshes: MeshData[]): void {
  scene.queueMeshes(meshes);
  flushAll(scene, gpu);
}

const pages = (scene: Scene): BatchedMesh[] => scene.getBatchedMeshes().filter((batch) => batch.indexFormat === 'uint16');
const buckets = (scene: Scene): BatchedMesh[] => scene.getBatchedMeshes().filter((batch) => batch.indexFormat === undefined);
/** `getCompactStats` without the page counters. */
const pagedAndDecodes = (scene: Scene) => { const stats = scene.getCompactStats(); return stats && { paged: stats.paged, decodes: stats.decodes }; };
const entitiesOf = (batches: readonly BatchedMesh[]): number[] => [...new Set(batches.flatMap((batch) => batch.expressIds))].sort((a, b) => a - b);
/** What the finished-scene snapshot gate reads (scene-snapshot-lifecycle.ts). */
const compactSettled = (scene: Scene): boolean => (scene as unknown as { compact: { settled: boolean } }).compact.settled;

/** Compact meshes decoded to f32 since the current test began (the counter is process-wide). */
let decodedBefore = 0;
const decoded = (): number => compactHydrationStats().meshes - decodedBefore;
beforeEach(() => { decodedBefore = compactHydrationStats().meshes; });

// The record decoder is fetched on demand; a host awaits it before asking its workers for compact records.
await loadCompactGeometry();

/** A scene as the viewer's is for a compact load: quantized pipelines up, page code loaded. */
async function newScene(): Promise<Scene> {
  const scene = new Scene();
  scene.setQuantizedBatches(true);
  await loadCompactPages();
  return scene;
}

it('compact meshes take the bucket path before the page code is loaded', async (t) => {
  // `loadCompactPages` is process-wide and every test below awaits it, so this one is first in the file.
  if (createCompactPages({} as SceneCompactHost) !== null) { t.skip('the page code was already loaded in this process'); return; }
  const before = compactHydrationStats().meshes;
  const gpu = fakeGpu(), scene = new Scene();
  scene.setQuantizedBatches(true);
  const meshes = compactBatch([{ expressId: 91, at: [0, 0, 0], size: 1, color: GREY }]);
  upload(scene, gpu, meshes);
  assert.equal(pages(scene).length, 0);
  assert.deepEqual(entitiesOf(buckets(scene)), [91]);
  assert.equal(meshes[0].compact, undefined);
  assert.equal(compactHydrationStats().meshes - before, 1);
  assert.equal(scene.demoteCompact(), false);
  assert.deepEqual(scene.getBounds(), { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } });
});

describe('compact meshes in the scene', () => {
  it('yields during a burst of compact boxes and preserves the unsliced page geometry', async (t) => {
    let clock = 0;
    t.mock.method(performance, 'now', () => clock += 15);
    const boxes: Box[] = Array.from({ length: 5000 }, (_, i) => ({
      expressId: i + 1, at: [i % 10, 0, 0], size: 1, color: i % 2 ? RED : GREY,
    }));
    const gpu = fakeGpu(), scene = await newScene(), reference = await newScene();
    reference.queueMeshes(compactBatch(boxes));
    reference.flushPending(gpu.device, gpu.pipeline, 12, undefined, true);
    assert.equal(reference.hasQueuedMeshes(), false);
    scene.queueMeshes(compactBatch(boxes));
    const placements = t.mock.method(scene.modelTranslations, 'placeMesh');
    assert.ok(scene.flushPending(gpu.device, gpu.pipeline, 12));
    assert.ok(scene.hasQueuedMeshes(), 'a timed flush should leave compact work for another frame');
    const first = entitiesOf(pages(scene));
    assert.ok(first.length > 0 && first.length < boxes.length);
    assert.deepEqual(first, boxes.slice(0, first.length).map(box => box.expressId));
    flushAll(scene, gpu);
    assert.equal(placements.mock.callCount(), boxes.length, 'picking must reuse each placed shell');
    for (const box of boxes) assert.equal(scene.getMeshDataPieces(box.expressId)?.length, 1);
    const geometry = (s: Scene) => pages(s).map(page => ({
      ids: page.expressIds, origin: page.origin,
      vertices: bytesOf(page.vertexBuffer).slice(0, page.expressIds.length * 8 * 12),
      indices: bytesOf(page.indexBuffer).slice(0, page.indexCount * 2),
    }));
    assert.deepEqual(geometry(scene), geometry(reference));
    assert.deepEqual(scene.getTriangleCounts(), reference.getTriangleCounts());
    assert.equal(decoded(), 0);
  });

  it('keeps uploaded and waiting pieces exactly once across a failed second slice', async (t) => {
    let clock = 0;
    t.mock.method(performance, 'now', () => clock += 15);
    const gpu = fakeGpu(), scene = await newScene();
    const boxes: Box[] = Array.from({ length: 5000 }, (_, i) => ({
      expressId: i + 1, at: [i % 10, 0, 0], size: 1, color: GREY,
    }));
    scene.queueMeshes(compactBatch(boxes));
    scene.flushPending(gpu.device, gpu.pipeline, 12);
    assert.ok(scene.hasQueuedMeshes());
    const write = gpu.device.queue.writeBuffer;
    gpu.device.queue.writeBuffer = () => { throw new Error('device lost'); };
    assert.throws(() => scene.flushPending(gpu.device, gpu.pipeline, 12), /device lost/);
    gpu.device.queue.writeBuffer = write;
    flushAll(scene, gpu);
    assert.deepEqual(entitiesOf(pages(scene)), boxes.map(box => box.expressId));
    assert.equal(pages(scene).reduce((n, page) => n + page.indexCount, 0), boxes.length * 36);
    assert.equal(decoded(), 0);
  });

  it('charges compact work to the flat upload budget without starving either queue', async (t) => {
    const gpu = fakeGpu(), scene = await newScene();
    const boxes: Box[] = Array.from({ length: 514 }, (_, i) => ({
      expressId: i + 1, at: [i % 10, 0, 0], size: 1, color: GREY,
    }));
    scene.queueMeshes([...compactBatch(boxes.slice(0, 1)), ...f32Boxes(boxes.slice(1))]);
    let clock = 0;
    t.mock.method(performance, 'now', () => clock);
    const write = gpu.device.queue.writeBuffer.bind(gpu.device.queue);
    t.mock.method(gpu.device.queue, 'writeBuffer', (...args: Parameters<typeof write>) => {
      clock = 15;
      write(...args);
    });
    scene.flushPending(gpu.device, gpu.pipeline, 12);
    assert.deepEqual(entitiesOf(pages(scene)), [1]);
    assert.equal(entitiesOf(buckets(scene)).length, 512);
    assert.ok(scene.hasQueuedMeshes());
    flushAll(scene, gpu);
    assert.deepEqual(entitiesOf(scene.getBatchedMeshes()), boxes.map(box => box.expressId));
    assert.equal(decoded(), 0);
  });

  it('draw from u16 pages holding the records as sent, without decoding a mesh', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    const meshes = compactBatch([
      { expressId: 11, at: [0, 0, 0], size: 1, color: GREY },
      { expressId: 12, at: [2, 0, 0], size: 1, color: GREY },
      { expressId: 13, at: [4, 0, 0], size: 2, color: RED },
    ]);
    const payload = meshes[0].compact!.payload;
    upload(scene, gpu, meshes);

    assert.equal(buckets(scene).length, 0);
    assert.equal(pages(scene).length, 2, 'one page per colour of the cell');
    const grey = pages(scene).find((page) => page.color === GREY)!;
    assert.deepEqual(grey.expressIds, [11, 12]);
    assert.equal(grey.indexCount, 72);
    assert.ok(grey.quantized, 'pages draw through the quantized pipeline');
    // The vertex buffer starts with the two grey boxes' records, byte for byte.
    assert.deepEqual(bytesOf(grey.vertexBuffer).subarray(0, 16 * 12), payload.records.subarray(0, 16 * 12));
    // Indices are rebased by each mesh's vertex base in the page.
    const indices = new Uint16Array(bytesOf(grey.indexBuffer).buffer, 0, 72);
    assert.deepEqual(Array.from(indices.subarray(0, 36)), Array.from(payload.indices.subarray(0, 36)));
    assert.deepEqual(Array.from(indices.subarray(36)), Array.from(payload.indices.subarray(36, 72), (i) => i + 8));

    assert.deepEqual(scene.getBounds(), { min: { x: 0, y: 0, z: 0 }, max: { x: 6, y: 2, z: 2 } });
    assert.deepEqual(scene.getEntityBoundingBox(13), { min: { x: 4, y: 0, z: 0 }, max: { x: 6, y: 2, z: 2 } });
    assert.deepEqual([...scene.getTriangleCounts()!], [[11, 12], [12, 12], [13, 12]]);
    assert.equal(decoded(), 0);
  });

  it('draw records that carry orientation modes from pages of their own, flagged for the shader', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    const sums = compactBatch([{ expressId: 21, at: [0, 0, 0], size: 1, color: GREY }]);
    const modes = compactBatch([{ expressId: 22, at: [2, 0, 0], size: 1, color: GREY }]);
    modes[0].compact!.payload.normalModes = true;
    upload(scene, gpu, [...sums, ...modes]);
    assert.equal(pages(scene).length, 2, 'one colour and cell, two record formats: two pages');
    const flagged = pages(scene).find((page) => page.normalModes);
    assert.deepEqual(flagged?.expressIds, [22]);
    assert.equal(pages(scene).find((page) => !page.normalModes)?.expressIds[0], 21);
    assert.equal(Object.hasOwn(pages(scene).find((page) => !page.normalModes)!, 'normalModes'), false, 'an older payload adds no flag');
  });

  it('trim their growth slack at finalize, and only then report the stream settled', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    upload(scene, gpu, compactBatch([{ expressId: 1, at: [0, 0, 0], size: 1, color: GREY }]));
    upload(scene, gpu, compactBatch([{ expressId: 2, at: [3, 0, 0], size: 1, color: GREY }]));
    const [page] = pages(scene);
    assert.deepEqual(page.expressIds, [1, 2], 'a later batch joins the open page');
    assert.equal(scene.hasStreamingFragments(), true);
    const grown = page.vertexBuffer;
    scene.finalizeStreaming(gpu.device, gpu.pipeline);
    assert.equal(scene.hasStreamingFragments(), false);
    assert.equal(page.vertexBuffer.size, 16 * 12);
    assert.equal(page.indexBuffer.size, 72 * 2);
    assert.equal(isDestroyed(grown), true);
    // The trimmed buffers hold what the grown ones did.
    assert.deepEqual(bytesOf(page.vertexBuffer), bytesOf(grown).subarray(0, 16 * 12));
  });

  it('take the bucket path when the scene would not draw exactly their records', async () => {
    const cases: Array<[string, (scene: Scene, mesh: MeshData) => void]> = [
      ['an id re-homed after encoding', (_scene, mesh) => { mesh.expressId += 1_000_000; }],
      ['a recolour after encoding', (_scene, mesh) => { mesh.color = RED; }],
      ['a placed model', (scene) => { scene.setModelTranslation(0, [100, 0, 0]); }],
      ['an ephemeral stream', (scene) => { scene.setEphemeralStreamingMode(true); }],
      ['no quantized pipelines', (scene) => { scene.setQuantizedBatches(false); }],
    ];
    for (const [name, change] of cases) {
      const before = compactHydrationStats().meshes;
      const gpu = fakeGpu(), scene = await newScene();
      const meshes = compactBatch([{ expressId: 5, at: [0, 0, 0], size: 1, color: GREY }]);
      change(scene, meshes[0]);
      upload(scene, gpu, meshes);
      assert.equal(pages(scene).length, 0, name);
      assert.equal(buckets(scene).reduce((n, batch) => n + batch.indexCount, 0), 36, name);
      assert.equal(compactHydrationStats().meshes - before, 1, `${name}: decoded for the f32 upload`);
      assert.equal(meshes[0].compact, undefined, `${name}: handed on as an ordinary mesh`);
    }
  });

  it('take a removed entity off its page and leave every other mesh paged and undecoded', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    upload(scene, gpu, compactBatch([
      { expressId: 21, at: [0, 0, 0], size: 1, color: GREY },
      { expressId: 22, at: [2, 0, 0], size: 1, color: GREY },
      { expressId: 23, at: [4, 0, 0], size: 1, color: RED },
    ]));
    scene.finalizeStreaming(gpu.device, gpu.pipeline);
    const grey = pages(scene).find((page) => page.color === GREY)!;
    const red = pages(scene).find((page) => page.color === RED)!;

    assert.equal(scene.removeMeshesForEntity(22), true);
    scene.rebuildPendingBatches(gpu.device, gpu.pipeline);

    assert.equal(buckets(scene).length, 0, 'a removal moves nothing to buckets');
    assert.deepEqual(entitiesOf(pages(scene)), [21, 23]);
    assert.deepEqual(grey.expressIds, [21]);
    // 22's triangles repeat one vertex: empty triangles that draw (and pick) nothing. 21's are untouched.
    const indices = new Uint16Array(bytesOf(grey.indexBuffer).buffer, 0, 72);
    assert.deepEqual(new Set(indices.subarray(36)), new Set([8]));
    assert.ok(new Set(indices.subarray(0, 36)).size > 1);
    assert.equal(scene.getMeshDataPieces(21)?.length, 1);
    assert.equal(scene.getMeshDataPieces(22), undefined);
    assert.deepEqual([...scene.getTriangleCounts()!], [[21, 12], [23, 12]]);
    assert.deepEqual(scene.getBounds(), { min: { x: 0, y: 0, z: 0 }, max: { x: 5, y: 1, z: 1 } });
    assert.equal(decoded(), 0);

    // The last mesh of a page takes the page with it.
    assert.equal(scene.removeMeshesForEntity(23), true);
    assert.equal(pages(scene).length === 1 && pages(scene)[0] === grey, true);
    assert.equal(isDestroyed(red.vertexBuffer) && isDestroyed(red.indexBuffer), true, 'the empty page gave its buffers back');
    assert.equal(decoded(), 0);
  });

  it('discard a removed entity\'s still-queued compact meshes, so it does not come back (#11525)', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    scene.queueMeshes(compactBatch([
      { expressId: 41, at: [0, 0, 0], size: 1, color: GREY },
      { expressId: 42, at: [2, 0, 0], size: 1, color: GREY },
    ]));
    scene.removeMeshesForEntity(41); // before the first drain, with no stream running
    flushAll(scene, gpu);
    assert.deepEqual(entitiesOf(scene.getBatchedMeshes()), [42]);
    assert.equal(scene.getMeshDataPieces(41), undefined);
  });

  it('move only the edited entity to buckets, each mesh registered once', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    upload(scene, gpu, compactBatch([
      { expressId: 24, at: [0, 0, 0], size: 1, color: GREY },
      { expressId: 25, at: [2, 0, 0], size: 1, color: GREY },
      { expressId: 26, at: [4, 0, 0], size: 1, color: RED },
    ]));
    scene.finalizeStreaming(gpu.device, gpu.pipeline);

    assert.equal(scene.translateMeshesForEntity(25, [0, 3, 0]), true);
    scene.rebuildPendingBatches(gpu.device, gpu.pipeline);
    assert.deepEqual(entitiesOf(pages(scene)), [24, 26]);
    assert.deepEqual(entitiesOf(buckets(scene)), [25]);
    assert.equal(buckets(scene).reduce((n, batch) => n + batch.indexCount, 0), 36);
    assert.equal(scene.getMeshDataPieces(25)?.length, 1);
    assert.equal(scene.getMeshDataPieces(25)![0].compact, undefined);
    assert.equal(scene.getMeshDataPieces(24)![0].compact !== undefined, true, 'the others are still drawn from their records');
    assert.deepEqual(scene.getEntityBoundingBox(25), { min: { x: 2, y: 3, z: 0 }, max: { x: 3, y: 4, z: 1 } });
    assert.equal(decoded(), 1, 'only the edited mesh was decoded');

    // A recolour moves only what it recolours.
    scene.updateMeshColors(new Map([[26, [0, 0, 1, 1]]]), gpu.device, gpu.pipeline);
    assert.deepEqual(entitiesOf(pages(scene)), [24]);
    assert.deepEqual(entitiesOf(buckets(scene)), [25, 26]);
    assert.deepEqual([...scene.getTriangleCounts()!].sort((a, b) => a[0] - b[0]), [[24, 12], [25, 12], [26, 12]]);
    assert.equal(decoded(), 2);
  });

  it('keep a mesh the bucket path refuses on its page, and every other edit working', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    upload(scene, gpu, compactBatch([
      { expressId: 27, at: [0, 0, 0], size: 1, color: GREY },
      { expressId: 28, at: [2, 0, 0], size: 1, color: GREY },
      { expressId: 29, at: [4, 0, 0], size: 1, color: GREY },
    ]));
    scene.finalizeStreaming(gpu.device, gpu.pipeline);
    // 27 is refused (what a mesh placed past f32 range would hit).
    const host = scene as unknown as { refusesBucketPath: (mesh: MeshData) => boolean };
    const refuses = host.refusesBucketPath.bind(scene);
    host.refusesBucketPath = (mesh) => mesh.expressId === 27 || refuses(mesh);

    assert.throws(() => scene.translateMeshesForEntity(27, [0, 1, 0]), /placed origin past f32/);
    assert.deepEqual(entitiesOf(pages(scene)), [27, 28, 29], 'still drawn from its page');
    assert.equal(scene.getMeshDataPieces(27)?.length, 1);
    // Edits of the other meshes are not held hostage by the refused one (each used to throw the same error).
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.equal(scene.translateMeshesForEntity(28, [0, 1, 0]), true);
    }
    scene.updateMeshColors(new Map([[29, RED]]), gpu.device, gpu.pipeline);
    scene.rebuildPendingBatches(gpu.device, gpu.pipeline);
    assert.deepEqual(entitiesOf(pages(scene)), [27]);
    assert.deepEqual(entitiesOf(buckets(scene)), [28, 29]);
    assert.deepEqual(scene.getEntityBoundingBox(28), { min: { x: 2, y: 2, z: 0 }, max: { x: 3, y: 3, z: 1 } });
    // A whole-scene demotion moves what it can and still reports the one it cannot.
    assert.throws(() => scene.demoteCompact(), /entity #27/);
    // The refused mesh can still be removed: it leaves its page without moving anywhere.
    assert.equal(scene.removeMeshesForEntity(27), true);
    assert.equal(pages(scene).length, 0);
    assert.equal(scene.getMeshDataPieces(27), undefined);
  });

  it('move to buckets when a model is placed after upload, drawn at the new place', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    upload(scene, gpu, compactBatch([{ expressId: 31, at: [0, 0, 0], size: 1, color: GREY }]));
    scene.finalizeStreaming(gpu.device, gpu.pipeline);
    scene.setModelTranslation(0, [10, 0, 0]);
    scene.rebuildPendingBatches(gpu.device, gpu.pipeline);
    assert.equal(pages(scene).length, 0);
    assert.deepEqual(scene.getBounds(), { min: { x: 10, y: 0, z: 0 }, max: { x: 11, y: 1, z: 1 } });
    const [batch] = scene.getBatchedMeshes();
    assert.ok(batch, 'demoted compact model must produce a rendered batch');
    assert.deepEqual(batch.origin, [10, 0, 0]);
    assert.deepEqual(batch.bounds, { min: [10, 0, 0], max: [11, 1, 1] });
  });

  it('draw the vertices a heading bake wrote after the upload, once uploaded again (#13079)', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    const meshes = compactBatch([{ expressId: 31, at: [0, 0, 0], size: 1, color: GREY }]);
    upload(scene, gpu, meshes);
    scene.finalizeStreaming(gpu.device, gpu.pipeline);
    // The viewer's heading bake assigns new vertex arrays, which turns the shell into an f32 mesh.
    const moved = new Float32Array(meshes[0].positions);
    for (let i = 0; i < moved.length; i += 3) moved[i] += 10;
    meshes[0].positions = moved;
    scene.clearFlatGeometryForRebuild(meshes, new Set());
    upload(scene, gpu, meshes);
    scene.finalizeStreaming(gpu.device, gpu.pipeline);
    assert.deepEqual(scene.getBounds(), { min: { x: 10, y: 0, z: 0 }, max: { x: 11, y: 1, z: 1 } });
  });

  it('judge a page again when one mesh leaves it and another joins it in the same flush', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    upload(scene, gpu, compactBatch([
      { expressId: 31, at: [0, 0, 0], size: 1, color: GREY },
      { expressId: 32, at: [2, 0, 0], size: 1, color: GREY },
    ]));
    const [page] = pages(scene);
    const visibility = new BatchVisibilityCache(), hidden = new Set([33]);
    assert.equal(visibility.classify(page, 1, hidden, null), 'all');
    // Mid-stream: 31 is deleted and a hidden mesh joins the same page, so the page keeps two entries.
    scene.removeMeshesForEntity(31);
    upload(scene, gpu, compactBatch([{ expressId: 33, at: [4, 0, 0], size: 1, color: GREY }]));
    assert.deepEqual(page.expressIds, [32, 33]);
    assert.notEqual(visibility.classify(page, 1, hidden, null), 'all', 'the hidden newcomer is not drawn on a stale verdict');
  });

  it('upload queued meshes in the drain that runs a page demotion, so finalize settles', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    upload(scene, gpu, compactBatch([{ expressId: 34, at: [0, 0, 0], size: 1, color: GREY }]));
    assert.equal(scene.canPartitionBatch(pages(scene)[0]), false); // a split request for the next drain
    scene.queueMeshes(compactBatch([{ expressId: 35, at: [2, 0, 0], size: 1, color: RED }]));
    scene.finalizeStreaming(gpu.device, gpu.pipeline);
    assert.deepEqual(entitiesOf(buckets(scene)), [34]);
    assert.deepEqual(entitiesOf(pages(scene)), [35], 'the tail mesh was uploaded and its page trimmed at finalize');
    assert.equal(scene.hasStreamingFragments(), false);
  });

  it('leave an empty store as it starts: no origin carried over, nothing left to settle', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    upload(scene, gpu, compactBatch([{ expressId: 36, at: [0, 0, 0], size: 1, color: GREY }]));
    assert.equal(scene.hasStreamingFragments(), true, 'the page still has growth slack');
    scene.removeMeshesForEntity(36);
    assert.equal(pages(scene).length, 0);
    assert.equal(scene.hasStreamingFragments(), false);
    // The store-wide origin goes with the last page, so the next model's first window picks its own.
    const store = (scene as unknown as { compact: { store: { origin: unknown } } }).compact.store;
    assert.equal(store.origin, null);
  });

  it('ask a refused mesh once: a page that keeps it draws whole without failing every frame', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    upload(scene, gpu, compactBatch([
      { expressId: 38, at: [0, 0, 0], size: 1, color: GREY },
      { expressId: 39, at: [2, 0, 0], size: 1, color: GREY },
    ]));
    scene.finalizeStreaming(gpu.device, gpu.pipeline);
    const host = scene as unknown as { refusesBucketPath: (mesh: MeshData) => boolean };
    const refuses = host.refusesBucketPath.bind(scene);
    host.refusesBucketPath = (mesh) => mesh.expressId === 38 || refuses(mesh);
    for (let frame = 0; frame < 3; frame++) {
      const [page] = pages(scene);
      scene.canPartitionBatch(page);
      scene.flushPending(gpu.device, gpu.pipeline, 0); // never throws
    }
    assert.deepEqual(entitiesOf(pages(scene)), [38]);
    assert.deepEqual(entitiesOf(buckets(scene)), [39]);
    // The page left holds only the refused mesh: a frame's split request no longer keeps the scene unsettled.
    assert.equal(scene.canPartitionBatch(pages(scene)[0]), false);
    assert.equal(scene.hasQueuedMeshes(), false);
  });

  it('move to buckets on the next flush when a page would have to be split into sub-batches', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    upload(scene, gpu, compactBatch([
      { expressId: 61, at: [0, 0, 0], size: 1, color: GREY },
      { expressId: 62, at: [2, 0, 0], size: 1, color: GREY },
      { expressId: 63, at: [4, 0, 0], size: 1, color: RED },
    ]));
    scene.finalizeStreaming(gpu.device, gpu.pipeline);
    const page = pages(scene).find((batch) => batch.color === GREY)!;
    // Mid-frame the page cannot be partitioned and the batch list does not change under the draw loop.
    assert.equal(scene.canPartitionBatch(page), false);
    assert.equal(pages(scene).length, 2);
    assert.equal(scene.hasQueuedMeshes(), true, 'the frame loop is asked to flush');
    assert.equal(scene.flushPending(gpu.device, gpu.pipeline, 0), true);
    assert.deepEqual(entitiesOf(pages(scene)), [63], 'only that page\'s meshes moved');
    const [bucket] = buckets(scene);
    assert.deepEqual(entitiesOf([bucket]), [61, 62]);
    assert.equal(scene.canPartitionBatch(bucket), true);
    assert.equal(scene.hasQueuedMeshes(), false);
  });

  it('resolve the ids of a page that grew after it was first drawn', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    upload(scene, gpu, compactBatch([{ expressId: 5000, at: [0, 0, 0], size: 1, color: GREY }]));
    const [page] = pages(scene);
    assert.equal(batchEntityIdAnchor(page), 0, 'a fixed anchor, not the minimum of the ids seen so far');
    upload(scene, gpu, compactBatch([{ expressId: 3000, at: [2, 0, 0], size: 1, color: GREY }]));
    assert.deepEqual(pages(scene)[0].expressIds, [5000, 3000]);
    assert.equal(batchEntityIdAnchor(pages(scene)[0]), 0);
  });

  it('keep the batch list current when the scene replaces a bucket batch in place', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    const flat: MeshData = {
      expressId: 72, modelIndex: 0, color: GREY,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]),
    };
    upload(scene, gpu, [...compactBatch([{ expressId: 71, at: [0, 0, 0], size: 1, color: GREY }]), flat]);
    scene.finalizeStreaming(gpu.device, gpu.pipeline);
    const list = scene.getBatchedMeshes();
    assert.equal(scene.getBatchedMeshes() === list, true, 'one list while nothing changes');
    // What a residency restore does: a rebuilt batch takes the old one's slot in the flat list.
    const flatList = (scene as unknown as { batchedMeshes: BatchedMesh[] }).batchedMeshes;
    const rebuilt = { ...flatList[0] };
    flatList[0] = rebuilt;
    assert.equal(scene.getBatchedMeshes()[0] === rebuilt, true);
    assert.equal(scene.getBatchedMeshes().length, list.length);
  });

  it('upload again, still compact, to the device that replaces a lost one', async () => {
    const lost = fakeGpu(), scene = await newScene();
    upload(scene, lost, compactBatch([
      { expressId: 81, at: [0, 0, 0], size: 1, color: GREY },
      { expressId: 82, at: [2, 0, 0], size: 1, color: GREY },
    ]));
    scene.finalizeStreaming(lost.device, lost.pipeline);
    const dead = pages(scene)[0].vertexBuffer;

    scene.prepareDeviceRecovery();
    assert.equal(pages(scene).length, 0);
    assert.equal(isDestroyed(dead), false, 'nothing is called on the lost device');
    assert.equal(scene.hasQueuedMeshes(), true);

    const next = fakeGpu();
    scene.flushPending(next.device, next.pipeline, 0);
    const [page] = pages(scene);
    assert.deepEqual(page.expressIds, [81, 82]);
    assert.equal(page.vertexBuffer === dead, false);
    assert.equal(page.vertexBuffer.size, 16 * 12, 'trimmed at once: no stream is left to settle it');
    assert.equal(scene.hasStreamingFragments(), false);
    assert.equal(scene.getMeshDataPieces(81)?.length, 1);
    assert.deepEqual([...scene.getTriangleCounts()!], [[81, 12], [82, 12]]);
    assert.equal(decoded(), 0);
  });

  it('come back as pages through the renderer\'s whole recovery sequence, and the scene settles (#11525)', async () => {
    // device-recovery.ts: prepare (pages queued again), discard, teardown and init turn the quantized pipelines
    // off, prepare again, pipelines back on, restore, prepare once more. Sent to the bucket queue while the
    // pipelines were off, the queued meshes became streaming fragments no stream finalized: the scene never
    // settled after a device loss once a page outlived the load (lane L5 GPU qualification).
    const lost = fakeGpu(), scene = await newScene();
    upload(scene, lost, compactBatch(Array.from({ length: 6 }, (_, i) => ({ expressId: 320 + i, at: [i * 2, 0, 0] as [number, number, number], size: 1, color: i % 2 ? GREY : RED }))));
    scene.finalizeStreaming(lost.device, lost.pipeline);
    assert.equal(scene.prepareDeviceRecovery().ok, true);
    scene.discardGpuResourcesForRecovery();
    scene.setQuantizedBatches(false);
    scene.setQuantizedBatches(false);
    assert.equal(scene.prepareDeviceRecovery().ok, true);
    scene.setQuantizedBatches(true);
    const next = fakeGpu();
    scene.restoreGpuResourcesAfterRecovery(next.device, next.pipeline);
    assert.equal(scene.prepareDeviceRecovery().ok, true);
    flushAll(scene, next);
    assert.deepEqual(entitiesOf(pages(scene)), [320, 321, 322, 323, 324, 325]);
    assert.equal(buckets(scene).length, 0);
    assert.equal(scene.hasStreamingFragments(), false, 'nothing is left for a finalize that never comes');
    assert.equal(decoded(), 0);
  });

  it('decode queued meshes at the next drain, into buckets, when the quantized pipelines stay off (#11525)', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    scene.queueMeshes(compactBatch([{ expressId: 330, at: [0, 0, 0], size: 1, color: GREY }]));
    scene.setQuantizedBatches(false);
    assert.equal(scene.hasQueuedMeshes(), true, 'still queued, still compact');
    flushAll(scene, gpu);
    assert.equal(pages(scene).length, 0);
    assert.deepEqual(entitiesOf(buckets(scene)), [330]);
    assert.equal(scene.getMeshDataPieces(330)?.[0].compact, undefined);
    assert.equal(scene.hasStreamingFragments(), false, 'appended outside a stream: no fragment waits for a finalize');
  });

  it('recover as pages after a device loss even when a demotion was pending', async () => {
    const lost = fakeGpu(), scene = await newScene();
    upload(scene, lost, compactBatch([{ expressId: 101, at: [0, 0, 0], size: 1, color: GREY }]));
    scene.finalizeStreaming(lost.device, lost.pipeline);
    scene.canPartitionBatch(pages(scene)[0]); // asks for a demotion at the next flush
    scene.prepareDeviceRecovery();
    const next = fakeGpu();
    scene.flushPending(next.device, next.pipeline, 0);
    assert.deepEqual(entitiesOf(pages(scene)), [101], 'the request died with the pages it was about');
    assert.equal(decoded(), 0);
  });

  it('settle when a removal empties the queue a device recovery left owing its trim (#12875)', async () => {
    const lost = fakeGpu(), scene = await newScene();
    upload(scene, lost, compactBatch([{ expressId: 191, at: [0, 0, 0], size: 1, color: GREY }, { expressId: 192, at: [2, 0, 0], size: 1, color: GREY }]));
    scene.finalizeStreaming(lost.device, lost.pipeline);
    scene.prepareDeviceRecovery(); // both queued again, their trim owed to the drain that uploads them
    assert.equal(compactSettled(scene), false, 'an outstanding trim blocks a capture');
    scene['quantizedBatchesEnabled'] = false; // and the recovery's pipeline probe is still in flight
    scene.beginQuantizedProbe();
    scene.removeMeshesForEntity(191);
    scene.removeMeshesForEntity(192);
    assert.equal(scene.hasQueuedMeshes(), true, 'the owed trim asks the viewer for a flush');
    flushAll(scene, fakeGpu()); // as the viewer drains: while hasQueuedMeshes()
    assert.equal(scene.getBatchedMeshes().length, 0);
    assert.equal(compactSettled(scene), true, 'nothing is left to upload, so nothing is left to trim');
  });

  it('pay the owed trim at the next drain when the bucket half of an upload throws (#12875)', async () => {
    const lost = fakeGpu(), scene = await newScene();
    const meshes = compactBatch([{ expressId: 193, at: [0, 0, 0], size: 1, color: GREY }, { expressId: 194, at: [2, 0, 0], size: 1, color: RED }]);
    upload(scene, lost, meshes);
    scene.finalizeStreaming(lost.device, lost.pipeline);
    scene.prepareDeviceRecovery();
    meshes[1].indices = meshes[1].indices.slice(0, 3); // its geometry replaced in the queue: the drain sends it to buckets
    const next = fakeGpu();
    const device = next.device as unknown as { createBuffer: (descriptor: GPUBufferDescriptor) => unknown };
    const host = scene as unknown as { appendToBatches: (...args: unknown[]) => void };
    const append = host.appendToBatches, createBuffer = device.createBuffer;
    host.appendToBatches = (...args: unknown[]) => { // its bucket's GPU build fails, after the pages were written
      device.createBuffer = () => { throw new Error('out of GPU memory'); };
      try { append.apply(scene, args); } finally { device.createBuffer = createBuffer; }
    };
    assert.throws(() => scene.flushPending(next.device, next.pipeline, 0), /out of GPU memory/);
    host.appendToBatches = append;
    assert.equal(compactSettled(scene), false, 'the page is still owed its trim');
    assert.equal(scene.hasQueuedMeshes(), true, 'the owed trim asks the viewer for a flush');
    scene['quantizedBatchesEnabled'] = false; // it waits while a pipeline probe could still bring the pages back
    const probed = scene.beginQuantizedProbe();
    scene.flushPending(next.device, next.pipeline, 0);
    assert.equal(compactSettled(scene), false);
    scene.setQuantizedBatches(true);
    probed();

    flushAll(scene, next);
    assert.equal(compactSettled(scene), true);
    assert.equal(scene.hasStreamingFragments(), false, 'the page was trimmed');
    assert.deepEqual(entitiesOf(pages(scene)), [193]);
    scene.rebuildPendingBatches(next.device, next.pipeline);
    assert.deepEqual(entitiesOf(buckets(scene)), [194], 'the bucket work the throw left pending is kept');
  });

  for (const where of ['queued', 'paged']) it(`#14787 keeps both ${where} meshes when decoding the second fails`, async () => {
    const gpu = fakeGpu(), scene = await newScene();
    upload(scene, gpu, compactBatch([{ expressId: 110, at: [4, 0, 0], size: 1, color: GREY }]));
    scene.finalizeStreaming(gpu.device, gpu.pipeline);
    const meshes = compactBatch([111, 112].map((expressId, i) => ({ expressId, at: [2 * i, 0, 0], size: 1, color: GREY })));
    scene.queueMeshes(meshes);
    if (where === 'paged') flushAll(scene, gpu);
    const payload = meshes[1].compact!.payload;
    void meshes[0].positions; // the first shell already decoded
    const descriptor = Object.getOwnPropertyDescriptor(payload, 'records')!;
    Object.defineProperty(payload, 'records', { get() { throw new RangeError('decode'); }, configurable: true });
    const moves = new Map<number, [number, number, number]>([[111, [7, 0, 0]], [112, [7, 0, 0]]]);
    assert.throws(() => scene.translateMeshesForEntities(moves), /decode/);
    Object.defineProperty(payload, 'records', descriptor);
    if (where === 'paged') for (const id of moves.keys()) assert.equal(scene.getMeshDataPieceList(id)?.length, 1);
    assert.equal(scene.translateMeshesForEntities(moves), 2);
    scene.rebuildPendingBatches(gpu.device, gpu.pipeline);
    for (const [id, x] of [[111, 7], [112, 9]]) {
      assert.equal(scene.getMeshDataPieceList(id)?.length, 1);
      assert.equal(scene.getEntityBoundingBox(id)?.min.x, x);
    }
    assert.deepEqual(entitiesOf(pages(scene)), [110]);
    assert.deepEqual(entitiesOf(buckets(scene)), [111, 112]);
  });

  it('#14787 a partial bucket append leaves one registration per paged piece on retry', async t => {
    const gpu = fakeGpu(), scene = await newScene();
    upload(scene, gpu, compactBatch([111, 112].map((expressId, i) => ({ expressId, at: [2 * i, 0, 0], size: 1, color: GREY }))));
    scene.finalizeStreaming(gpu.device, gpu.pipeline);
    const route = scene.resolveActiveBucket.bind(scene);
    const fail = t.mock.method(scene, 'resolveActiveBucket', (...args: Parameters<typeof route>) => {
      if (args[1].expressId === 112) throw new RangeError('routing');
      return route(...args);
    });
    const moves = new Map<number, [number, number, number]>([[111, [7, 0, 0]], [112, [7, 0, 0]]]);
    assert.throws(() => scene.translateMeshesForEntities(moves), /routing/);
    fail.mock.restore();
    for (const id of moves.keys()) assert.equal(scene.getMeshDataPieceList(id)?.length, 1);
    assert.equal(scene.translateMeshesForEntities(moves), 2);
    scene.rebuildPendingBatches(gpu.device, gpu.pipeline);
    assert.equal(scene.getEntityBoundingBox(111)?.min.x, 7);
    assert.deepEqual([...scene.buckets.values()].flatMap(b => b.meshData.map(m => m.expressId)).sort(), [111, 112]);
  });

  it('#14787 retries page index retirement without appending the same mesh twice', async (t) => {
    const gpu = fakeGpu(), scene = await newScene();
    upload(scene, gpu, compactBatch([
      { expressId: 111, at: [0, 0, 0], size: 1, color: GREY },
      { expressId: 112, at: [2, 0, 0], size: 1, color: GREY },
    ]));
    scene.finalizeStreaming(gpu.device, gpu.pipeline);
    const buffer = pages(scene)[0].indexBuffer;
    const write = gpu.device.queue.writeBuffer.bind(gpu.device.queue);
    const fail = t.mock.method(gpu.device.queue, 'writeBuffer', (...args: Parameters<GPUQueue['writeBuffer']>) => {
      if (args[0] === buffer) throw new RangeError('retire');
      write(...args);
    });
    assert.throws(() => scene.translateMeshesForEntity(111, [7, 0, 0]), /retire/);
    fail.mock.restore();
    assert.ok(scene.translateMeshesForEntity(111, [7, 0, 0]));
    assert.equal(scene.getMeshDataPieceList(111)?.length, 1);
    assert.equal(scene.getEntityBoundingBox(111)?.min.x, 7);
    assert.ok(bytesOf(buffer).subarray(0, 72).every(byte => byte === 0), 'old triangles no longer draw');
    assert.ok(bytesOf(buffer).subarray(72).some(byte => byte !== 0), 'the neighbour still draws');
  });

  it('keep drawing from pages when the bucket path refuses the meshes', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    upload(scene, gpu, compactBatch([
      { expressId: 111, at: [0, 0, 0], size: 1, color: GREY },
      { expressId: 112, at: [2, 0, 0], size: 1, color: GREY },
    ]));
    scene.finalizeStreaming(gpu.device, gpu.pipeline);
    const [page] = pages(scene);
    // The append validates before it changes anything; a refusal there leaves the scene as it was.
    const host = scene as unknown as { appendToBatches: (...args: unknown[]) => void };
    const append = host.appendToBatches;
    host.appendToBatches = () => { throw new Error('no topology-safe frame'); };
    assert.throws(() => scene.demoteCompact(), /no topology-safe frame/);
    host.appendToBatches = append;

    // Identity as a boolean: a failing comparison of page objects would print their whole buffers.
    assert.equal(pages(scene).length === 1 && pages(scene)[0] === page, true, 'the page is still in the draw list');
    assert.equal(isDestroyed(page.vertexBuffer), false);
    assert.equal(scene.getMeshDataPieces(111)?.length, 1, 'registered once, not dropped and not doubled');
    // A later attempt completes the move.
    assert.equal(scene.demoteCompact(), true);
    scene.rebuildPendingBatches(gpu.device, gpu.pipeline);
    assert.equal(pages(scene).length, 0);
    assert.deepEqual(entitiesOf(buckets(scene)), [111, 112]);
    assert.equal(scene.getMeshDataPieces(111)?.length, 1);
  });

  it('leave the meshes to their buckets when only the GPU build of those fails', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    upload(scene, gpu, compactBatch([{ expressId: 115, at: [0, 0, 0], size: 1, color: GREY }]));
    scene.finalizeStreaming(gpu.device, gpu.pipeline);
    const device = gpu.device as unknown as { createBuffer: (descriptor: GPUBufferDescriptor) => unknown };
    const createBuffer = device.createBuffer;
    device.createBuffer = () => { throw new Error('out of GPU memory'); };
    assert.throws(() => scene.demoteCompact(), /out of GPU memory/);
    device.createBuffer = createBuffer;

    // The bucket owns the mesh, as it would any mesh whose batch failed to build: one registration, no page.
    assert.equal(pages(scene).length, 0);
    assert.equal(scene.getMeshDataPieces(115)?.length, 1);
    scene.rebuildPendingBatches(gpu.device, gpu.pipeline);
    assert.deepEqual(entitiesOf(buckets(scene)), [115]);
    assert.equal(buckets(scene).reduce((n, batch) => n + batch.indexCount, 0), 36);
  });

  it('send a queued mesh that stopped being compact to the bucket path', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    const meshes = compactBatch([
      { expressId: 121, at: [0, 0, 0], size: 1, color: GREY },
      { expressId: 122, at: [2, 0, 0], size: 1, color: GREY },
    ]);
    scene.queueMeshes(meshes);
    meshes[1].indices = meshes[1].indices.slice(0, 3); // something replaced its geometry before the upload
    flushAll(scene, gpu);
    assert.deepEqual(entitiesOf(pages(scene)), [121]);
    assert.deepEqual(entitiesOf(buckets(scene)), [122]);
    assert.equal(buckets(scene).reduce((n, batch) => n + batch.indexCount, 0), 3, 'drawn with the geometry it now holds');
  });

  it('take the bucket path when appended directly, with bounds that follow their placement', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    const meshes = compactBatch([{ expressId: 131, at: [0, 0, 0], size: 1, color: GREY }]);
    scene.appendToBatches(meshes, gpu.device, gpu.pipeline);
    assert.equal(pages(scene).length, 0);
    assert.equal(meshes[0].compact, undefined);
    scene.setModelTranslation(0, [5, 0, 0]);
    scene.rebuildPendingBatches(gpu.device, gpu.pipeline);
    assert.deepEqual(scene.getEntityBoundingBox(131), { min: { x: 5, y: 0, z: 0 }, max: { x: 6, y: 1, z: 1 } });
  });

  it('take the bucket path when their origin was rewritten after the worker encoded them', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    const meshes = compactBatch([
      { expressId: 151, at: [0, 0, 0], size: 1, color: GREY },
      { expressId: 152, at: [2, 0, 0], size: 1, color: GREY },
    ]);
    meshes[1].origin = [10, 0, 0]; // moved through its origin: the records still say where it was
    upload(scene, gpu, meshes);
    assert.deepEqual(entitiesOf(pages(scene)), [151]);
    assert.deepEqual(entitiesOf(buckets(scene)), [152]);
    assert.equal(scene.getEntityBoundingBox(152)!.min.x, 12);
  });

  it('judge a queued mesh again at upload: one re-homed in the queue takes the bucket path', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    const meshes = compactBatch([
      { expressId: 181, at: [0, 0, 0], size: 1, color: GREY },
      { expressId: 182, at: [2, 0, 0], size: 1, color: GREY },
    ]);
    scene.queueMeshes(meshes);
    meshes[1].expressId = 183; // its records still carry id 182
    flushAll(scene, gpu);
    assert.deepEqual(entitiesOf(pages(scene)), [181]);
    assert.deepEqual(entitiesOf(buckets(scene)), [183]);
  });

  it('stay paged when the viewer re-sends an unchanged placement during a reopen of the model (#11874)', async () => {
    // A same-page reopen: the scene keeps the device the first load drained with, and the viewer's placement
    // sync sends every model's (unchanged) translation and heading again on each geometry update. Each call
    // used to decode the model's queued and paged meshes into buckets, and the stream end then moved every
    // group sharing those buckets (TFS reopened with 0 of 47 pages, 14.0 -> 51.1 MiB on the GPU).
    const gpu = fakeGpu(), scene = await newScene();
    const boxes = (first: number): Box[] => Array.from({ length: 6 }, (_, i) => ({ expressId: first + i, at: [i * 2, 0, 0], size: 1, color: i % 2 ? RED : GREY }));
    const load = (first: number) => {
      const [head, tail] = [compactBatch(boxes(first)), compactBatch(boxes(first + 100))];
      scene.queueMeshes(head);
      scene.setModelTranslation(0, [0, 0, 0]);
      scene.setModelRotation(0, 0, [0, 0, 0]);
      scene.flushPending(gpu.device, gpu.pipeline, 0); // the first batch draws from pages
      scene.queueMeshes(tail);
      scene.setModelTranslation(0, [0, 0, 0]); // queued and paged meshes both
      scene.setModelRotation(0, 0, [0, 0, 0]);
      settle(scene, gpu);
      return { pages: pages(scene).length, buckets: buckets(scene).length, stats: pagedAndDecodes(scene) };
    };
    const first = load(171);
    assert.deepEqual(first, { pages: 2, buckets: 0, stats: { paged: 12, decodes: {} } }); // a page per colour
    scene.clear();
    assert.deepEqual(load(171), first, 'the reopen ends as the first load did');
    assert.equal(decoded(), 0, 'no mesh decoded');
    assert.throws(() => scene.setModelTranslation(0, [Number.NaN, 0, 0]));
    assert.throws(() => scene.setModelRotation(0, Number.NaN, [0, 0, 0]));
    assert.equal(pages(scene).length, 2, 'a refused placement moves no page either');
    scene.setModelRotation(0, 0.5, [0, 0, 0]); // a real turn takes the model to buckets
    scene.rebuildPendingBatches(gpu.device, gpu.pipeline);
    assert.equal(pages(scene).length, 0);
  });

  it('move to buckets when an unchanged model is then moved (#11874)', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    upload(scene, gpu, compactBatch([{ expressId: 191, at: [0, 0, 0], size: 1, color: GREY }]));
    settle(scene, gpu);
    scene.setModelTranslation(0, [0, 0, 0]);
    assert.equal(pages(scene).length, 1);
    scene.setModelTranslation(0, [10, 0, 0]); // a real move still takes the model to buckets
    scene.rebuildPendingBatches(gpu.device, gpu.pipeline);
    assert.equal(pages(scene).length, 0);
  });

  it('are ordinary meshes when appended again after the flat geometry was cleared', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    const meshes = compactBatch([{ expressId: 161, at: [0, 0, 0], size: 1, color: GREY }]);
    upload(scene, gpu, meshes);
    scene.clearFlatGeometry();
    scene.appendToBatches(meshes, gpu.device, gpu.pipeline);
    assert.equal(pages(scene).length, 0);
    assert.equal(scene.getMeshDataPieces(161)!.some((piece) => piece.compact), false, 'the placed copy made at page time is decoded too');
  });

  it('queue every mesh again when an upload dies part-way', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    upload(scene, gpu, compactBatch([{ expressId: 171, at: [0, 0, 0], size: 1, color: GREY }]));
    scene.queueMeshes(compactBatch([{ expressId: 172, at: [2, 0, 0], size: 1, color: RED }]));
    const write = gpu.device.queue.writeBuffer;
    gpu.device.queue.writeBuffer = () => { throw new Error('device lost'); };
    assert.throws(() => scene.flushPending(gpu.device, gpu.pipeline, 0), /device lost/);
    assert.equal(pages(scene).length, 0, 'no half-written page is drawn');
    assert.equal(scene.getMeshDataPieces(171), undefined);
    gpu.device.queue.writeBuffer = write;
    flushAll(scene, gpu);
    assert.deepEqual(entitiesOf(pages(scene)).sort(), [171, 172]);
    assert.equal(scene.getMeshDataPieces(171)?.length, 1);
    assert.equal(decoded(), 0);
  });

  it('count a decode once when an upload dies part-way and the queue is drained again (#12073)', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    const meshes = compactBatch([{ expressId: 181, at: [0, 0, 0], size: 1, color: GREY }, { expressId: 182, at: [2, 0, 0], size: 1, color: RED }]); // separate buckets: no shared group
    scene.queueMeshes(meshes);
    meshes[1].origin = [1, 0, 0]; // moved after it was queued: the drain decodes it
    const write = gpu.device.queue.writeBuffer;
    gpu.device.queue.writeBuffer = () => { throw new Error('device lost'); };
    assert.throws(() => scene.flushPending(gpu.device, gpu.pipeline, 0), /device lost/);
    gpu.device.queue.writeBuffer = write;
    flushAll(scene, gpu);
    assert.deepEqual(pagedAndDecodes(scene), { paged: 1, decodes: { moved: 1 } }, 'the retried drain does not count the moved mesh a second time');
  });

  it('draw in the frame the bucket path gives the same meshes, at bit-identical local positions (#11907)', async () => {
    // The f32 path draws a model in its shared frame (`Scene.sharedFrame`); pages used to
    // draw in a store origin of their own, and `(local + high) + low` (relative-to-eye.wgsl.ts) then rounds
    // the same lattice node differently: sliver normals, section cuts and depth near-ties differ.
    const boxes: Box[] = [{ expressId: 151, at: [3.3, 0.25, -1.5], size: 1, color: GREY }, { expressId: 152, at: [9, 0, 0], size: 2, color: GREY }];
    const gpu = fakeGpu(), paged = await newScene(), f32 = await newScene();
    upload(paged, gpu, compactBatch(boxes));
    upload(f32, gpu, f32Boxes(boxes));
    const [page] = pages(paged), [bucket] = buckets(f32);
    assert.equal(pages(paged).length, 1);
    assert.ok(bucket.quantized, 'the f32 meshes draw from a quantized bucket batch');
    assert.deepEqual(page.origin, bucket.origin);
    assert.deepEqual(localPositions(page, 16), localPositions(bucket, 16));
  });

  it('give a later f32 mesh of a compact stream the frame the bucket path gives it (#11907)', async () => {
    const boxes: Box[] = [{ expressId: 153, at: [5.7, 1, 2], size: 1, color: GREY }, { expressId: 154, at: [20, 0, 0], size: 1, color: RED }];
    const gpu = fakeGpu(), paged = await newScene(), f32 = await newScene();
    upload(paged, gpu, [compactBatch([boxes[0]])[0], ...f32Boxes([boxes[1]])]);
    upload(f32, gpu, f32Boxes(boxes));
    const red = (scene: Scene) => buckets(scene).find((batch) => batch.color === RED)!;
    assert.deepEqual(pages(paged)[0].origin, red(f32).origin);
    assert.deepEqual(red(paged).origin, red(f32).origin);
    assert.deepEqual(localPositions(red(paged), 8), localPositions(red(f32), 8));
  });

  it('share the f32 path\'s frame when a model\'s first queued batch holds only f32 meshes (#11907)', async () => {
    // The encoder refuses what the 1 mm lattice cannot hold, so a model's first worker batch can be all f32: it
    // waits in the queue while the next batch, with compact meshes, is taken. Pages and buckets share the f32 path's frame.
    const first: Box = { expressId: 157, at: [44.4, 3, -9], size: 1, color: RED }, later: Box = { expressId: 158, at: [2.2, 0, 0], size: 1, color: GREY };
    const gpu = fakeGpu(), paged = await newScene(), f32 = await newScene();
    paged.queueMeshes(f32Boxes([first]));
    paged.queueMeshes(compactBatch([later]));
    flushAll(paged, gpu);
    upload(f32, gpu, f32Boxes([first, later]));
    const red = (scene: Scene) => buckets(scene).find((batch) => batch.color === RED)!;
    assert.deepEqual(pages(paged)[0].origin, red(f32).origin);
    assert.deepEqual(red(paged).origin, red(f32).origin);
  });

  it('give a far f32 mesh after near pages the frame those pages draw in (#11907)', async () => {
    // The first page records the model's own frame; a bucket batch of a mesh past MODEL_FRAME_REACH would
    // otherwise frame itself at its own centre while the pages stay at (0, 0, 0).
    const gpu = fakeGpu(), scene = await newScene();
    upload(scene, gpu, compactBatch([{ expressId: 174, at: [3, 0, 0], size: 1, color: GREY }]));
    upload(scene, gpu, f32Boxes([{ expressId: 175, at: [3000, 0, 0], size: 1, color: RED }]));
    assert.deepEqual(pages(scene)[0].origin, [0, 0, 0]);
    assert.deepEqual(buckets(scene).map((batch) => batch.origin), [[0, 0, 0]]);
  });

  it('keep the frame a federated model\'s pages recorded when another model rebuilds its buckets (#11907)', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    const paged = compactBatch([{ expressId: 176, at: [7, 0, 0], size: 1, color: GREY }]);
    paged[0].modelIndex = 1;
    upload(scene, gpu, paged);
    const frames = (scene as unknown as { sharedFrameOrigins: Map<number, number[]> }).sharedFrameOrigins;
    assert.deepEqual(frames.get(1), [0, 0, 0], 'recorded by its first page');
    scene.appendToBatches(f32Boxes([{ expressId: 177, at: [0, 0, 0], size: 1, color: RED }]), gpu.device, gpu.pipeline); // rebuilds model 0
    assert.deepEqual(frames.get(1), [0, 0, 0], 'model 1 has no bucket, but its pages draw in this frame');
  });

  it('give a highlight copy of a paged piece the page frame', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    upload(scene, gpu, compactBatch([{ expressId: 141, at: [3, 0, 0], size: 1, color: GREY }]));
    const [page] = pages(scene);
    const piece = scene.getMeshDataPieces(141)![0];
    assert.deepEqual(scene.getIndividualMeshFrame(piece), { sharedOrigin: page.origin, quantized: true });
  });

  it('are dropped with the rest of the flat geometry', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    upload(scene, gpu, compactBatch([{ expressId: 41, at: [0, 0, 0], size: 1, color: GREY }]));
    const [page] = pages(scene);
    scene.clear();
    assert.equal(scene.getBatchedMeshes().length, 0);
    assert.equal(isDestroyed(page.vertexBuffer), true);
    assert.equal(scene.hasStreamingFragments(), false);
    assert.equal(scene.demoteCompact(), false);
  });

  it('wait queued, still compact, while the quantized pipeline probe is in flight, then draw from pages', async () => {
    // The viewer probes the quantized pipelines asynchronously when the renderer starts; a load that
    // raced the probe used to decode whatever arrived first to buckets for good (lane L9: FZK always
    // ended with 0 pages, advanced_model with 0 or 59-90 between loads of one build).
    const gpu = fakeGpu(), scene = new Scene();
    await loadCompactPages();
    const settle = scene.beginQuantizedProbe();
    assert.equal(scene.quantizedBatchesPending, true);
    const meshes = compactBatch([{ expressId: 401, at: [0, 0, 0], size: 1, color: GREY }, { expressId: 402, at: [2, 0, 0], size: 1, color: RED }]);
    scene.queueMeshes(meshes);
    for (let i = 0; i < 3; i++) scene.flushPending(gpu.device, gpu.pipeline, 0);
    scene.finalizeStreaming(gpu.device, gpu.pipeline); // a stream that ends before the probe does
    assert.equal(scene.getBatchedMeshes().length, 0, 'nothing drawn yet');
    assert.equal(scene.hasQueuedMeshes(), true);
    assert.ok(meshes.every((mesh) => mesh.compact), 'still compact');
    assert.equal(decoded(), 0);

    scene.setQuantizedBatches(true); // the probe's outcome is applied before its hold is released
    settle();
    settle(); // a second call is a no-op
    assert.equal(scene.quantizedBatchesPending, false);
    flushAll(scene, gpu);
    assert.deepEqual(entitiesOf(pages(scene)), [401, 402]);
    assert.equal(buckets(scene).length, 0);
    assert.equal(pages(scene)[0].vertexBuffer.size, 8 * 12, 'trimmed at the drain that filled it: its stream had ended');
    assert.equal(scene.hasStreamingFragments(), false);
    assert.equal(decoded(), 0);
    assert.deepEqual(pagedAndDecodes(scene), { paged: 2, decodes: {} });
  });

  it('keep a pick in flight when they only move to buckets, and void it when one is removed (#15593)', async () => {
    const gpu = fakeGpu();
    const paged = async () => {
      const scene = await newScene();
      upload(scene, gpu, compactBatch([{ expressId: 1, at: [0, 0, 0], size: 1, color: GREY }, { expressId: 2, at: [3, 0, 0], size: 1, color: GREY }]));
      assert.deepEqual(entitiesOf(pages(scene)), [1, 2], 'setup: both draw from pages');
      return { scene, identity: scene.getPickIdentityRevision(), geometry: scene.getPickGeometryRevision() };
    };
    const moved = await paged();
    assert.equal(moved.scene.demoteCompact(), true);
    assert.deepEqual(entitiesOf(buckets(moved.scene)), [1, 2]);
    assert.ok(moved.scene.getPickGeometryRevision() > moved.geometry, 'cached picks are still rebuilt');
    assert.equal(moved.scene.getPickIdentityRevision(), moved.identity, 'the same elements, in other buffers');

    const removed = await paged();
    removed.scene.removeMeshesForEntities([1]);
    assert.ok(removed.scene.getPickIdentityRevision() > removed.identity);
  });

  it('decode the waiting queue to buckets when the probe finds no quantized pipelines', async () => {
    const gpu = fakeGpu(), scene = new Scene();
    await loadCompactPages();
    const settle = scene.beginQuantizedProbe();
    scene.queueMeshes(compactBatch([{ expressId: 411, at: [0, 0, 0], size: 1, color: GREY }]));
    scene.flushPending(gpu.device, gpu.pipeline, 0);
    scene.finalizeStreaming(gpu.device, gpu.pipeline);
    assert.equal(scene.getBatchedMeshes().length, 0);
    settle(); // the probe failed: the pipelines stay off
    flushAll(scene, gpu);
    assert.deepEqual(entitiesOf(buckets(scene)), [411]);
    assert.equal(pages(scene).length, 0);
    assert.deepEqual(pagedAndDecodes(scene), { paged: 0, decodes: { pipelines: 1 } });
  });

  it('count why each mesh a load sends to buckets was decoded', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    const meshes = compactBatch([
      { expressId: 421, at: [0, 0, 0], size: 1, color: GREY },
      { expressId: 422, at: [2, 0, 0], size: 1, color: GREY },
      { expressId: 423, at: [4, 0, 0], size: 1, color: GREY },
    ]);
    meshes[1].color = RED; // recoloured after encoding: its records carry the old colour salt
    meshes[2].origin = [1, 0, 0]; // moved after encoding
    upload(scene, gpu, meshes);
    assert.deepEqual(entitiesOf(pages(scene)), [421]);
    assert.deepEqual(pagedAndDecodes(scene), { paged: 1, decodes: { lane: 1, moved: 1 } });
    scene.clear();
    assert.deepEqual(pagedAndDecodes(scene), { paged: 0, decodes: {} });
  });

  it('land on the lattice nodes the bucket path draws the same mesh on, whatever the mesh frame', async () => {
    // The bucket path quantizes onto 2^-10 nodes relative to its batch frame origin; compact records
    // hold absolute nodes. With the frame at an arbitrary point (the first mesh's box centre) the two
    // put a vertex up to a step apart, so the flag moved every edge and flipped near-coplanar faces
    // (lane L9: pixel gate 0.12-7.4% on every model). The frame now snaps to the 2^-9 lattice.
    const box: Box = { expressId: 431, at: [5.1234, 2.71828, -3.14159], size: 1.0007, color: GREY };
    const origin: [number, number, number] = [5, 2, -3];
    const positions = new Float32Array(24), normals = new Float32Array(24);
    for (let corner = 0; corner < 8; corner++) {
      for (let axis = 0; axis < 3; axis++) {
        positions[corner * 3 + axis] = boxCorner(box, corner, axis) - origin[axis];
        normals[corner * 3 + axis] = ((corner >> axis) & 1) * 2 - 1;
      }
    }
    const flat: MeshData = { expressId: 431, modelIndex: 0, color: GREY, origin, positions, normals, indices: new Uint32Array(BOX_TRIANGLES) };
    // Each batch's eight vertices as absolute lattice node indices (world * 1024), sorted.
    const nodes = (batch: BatchedMesh): string[] => {
      const view = new DataView(bytesOf(batch.vertexBuffer).buffer);
      const out: string[] = [];
      for (let v = 0; v < 8; v++) {
        out.push([0, 1, 2].map((axis) => {
          const world = batch.origin![axis] + batch.quantized!.min[axis] + view.getUint16(v * 12 + axis * 2, true) * batch.quantized!.step;
          assert.ok(Number.isInteger(world * 1024), `axis ${axis}: ${world} is a lattice node`);
          return world * 1024;
        }).join());
      }
      return [...new Set(out)].sort();
    };
    const gpuOff = fakeGpu(), off = await newScene();
    upload(off, gpuOff, [flat]);
    off.finalizeStreaming(gpuOff.device, gpuOff.pipeline);
    const [bucket] = buckets(off);
    assert.ok(bucket.quantized, 'the bucket batch is quantized');
    const gpuOn = fakeGpu(), on = await newScene();
    upload(on, gpuOn, compactBatch([box]));
    const [page] = pages(on);
    assert.deepEqual(nodes(bucket), nodes(page));
  });

  it('mix with f32 meshes of the same batch', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    const flat: MeshData = {
      expressId: 52, modelIndex: 0, color: GREY,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]),
    };
    upload(scene, gpu, [...compactBatch([{ expressId: 51, at: [0, 0, 0], size: 1, color: GREY }]), flat]);
    assert.deepEqual(entitiesOf(pages(scene)), [51]);
    assert.deepEqual(entitiesOf(buckets(scene)), [52]);
    assert.equal(decoded(), 0);
  });
});

/**
 * 40 small boxes (smaller than a LOD cell: they collapse) and 20 large ones along x. One colour, so the
 * bucket path files them in one bucket per 32 m chunk cell; a box's id is `firstId + index`.
 */
function lodBoxes(firstId: number, x0: number, length: number, color: Rgba = GREY): Box[] {
  return Array.from({ length: 60 }, (_, i) => ({
    expressId: firstId + i, at: [x0 + (i * length) / 60, (i % 3) * 0.25, 0] as [number, number, number], size: i % 3 === 0 ? 2 : 0.1, color,
  }));
}

/** A scene that builds LOD1 with 32 m chunk cells: pages when `compact`, the bucket path (f32 meshes) otherwise. */
async function lodScene(compact: boolean): Promise<Scene> {
  const scene = compact ? await newScene() : new Scene();
  scene.setQuantizedBatches(true);
  scene.setSpatialChunking({ cellSize: 32 });
  scene.setLodBuildsEnabled(true);
  return scene;
}

/** The world positions (in lattice steps) of the non-empty triangles of `indices` over a quantized batch's records. */
function triangles(batch: BatchedMesh, indices: ArrayLike<number>, from = 0, to = indices.length, vertices = batch.vertexBuffer, withNormals = false): string[] {
  const view = new DataView(bytesOf(vertices).buffer), q = batch.quantized!;
  const out: string[] = [];
  for (let t = from; t < to; t += 3) {
    const corners = [indices[t], indices[t + 1], indices[t + 2]];
    if (corners[0] === corners[1] || corners[1] === corners[2] || corners[0] === corners[2]) continue;
    out.push(corners.map((v) => [0, 1, 2].map((axis) => Math.round((batch.origin![axis] + q.min[axis] + view.getUint16(v * 12 + axis * 2, true) * q.step) * 1024)).join(' ')
      + (withNormals ? ` n${view.getUint16(v * 12 + 6, true)}` : '')).sort().join('|'));
  }
  return out;
}

/** A box as the f32 load gets it: an unwelded soup, every corner with its face's normal, on the lattice nodes the fixture writes. */
function boxSoup(box: Box): MeshData {
  const node = (corner: number, axis: number): number => Math.round(boxCorner(box, corner, axis) * 1024) / 1024;
  const positions: number[] = [], normals: number[] = [];
  for (let t = 0; t < BOX_TRIANGLES.length; t += 3) {
    const [a, b, c] = [BOX_TRIANGLES[t], BOX_TRIANGLES[t + 1], BOX_TRIANGLES[t + 2]];
    const p = [a, b, c].map((corner) => [0, 1, 2].map((axis) => node(corner, axis)));
    const u = [0, 1, 2].map((k) => p[1][k] - p[0][k]), v = [0, 1, 2].map((k) => p[2][k] - p[0][k]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const length = Math.hypot(n[0], n[1], n[2]);
    for (const corner of p) { positions.push(...corner); normals.push(n[0] / length, n[1] / length, n[2] / length); }
  }
  return {
    expressId: box.expressId, modelIndex: 0, color: box.color,
    positions: new Float32Array(positions), normals: new Float32Array(normals), indices: Uint32Array.from(positions.slice(0, positions.length / 3), (_, i) => i),
  };
}

const u16 = (buffer: GPUBuffer): Uint16Array => new Uint16Array(bytesOf(buffer).buffer);

/** The same box within half a lattice step: rows carry the source box, the decoded f32 meshes of these fixtures its lattice nodes. */
function assertSameBox(a: BatchedMesh['bounds'], b: BatchedMesh['bounds'], message: string): void {
  for (const corner of ['min', 'max'] as const) {
    for (let axis = 0; axis < 3; axis++) assert.ok(Math.abs(a![corner][axis] - b![corner][axis]) <= 2 ** -11, `${message}: ${corner}[${axis}] ${a![corner][axis]} vs ${b![corner][axis]}`);
  }
}

/** A page's LOD1 triangles, over its parts. */
function pageLod1(page: BatchedMesh, withNormals = false): string[] {
  const lod1 = u16(page.lod1IndexBuffer!);
  return page.lodParts!.flatMap((part) => triangles(page, lod1, part.lod1Start, part.lod1Start + part.lod1Count, page.lod1VertexBuffer, withNormals));
}

/** End the stream and run the drains that build the pages' parts (a slice per drain, compact-lod.ts). */
function settle(scene: Scene, gpu: ReturnType<typeof fakeGpu>): void {
  scene.finalizeStreaming(gpu.device, gpu.pipeline);
  flushAll(scene, gpu);
}

describe('compact pages take the decisions of the bucket batches they stand in for', () => {
  for (const reverseNormals of [false, true]) it(`matches actual bucket LOD1 triangles and authored normals (reversed=${reverseNormals}, #11606)`, async () => {
    const boxes = [...lodBoxes(1000, 0, 28), ...lodBoxes(2000, 0, 28, RED)];
    const off = await lodScene(false), gpuOff = fakeGpu();
    upload(off, gpuOff, boxes.map(box => {
      const mesh = boxSoup(box);
      if (reverseNormals) mesh.normals = mesh.normals.map(n => -n);
      return mesh;
    }));
    settle(off, gpuOff);
    assert.equal(buckets(off).length, 2);

    const on = await lodScene(true), gpuOn = fakeGpu(), decodedOff = decoded();
    upload(on, gpuOn, compactBatch(boxes, 0, reverseNormals));
    settle(on, gpuOn);
    assert.equal(buckets(on).length, 0);
    assert.equal(decoded() - decodedOff, 0, 'built from the records: no mesh decoded');
    for (const color of [GREY, RED]) {
      const bucket = buckets(off).find((b) => b.color === color)!, page = pages(on).find((p) => p.color === color)!;
      assert.ok(bucket.lod1IndexBuffer && bucket.lod1IndexCount! < bucket.indexCount, 'the bucket batch has a LOD1 range');
      assert.equal(page.lodParts?.length, 1);
      const [part] = page.lodParts!;
      assertSameBox(part.bounds, bucket.bounds, 'the part decides on the bucket batch\'s box');
      assert.deepEqual({ start: part.lod0Start, count: part.lod0Count }, { start: 0, count: page.indexCount });
      const bucketLod1 = triangles(bucket, new Uint32Array(bytesOf(bucket.lod1IndexBuffer).buffer, 0, bucket.lod1IndexCount), 0, undefined, undefined, true).sort();
      assert.deepEqual(pageLod1(page, true).sort(), bucketLod1, 'the same triangles, each corner with the normal the bucket elects');
      // Full detail is every triangle of the page, as before.
      assert.equal(triangles(page, u16(page.indexBuffer)).length, 60 * 12);
    }
    assert.equal(on.getCompactStats()?.paged, 120);
  });

  it('take a bucket\'s decision once over every page that holds part of it, on the bucket\'s box', async () => {
    // Compact cells 0 ([-16, 16) m) and 1 ([16, 48) m) both hold boxes of chunk cell 0 ([0, 32) m); cell 1 also of chunk cell 1.
    const near = lodBoxes(1000, 0, 15), far = lodBoxes(2000, 17, 14), beyond = lodBoxes(3000, 33, 12);
    const on = await lodScene(true), gpu = fakeGpu();
    upload(on, gpu, [...compactBatch(near), ...compactBatch([...far, ...beyond], 1)]);
    settle(on, gpu);
    const [page0, page1] = pages(on);
    assert.equal(pages(on).length, 2);
    assert.equal(page0.lodParts?.length, 1);
    assert.equal(page1.lodParts?.length, 2, 'the second page holds parts of two buckets');
    assert.equal(page1.lodParts![0].bounds, page0.lodParts![0].bounds, 'one box for chunk cell 0, shared by both pages');
    assert.deepEqual(page0.lodParts![0].bounds.min, [0, 0, 0]);
    assert.ok(page0.lodParts![0].bounds.max[0] > 32, 'it reaches the far page\'s boxes of chunk cell 0');
    assert.deepEqual(page1.lodParts![1].bounds.min, [33, 0, 0]);
    // Each part's LOD0 range holds exactly its meshes' triangles, and the parts cover the page.
    assert.equal(page1.lodParts![0].lod0Count + page1.lodParts![1].lod0Count, page1.indexCount);
    assert.deepEqual(entitiesOf([page1]), entitiesOf([page1]).filter((id) => id >= 2000));

    const off = await lodScene(false), gpuOff = fakeGpu();
    upload(off, gpuOff, [...near, ...far, ...beyond].map(boxSoup));
    settle(off, gpuOff);
    const cell0 = buckets(off).find((b) => b.bounds!.min[0] === 0)!;
    assertSameBox(cell0.bounds, page0.lodParts![0].bounds, 'chunk cell 0');
    const bucketLod1 = triangles(cell0, new Uint32Array(bytesOf(cell0.lod1IndexBuffer!).buffer, 0, cell0.lod1IndexCount), 0, undefined, undefined, true).sort();
    const lod1Of = (page: BatchedMesh, part: number) => triangles(page, u16(page.lod1IndexBuffer!), page.lodParts![part].lod1Start, page.lodParts![part].lod1Start + page.lodParts![part].lod1Count, page.lod1VertexBuffer, true);
    assert.deepEqual([...lod1Of(page0, 0), ...lod1Of(page1, 0)].sort(), bucketLod1, 'per-page clustering: no entity spans the two pages here');
  });

  it('writes a page in the same order whatever order its meshes arrived in, as a see-through page blends with itself (#14934)', async () => {
    // Compact cell 1 holds boxes of chunk cells 0 and 1, so its page has two parts; entity 2001 has two boxes.
    const boxes = [...lodBoxes(2000, 17, 14), ...lodBoxes(3000, 33, 12), { expressId: 2001, at: [18, 3, 0] as [number, number, number], size: 0.1, color: GREY }];
    const drawn = async (order: readonly Box[]): Promise<string[]> => {
      const scene = await lodScene(true), gpu = fakeGpu();
      upload(scene, gpu, compactBatch(order, 1));
      settle(scene, gpu);
      const [page] = pages(scene);
      assert.equal(page.lodParts?.length, 2);
      return triangles(page, u16(page.indexBuffer));
    };
    const first = await drawn(boxes);
    assert.equal(first.length, boxes.length * 12);
    assert.deepEqual(await drawn([...boxes].reverse()), first);
  });

  it('move the meshes of a bucket that would stay exact f32 (#9068) to buckets at the end of the stream', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    // Row 1 is a sliver on level 11 (the fixture writes 1024 steps per metre; read on level 11, its 1-step-thick
    // box is 0.49 mm): level 10 collapses all of it, so its entity, and with it the bucket batch, stays f32.
    const exact = compactBatch([{ expressId: 1, at: [0, 0, 0], size: 1, color: GREY }, { expressId: 2, at: [3.001, 0.001, 0.001], size: 0.0007, color: GREY }]);
    // (odd level 11 nodes: each corner pair rounds onto one level 10 node)
    exact[1].compact!.payload.table[1 * 7 + 5] = 11;
    const other = compactBatch([{ expressId: 3, at: [0, 0, 0], size: 1, color: RED }]);
    upload(on, gpu, [...exact, ...other]);
    assert.deepEqual(entitiesOf(pages(on)), [1, 2, 3], 'paged while the model streams');
    settle(on, gpu);
    assert.deepEqual(entitiesOf(pages(on)), [3]);
    assert.deepEqual(entitiesOf(buckets(on)), [1, 2]);
    assert.equal(on.getCompactStats()?.decodes.exact, 2);
  });

  it('moves a mixed wall and thin plate to its exact bucket even when only the rim collapses (#11579, #11606)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    const [wall] = compactBatch([{ expressId: 1, at: [0, 0, 0], size: 1, color: GREY },
      { expressId: 1, at: [2, 0, 0], size: 1, color: GREY }]);
    const { payload } = wall.compact!;
    // One level-14 row with a thick wall and a disconnected two-step (122 µm) plate.
    payload.table.set([0, 0, 16, 0, 72, 14, 48]);
    const records = new DataView(payload.records.buffer);
    for (let corner = 0; corner < 8; corner++) records.setUint16((8 + corner) * 12 + 4, 16384 + ((corner >> 2) * 2), true);
    for (let index = 36; index < 72; index++) payload.indices[index] += 8;
    payload.bounds.set([0, 0, 0, 3 / 16, 1 / 16, 1 / 16]);
    upload(on, gpu, [wall]);
    assert.deepEqual(entitiesOf(pages(on)), [1]);
    settle(on, gpu);
    assert.deepEqual(entitiesOf(buckets(on)), [1]);
    assert.equal(buckets(on)[0].quantized, undefined);
  });

  it('keep a bucket paged whose finer-level entity loses no area on the bucket lattice (judged per entity, #11606)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    const meshes = compactBatch([{ expressId: 1, at: [0, 0, 0], size: 1, color: GREY }, { expressId: 2, at: [3, 0, 0], size: 1, color: GREY }]);
    meshes[1].compact!.payload.table[1 * 7 + 5] = 11; // read on level 11: a 0.5 m box, whole on the 1 mm lattice
    upload(on, gpu, meshes);
    settle(on, gpu);
    assert.deepEqual(entitiesOf(pages(on)), [1, 2]);
    assert.equal(on.getCompactStats()?.decodes.exact, undefined);
  });

  it('move a group to its bucket when the bucket holds f32 meshes of its own (#11606)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    const flat: MeshData = {
      expressId: 9, modelIndex: 0, color: GREY,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]),
    };
    upload(on, gpu, [...compactBatch([{ expressId: 1, at: [2, 0, 0], size: 1, color: GREY }, { expressId: 3, at: [2, 0, 0], size: 1, color: RED }]), flat]);
    settle(on, gpu);
    assert.deepEqual(entitiesOf(pages(on)), [3], 'the red group has a bucket of its own: paged');
    assert.deepEqual(entitiesOf(buckets(on)), [1, 9], 'one bucket batch, as the f32 load builds it');
    assert.equal(on.getCompactStats()?.decodes.shared, 1);
  });

  it('move a finalized group to its bucket when a later stream brings f32 meshes of that bucket (#11606)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    upload(on, gpu, compactBatch([{ expressId: 1, at: [2, 0, 0], size: 1, color: GREY }, { expressId: 3, at: [2, 0, 0], size: 1, color: RED }]));
    settle(on, gpu);
    assert.deepEqual(entitiesOf(pages(on)), [1, 3], 'both groups paged after the first stream');
    const flat: MeshData = {
      expressId: 9, modelIndex: 0, color: GREY,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]),
    };
    upload(on, gpu, [flat]); // a second stream: no page grows
    settle(on, gpu);
    assert.deepEqual(entitiesOf(pages(on)), [3], 'the grey group joins the bucket its new f32 mesh opened');
    assert.deepEqual(entitiesOf(buckets(on)), [1, 9]);
    assert.equal(buckets(on).length, 1, 'one bucket batch, as the f32 load builds it');
    assert.equal(on.getCompactStats()?.decodes.shared, 1);
  });

  it('judge f32 writes against trimmed pages when a removal empties the queue a settle left owing that judgment (#12875)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    upload(on, gpu, compactBatch([{ expressId: 1, at: [2, 0, 0], size: 1, color: GREY }, { expressId: 3, at: [2, 0, 0], size: 1, color: RED }]));
    settle(on, gpu);
    const flat: MeshData = {
      expressId: 9, modelIndex: 0, color: GREY,
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]),
    };
    on['quantizedBatchesEnabled'] = false; // a second stream that meets a pipeline probe
    const probed = on.beginQuantizedProbe();
    on.queueMeshes([flat, ...compactBatch([{ expressId: 5, at: [40, 0, 0], size: 1, color: GREY }])]);
    for (let i = 0; i < 3; i++) on.flushPending(gpu.device, gpu.pipeline, 0);
    on.finalizeStreaming(gpu.device, gpu.pipeline); // 5 still queued: the f32 write's judgment is owed
    on.removeMeshesForEntity(5);
    for (let i = 0; i < 3; i++) on.flushPending(gpu.device, gpu.pipeline, 0);
    assert.deepEqual(entitiesOf(pages(on)), [1, 3], 'nothing is judged while the probe could still bring the pipelines back');
    assert.equal(compactSettled(on), false);
    on.setQuantizedBatches(true);
    probed();
    flushAll(on, gpu);
    assert.equal(compactSettled(on), true);
    assert.deepEqual(entitiesOf(pages(on)), [3], 'the grey group joins the bucket its new f32 mesh opened');
    assert.deepEqual(entitiesOf(buckets(on)), [1, 9]);
  });

  it('keeps a refused shared group at LOD0 after an edit rebuilds its page (#11606)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    const boxes = lodBoxes(1000, 0, 28);
    upload(on, gpu, compactBatch(boxes));
    settle(on, gpu);
    assert.equal(pages(on)[0].lodParts?.[0].lod1, true);
    on.refusesBucketPath = mesh => mesh.expressId >= 1000;
    upload(on, gpu, [boxSoup({ ...boxes[0], expressId: 9 })]);
    settle(on, gpu);
    assert.equal(pages(on)[0].lodParts?.[0].lod1, false);
    on.removeMeshesForEntity(1000);
    flushAll(on, gpu);
    assert.equal(pages(on)[0].lodParts?.[0].lod1, false);
  });

  it('leave a group paged at a later stream end when only an edit wrote its bucket (#11606)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    upload(on, gpu, compactBatch([{ expressId: 1, at: [2, 0, 0], size: 1, color: GREY }, { expressId: 2, at: [4, 0, 0], size: 1, color: GREY }, { expressId: 3, at: [2, 0, 0], size: 1, color: RED }]));
    settle(on, gpu);
    assert.equal(on.translateMeshesForEntity(1, [0.25, 0, 0]), true); // an edit: entity 1 leaves its page for the bucket
    flushAll(on, gpu);
    assert.deepEqual(entitiesOf(pages(on)), [2, 3], 'the edit decodes no other mesh of its group');
    const flat: MeshData = {
      expressId: 9, modelIndex: 0, color: RED,
      positions: new Float32Array([200, 0, 0, 201, 0, 0, 200, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]),
    };
    upload(on, gpu, [flat]); // a later stream, into another bucket
    settle(on, gpu);
    assert.deepEqual(entitiesOf(pages(on)), [2, 3], 'its end decodes no group whose bucket it did not write');
    assert.equal(on.getCompactStats()?.decodes.shared ?? 0, 0);
  });

  it('come back after a device loss with every page an edit left, not judged afresh against the edit (#12073)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    upload(on, gpu, compactBatch([{ expressId: 1, at: [2, 0, 0], size: 1, color: GREY }, { expressId: 2, at: [4, 0, 0], size: 1, color: GREY }, { expressId: 3, at: [2, 0, 0], size: 1, color: RED }]));
    settle(on, gpu);
    assert.equal(on.translateMeshesForEntity(1, [0.25, 0, 0]), true); // an edit: entity 1 leaves its page for the bucket of its group
    flushAll(on, gpu);
    assert.deepEqual(entitiesOf(pages(on)), [2, 3]);
    on.prepareDeviceRecovery();
    const next = fakeGpu();
    flushAll(on, next);
    assert.deepEqual(entitiesOf(pages(on)), [2, 3], 'the edited bucket decodes no other mesh of its group on the new device');
    assert.deepEqual(entitiesOf(buckets(on)), [1]);
    assert.equal(on.getCompactStats()?.decodes.shared ?? 0, 0);
  });

  it('judge pages lost mid-stream afresh at their upload to the next device (#12073)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    const flat: MeshData = {
      expressId: 9, modelIndex: 0, color: GREY,
      positions: new Float32Array([2, 0, 0, 3, 0, 0, 2, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]),
    };
    upload(on, gpu, [...compactBatch([{ expressId: 1, at: [2, 0, 0], size: 1, color: GREY }, { expressId: 3, at: [2, 0, 0], size: 1, color: RED }]), flat]);
    on.prepareDeviceRecovery(); // before the stream end judged its groups
    const next = fakeGpu();
    settle(on, next);
    assert.deepEqual(entitiesOf(pages(on)), [3], 'the grey group still joins the bucket its f32 mesh opened');
    assert.equal(on.getCompactStats()?.decodes.shared, 1);
  });

  it('judge an all-compact stream lost before its end when that stream ends on the next device (#12073)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    on.setSpatialChunking(null); // 66 m apart: one bucket batch, wider than the u16 lattice range
    upload(on, gpu, [...compactBatch([{ expressId: 1, at: [-10, 0, 0], size: 1, color: GREY }]), ...compactBatch([{ expressId: 2, at: [55, 0, 0], size: 1, color: GREY }], 1)]);
    on.prepareDeviceRecovery(); // pages drawn, not yet judged: no fragment marks the stream
    const next = fakeGpu();
    settle(on, next);
    assert.equal(pages(on).length, 0, 'the stream end still moves the exact group');
    assert.equal(on.getCompactStats()?.decodes.exact, 2);
  });

  it('still restore the judged pages when the first upload to the next device dies part-way (#12073)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    upload(on, gpu, compactBatch([{ expressId: 1, at: [2, 0, 0], size: 1, color: GREY }, { expressId: 2, at: [4, 0, 0], size: 1, color: GREY }, { expressId: 3, at: [2, 0, 0], size: 1, color: RED }]));
    settle(on, gpu);
    assert.equal(on.translateMeshesForEntity(1, [0.25, 0, 0]), true);
    flushAll(on, gpu);
    on.prepareDeviceRecovery();
    const next = fakeGpu(), write = next.device.queue.writeBuffer;
    next.device.queue.writeBuffer = () => { throw new Error('device lost'); };
    assert.throws(() => on.flushPending(next.device, next.pipeline, 0), /device lost/);
    on.prepareDeviceRecovery();
    next.device.queue.writeBuffer = write;
    flushAll(on, next);
    assert.deepEqual(entitiesOf(pages(on)), [2, 3], 'the edited bucket decodes no other mesh of its group');
    assert.equal(on.getCompactStats()?.decodes.shared ?? 0, 0);
  });

  it('keep restoring when a stream end runs while the next device\'s pipeline probe is pending (#12073)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    upload(on, gpu, compactBatch([{ expressId: 1, at: [2, 0, 0], size: 1, color: GREY }, { expressId: 2, at: [4, 0, 0], size: 1, color: GREY }, { expressId: 3, at: [2, 0, 0], size: 1, color: RED }]));
    settle(on, gpu);
    assert.equal(on.translateMeshesForEntity(1, [0.25, 0, 0]), true);
    flushAll(on, gpu);
    on.prepareDeviceRecovery();
    on.setQuantizedBatches(false);
    const probe = on.beginQuantizedProbe(), next = fakeGpu();
    on.finalizeStreaming(next.device, next.pipeline); // e.g. a placement edit's finalize: the queue still waits
    on.setQuantizedBatches(true);
    probe();
    flushAll(on, next);
    assert.deepEqual(entitiesOf(pages(on)), [2, 3]);
    assert.equal(on.getCompactStats()?.decodes.shared ?? 0, 0);
  });

  it('judge a stream that arrives while a restore is owed (#12073)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    on.setSpatialChunking(null);
    upload(on, gpu, compactBatch([{ expressId: 7, at: [0, 5, 0], size: 1, color: RED }]));
    settle(on, gpu);
    on.prepareDeviceRecovery();
    const next = fakeGpu();
    // A second model's stream: 66 m apart, one bucket batch wider than the u16 lattice range.
    on.queueMeshes([...compactBatch([{ expressId: 1, at: [-10, 0, 0], size: 1, color: GREY }]), ...compactBatch([{ expressId: 2, at: [55, 0, 0], size: 1, color: GREY }], 1)]);
    settle(on, next);
    assert.deepEqual(entitiesOf(pages(on)), [7], 'the new exact group moves; the restored page stays');
    assert.equal(on.getCompactStats()?.decodes.exact, 2);
  });

  it('leave a group paged at the end of a stream an edit of it ran during (#11606)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    upload(on, gpu, compactBatch([{ expressId: 1, at: [2, 0, 0], size: 1, color: GREY }, { expressId: 2, at: [4, 0, 0], size: 1, color: GREY }, { expressId: 3, at: [2, 0, 0], size: 1, color: RED }]));
    settle(on, gpu);
    const flat: MeshData = {
      expressId: 9, modelIndex: 0, color: RED,
      positions: new Float32Array([200, 0, 0, 201, 0, 0, 200, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]),
    };
    upload(on, gpu, [flat]); // a later stream, into another bucket
    assert.equal(on.translateMeshesForEntity(1, [0.25, 0, 0]), true); // an edit while it streams: entity 1 joins it as a fragment
    settle(on, gpu);
    assert.deepEqual(entitiesOf(pages(on)), [2, 3], 'its end decodes no other mesh of the edited group');
  });

  it('leave the edited group paged when that stream\'s finalize rolls back and runs again (#11606)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    upload(on, gpu, compactBatch([{ expressId: 1, at: [2, 0, 0], size: 1, color: GREY }, { expressId: 2, at: [4, 0, 0], size: 1, color: GREY }, { expressId: 3, at: [2, 0, 0], size: 1, color: RED }]));
    settle(on, gpu);
    const flat: MeshData = {
      expressId: 9, modelIndex: 0, color: RED,
      positions: new Float32Array([200, 0, 0, 201, 0, 0, 200, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]),
    };
    upload(on, gpu, [flat]);
    assert.equal(on.translateMeshesForEntity(1, [0.25, 0, 0]), true);
    const rebuild = on['rebuildAndPublishBatches'];
    on['rebuildAndPublishBatches'] = () => { on['rebuildAndPublishBatches'] = rebuild; throw new Error('the rebuild failed'); };
    assert.throws(() => on.finalizeStreaming(gpu.device, gpu.pipeline), /the rebuild failed/);
    settle(on, gpu); // the retry: the rollback put the edit's bucket key back
    assert.deepEqual(entitiesOf(pages(on)), [2, 3], 'the retry decodes no other mesh of the edited group');
  });

  for (const same of [true, false]) it(`reconciles real stream arrivals across edit and finalize retry (same bucket=${same}, #11606)`, async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    upload(on, gpu, compactBatch([{ expressId: 1, at: [2, 0, 0], size: 1, color: GREY }, { expressId: 2, at: [4, 0, 0], size: 1, color: GREY }, { expressId: 3, at: [2, 0, 0], size: 1, color: RED }]));
    settle(on, gpu);
    const flat: MeshData = {
      expressId: 9, modelIndex: 0, color: same ? GREY : RED,
      positions: new Float32Array([2, 0, 0, 3, 0, 0, 2, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]),
    };
    upload(on, gpu, [flat]);
    assert.equal(on.translateMeshesForEntity(1, [0.25, 0, 0]), true);
    const rebuild = on['rebuildAndPublishBatches'];
    on['rebuildAndPublishBatches'] = () => { on['rebuildAndPublishBatches'] = rebuild; throw new Error('the rebuild failed'); };
    assert.throws(() => on.finalizeStreaming(gpu.device, gpu.pipeline), /the rebuild failed/);
    settle(on, gpu); // the retry: the rollback put the edit's bucket key back
    assert.deepEqual(entitiesOf(pages(on)), same ? [3] : [2], 'only the bucket receiving genuine f32 geometry reconciles');
  });

  it('keep a bucket paged whose mesh only outgrew its window (level 9)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    const meshes = compactBatch([{ expressId: 1, at: [0, 0, 0], size: 1, color: GREY }, { expressId: 2, at: [3, 0, 0], size: 1, color: GREY }]);
    meshes[1].compact!.payload.table[1 * 7 + 5] = 9;
    upload(on, gpu, meshes);
    settle(on, gpu);
    assert.deepEqual(entitiesOf(pages(on)), [1, 2]);
    assert.equal(on.getCompactStats()?.decodes.exact, undefined);
  });

  it('move the meshes of a bucket wider than the u16 lattice range to buckets', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    // 66 m apart on x, in two compact cells; with chunking off the bucket path files both in one batch.
    on.setSpatialChunking(null);
    upload(on, gpu, [...compactBatch([{ expressId: 1, at: [-10, 0, 0], size: 1, color: GREY }]), ...compactBatch([{ expressId: 2, at: [55, 0, 0], size: 1, color: GREY }], 1)]);
    settle(on, gpu);
    assert.equal(pages(on).length, 0);
    assert.equal(on.getCompactStats()?.decodes.exact, 2);
  });

  it('empty a retired entity\'s LOD1 triangles and keep every other range', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    upload(on, gpu, compactBatch(lodBoxes(1000, 0, 28)));
    settle(on, gpu);
    const [page] = pages(on);
    const before = pageLod1(page).length;
    // Box 1000 is large (it keeps LOD1 triangles); a removal retires it.
    assert.equal(on.removeMeshesForEntity(1000), true);
    assert.ok(page.lodParts, 'the page keeps its parts');
    assert.equal(pageLod1(page).length, before - 12, 'its 12 triangles are empty now');
    assert.equal(on.getCompactStats()?.paged, 59);
  });

  it('drop a page\'s parts when a mesh joins it, and build them again when that stream ends', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    upload(on, gpu, compactBatch(lodBoxes(1000, 0, 28)));
    settle(on, gpu);
    const [page] = pages(on);
    const lod1 = page.lod1IndexBuffer!;
    upload(on, gpu, compactBatch([{ expressId: 5000, at: [1, 1, 1], size: 3, color: GREY }]));
    assert.equal(pages(on).length, 1);
    assert.equal(page.lodParts, undefined, 'the parts no longer cover the page');
    assert.equal(page.lod1IndexBuffer, undefined);
    assert.equal(isDestroyed(lod1), true);
    settle(on, gpu);
    assert.equal(pages(on)[0].lodParts?.[0].lod0Count, page.indexCount, 'the next settle rebuilds them');
    assert.equal(triangles(page, u16(page.indexBuffer)).length, 61 * 12);
  });

  it('build the parts a page per drain, and report queued work until the last one is in', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    upload(on, gpu, [...compactBatch(lodBoxes(1000, 0, 15)), ...compactBatch(lodBoxes(2000, 17, 14), 1)]);
    on.finalizeStreaming(gpu.device, gpu.pipeline);
    assert.equal(on.hasQueuedMeshes(), true, 'the build is work the flush loop still has to do');
    assert.ok(pages(on).every((page) => page.lodParts === undefined), 'a page draws whole until its parts are installed');
    let drains = 0;
    for (; on.hasQueuedMeshes(); drains++) on.flushPending(gpu.device, gpu.pipeline, 0);
    assert.equal(drains, 5, 'two pages clustered, two installed, then the build ends: one step per drain at a zero budget');
    assert.ok(pages(on).every((page) => page.lodParts !== undefined));
  });

  it('drop a group\'s LOD1 when a retire takes it below the bucket\'s triangle minimum (#11606)', async () => {
    // 42 boxes, 504 triangles: one group just over LOD_MIN_TRIANGLES (500).
    const on = await lodScene(true), gpu = fakeGpu();
    upload(on, gpu, compactBatch(lodBoxes(1000, 0, 28).slice(0, 42)));
    settle(on, gpu);
    assert.deepEqual(pages(on)[0].lodParts?.map((part) => part.lod1), [true]);
    assert.equal(on.removeMeshesForEntity(1000), true); // 492 triangles left
    flushAll(on, gpu);
    assert.deepEqual(pages(on)[0].lodParts?.map((part) => part.lod1), [false], 'as the bucket rebuilt with 492 triangles draws LOD0');
  });

  it('count a written mesh for its group, and give that group no LOD1 on any page (#11606)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    const near = compactBatch(lodBoxes(1000, 0, 15));
    upload(on, gpu, [...near, ...compactBatch(lodBoxes(2000, 17, 13), 1)]);
    settle(on, gpu);
    const far = pages(on).find((page) => page.expressIds.includes(2000))!;
    assert.deepEqual(far.lodParts?.map((part) => part.lod1), [true]);
    near[0].positions = new Float32Array([-5, 0, 0, -4, 0, 0, -5, 1, 0]); // written: still drawn from its page, no records any more
    near[0].indices = new Uint32Array([0, 1, 2]);
    assert.equal(on.removeMeshesForEntity(2001), true); // an edit: the group's pages are built again
    flushAll(on, gpu);
    assert.deepEqual(far.lodParts?.map((part) => part.lod1), [false], 'no LOD1 decided on part of the bucket');
    const nearPage = pages(on).find((page) => page.expressIds.includes(1001))!;
    assert.equal(nearPage.lodParts, undefined, 'the written mesh\'s page drops its old parts and draws whole');
    assert.equal(far.lodParts![0].bounds.min[0], -5, 'the written mesh counts for the box');
  });

  it('build every page again when a mesh retires while the build runs', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    upload(on, gpu, compactBatch(lodBoxes(1000, 0, 28)));
    on.finalizeStreaming(gpu.device, gpu.pipeline);
    assert.equal(on.removeMeshesForEntity(1000), true);
    assert.equal(pages(on)[0].lodParts, undefined, 'the planned build is dropped: the page draws whole');
    assert.equal(on.hasQueuedMeshes(), true, 'and is planned again');
    flushAll(on, gpu);
    assert.ok(pages(on)[0].lodParts, 'built again without the retired mesh');
  });

  it('shrink a group\'s box on every page when one of its meshes retires (#11606)', async () => {
    // One group (chunk cell 0) over two pages (compact cells 0 and 1); a third page holds another group only.
    const on = await lodScene(true), gpu = fakeGpu();
    upload(on, gpu, [...compactBatch(lodBoxes(1000, 0, 15)), ...compactBatch(lodBoxes(2000, 17, 13), 1), ...compactBatch(lodBoxes(3000, 40, 5, RED), 1)]);
    settle(on, gpu);
    const [near, far] = pages(on).filter((page) => page.color === GREY);
    const red = pages(on).find((page) => page.color === RED)!;
    const redParts = red.lodParts;
    assert.equal(far.lodParts![0].bounds.min[0], 0, 'the far page decides on the whole group\'s box');
    for (let id = 1000; id < 1060; id++) on.removeMeshesForEntity(id); // every mesh of the near page
    flushAll(on, gpu);
    assert.ok(far.lodParts![0].bounds.min[0] >= 17, `the far page's box shrank to its own meshes: ${far.lodParts![0].bounds.min[0]}`);
    assert.equal(pages(on).includes(near), false);
    assert.equal(red.lodParts, redParts, 'a page of other groups only keeps its parts');
  });

  it('run the stream end\'s moves even when a mesh retires just before it (#11606)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    const exact = compactBatch([{ expressId: 1, at: [0, 0, 0], size: 1, color: GREY }, { expressId: 2, at: [3.001, 0.001, 0.001], size: 0.0007, color: GREY }]);
    exact[1].compact!.payload.table[1 * 7 + 5] = 11;
    upload(on, gpu, [...exact, ...compactBatch([{ expressId: 3, at: [0, 0, 0], size: 1, color: RED }, { expressId: 4, at: [5, 0, 0], size: 1, color: RED }])]);
    assert.equal(on.removeMeshesForEntity(4), true);
    settle(on, gpu);
    assert.deepEqual(entitiesOf(buckets(on)), [1, 2], 'the edit waits for the stream\'s own build');
  });

  for (const during of [true, false]) {
    it(`edit one entity ${during ? 'while the build runs' : 'after the build'}: only it moves, and its group keeps LOD1 (#11606)`, async () => {
      const on = await lodScene(true), gpu = fakeGpu();
      upload(on, gpu, compactBatch(lodBoxes(1000, 0, 28)));
      if (during) on.finalizeStreaming(gpu.device, gpu.pipeline); else settle(on, gpu);
      on.translateMeshesForEntity(1000, [0, 0, 0]);
      flushAll(on, gpu);
      assert.equal(on.getCompactStats()?.paged, 59, 'no group decoded for one edit');
      assert.deepEqual(entitiesOf(buckets(on)), [1000]);
      assert.deepEqual(pages(on)[0].lodParts?.map((part) => part.lod1), [true], 'the group still draws LOD1');
    });
  }

  it('count only the meshes that left their pages as decoded, not those the bucket path refused (#11606)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    const exact = compactBatch([{ expressId: 1, at: [0, 0, 0], size: 1, color: GREY }, { expressId: 2, at: [3.001, 0.001, 0.001], size: 0.0007, color: GREY }]);
    exact[1].compact!.payload.table[1 * 7 + 5] = 11;
    upload(on, gpu, exact);
    const refuses = on.refusesBucketPath.bind(on);
    on.refusesBucketPath = (mesh: MeshData) => mesh.expressId === 1 || refuses(mesh); // mesh 1 has no f32 frame
    settle(on, gpu);
    assert.deepEqual(entitiesOf(pages(on)), [1], 'the refused mesh stays paged');
    assert.deepEqual(entitiesOf(buckets(on)), [2], 'the other reached its bucket');
    assert.equal(on.getCompactStats()?.decodes.exact, 1, 'one decode, the mesh that moved');
  });

  it('move a compact group into its bucket with a same-colour f32 mesh 70 m away, which then stays f32 (#11606)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    on.setSpatialChunking(null);
    const flat: MeshData = {
      expressId: 9, modelIndex: 0, color: GREY,
      positions: new Float32Array([70, 0, 0, 71, 0, 0, 70, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]),
    };
    upload(on, gpu, [...compactBatch([{ expressId: 1, at: [0, 0, 0], size: 1, color: GREY }]), flat]);
    settle(on, gpu);
    assert.equal(pages(on).length, 0);
    const [bucket] = buckets(on);
    assert.deepEqual(entitiesOf([bucket]), [1, 9]);
    assert.equal(bucket.quantized, undefined, 'one bucket 71 m wide: f32, as the f32 load draws it');
  });

  it('drop a page\'s old parts when one of its meshes is written after the retire rebuild planned it (#11606)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    const near = compactBatch(lodBoxes(1000, 0, 15));
    upload(on, gpu, [...near, ...compactBatch(lodBoxes(2000, 17, 13), 1)]);
    settle(on, gpu);
    const nearPage = pages(on).find((page) => page.expressIds.includes(1001))!, farPage = pages(on).find((page) => page.expressIds.includes(2000))!;
    const old = nearPage.lodParts;
    assert.ok(old);
    assert.deepEqual(farPage.lodParts?.map((part) => part.lod1), [true], 'built');
    assert.equal(on.removeMeshesForEntity(2001), true); // the group's two pages are built again, a step per drain
    on.flushPending(gpu.device, gpu.pipeline, 0); // plans the near page
    on.flushPending(gpu.device, gpu.pipeline, 0); // plans the far page
    assert.equal(nearPage.lodParts, old, 'not installed yet: the old parts still draw');
    near[0].positions = new Float32Array([-5, 0, 0, -4, 0, 0, -5, 1, 0]); // written before its install
    near[0].indices = new Uint32Array([0, 1, 2]);
    flushAll(on, gpu);
    assert.equal(nearPage.lodParts, undefined, 'its old parts (stale box and LOD1) no longer draw: the page draws whole');
    assert.deepEqual(farPage.lodParts?.map((part) => part.lod1), [false], 'built again: no LOD1 on any page of the written mesh\'s group');
    assert.equal(farPage.lodParts![0].bounds.min[0], -5, 'the written mesh counts for the box');
  });

  it('leave a page whole when one of its meshes is written while the build runs', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    const meshes = compactBatch(lodBoxes(1000, 0, 28));
    upload(on, gpu, meshes);
    on.finalizeStreaming(gpu.device, gpu.pipeline);
    meshes[5].positions = new Float32Array(meshes[5].positions); // a write: the mesh no longer has records
    assert.equal(meshes[5].compact, undefined);
    assert.doesNotThrow(() => flushAll(on, gpu));
    assert.equal(pages(on)[0].lodParts, undefined, 'its page keeps its own buffer');
  });

  it('group by each scene\'s own chunking when the same meshes are paged in two scenes (#11606)', async () => {
    const meshes = compactBatch([...lodBoxes(1000, 20, 4), ...lodBoxes(2000, 36, 4)], 1); // compact cell 1: [16, 48) m
    const wide = await lodScene(true), gpuWide = fakeGpu();
    wide.setSpatialChunking({ cellSize: 64 });
    upload(wide, gpuWide, meshes);
    settle(wide, gpuWide);
    assert.equal(pages(wide)[0].lodParts?.length, 1, '64 m chunks: one bucket');
    const narrow = await lodScene(true), gpuNarrow = fakeGpu();
    upload(narrow, gpuNarrow, meshes);
    settle(narrow, gpuNarrow);
    assert.equal(pages(narrow)[0].lodParts?.length, 2, '32 m chunks: two buckets, not the first scene\'s cached one');
  });

  it('group by the new chunking when a cleared scene pages the same meshes again (#11606)', async () => {
    const meshes = compactBatch([...lodBoxes(1000, 20, 4), ...lodBoxes(2000, 36, 4)], 1); // compact cell 1: [16, 48) m
    const on = await lodScene(true), gpu = fakeGpu();
    on.setSpatialChunking({ cellSize: 64 });
    upload(on, gpu, meshes);
    settle(on, gpu);
    assert.equal(pages(on)[0].lodParts?.length, 1, '64 m chunks: one bucket');
    on.clear();
    on.setSpatialChunking({ cellSize: 32 });
    upload(on, gpu, meshes);
    settle(on, gpu);
    assert.equal(pages(on)[0].lodParts?.length, 2, '32 m chunks: two buckets, not the cached keys from before the clear');
  });

  it('move a group to its bucket when an f32 mesh of that bucket is still queued at the end of the stream (#11606)', async () => {
    const on = await lodScene(true), gpu = fakeGpu();
    upload(on, gpu, compactBatch([{ expressId: 1, at: [2, 0, 0], size: 1, color: GREY }]));
    on.queueMeshes([{ expressId: 9, modelIndex: 0, color: GREY, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]) }]);
    settle(on, gpu);
    assert.equal(on.getCompactStats()?.decodes.shared, 1, 'judged with the queued mesh in its bucket');
    assert.deepEqual(entitiesOf(buckets(on)), [1, 9]);
  });

  it('group a mesh whose first vertex lies just below a chunk plane as the bucket path does, from its source anchor (#11606)', async () => {
    // Box 1's first corner is 0.2 mm below the 32 m plane: its level 10 record rounds onto the plane (chunk 1), the
    // f32 load files it in chunk 0 with box 2. The payload's anchors carry the source value.
    const boxes: Box[] = [{ expressId: 1, at: [31.9998, 0, 0], size: 0.5, color: GREY }, { expressId: 2, at: [20, 0, 0], size: 0.5, color: GREY }];
    const keys = async (anchored: boolean): Promise<number> => {
      const on = await lodScene(true), gpu = fakeGpu();
      const meshes = compactBatch(boxes, 1); // both in compact cell 1 ([16, 48) m): one page
      if (anchored) meshes[0].compact!.payload.anchors = Float64Array.from(boxes.flatMap((box) => box.at));
      upload(on, gpu, meshes);
      settle(on, gpu);
      return pages(on)[0].lodParts!.length;
    };
    assert.equal(await keys(true), 1, 'one group: chunk 0, as the f32 load files both');
    assert.equal(await keys(false), 2, 'without anchors (an older wasm build) the first record decides: chunk 1');
    const off = await lodScene(false), gpuOff = fakeGpu();
    upload(off, gpuOff, boxes.map(boxSoup).map((mesh, i) => i === 0 ? { ...mesh, positions: mesh.positions.map((v, k) => (k % 3 === 0 ? v - Math.round(boxes[0].at[0] * 1024) / 1024 + 31.9998 : v)) } : mesh));
    settle(off, gpuOff);
    assert.equal(buckets(off).length, 1, 'the bucket path: one bucket');
  });

  it('keep pages whole when bucket batches build no LOD1', async () => {
    const gpu = fakeGpu(), scene = await newScene();
    scene.setSpatialChunking({ cellSize: 32 });
    upload(scene, gpu, compactBatch(lodBoxes(1000, 0, 28)));
    settle(scene, gpu);
    const [page] = pages(scene);
    assert.equal(page.lodParts, undefined);
    assert.equal(page.lod1IndexBuffer, undefined);
  });
});

describe('a stream end that moves many compact meshes to buckets', () => {
  const BLUE: Rgba = [0, 0, 1, 1];
  /** 0.25 m boxes on a 0.5 m grid inside compact cell 0; ids count from `firstId`. */
  const grid = (firstId: number, count: number, z: number, color: Rgba): Box[] => Array.from({ length: count }, (_, i) => ({
    expressId: firstId + i, at: [-8 + (i % 32) * 0.5, -8 + Math.floor(i / 32) * 0.5, z] as [number, number, number], size: 0.25, color,
  }));
  const FAR: Box = { expressId: 90, at: [55, 0, 0], size: 1, color: GREY };
  const LOOSE: Box = { expressId: 91, at: [2, 2, 5], size: 1, color: RED };

  /**
   * 1,500 grey boxes and one 55 m away (their bucket stays exact f32), 1,500 red ones beside an f32 mesh of their
   * bucket, 40 blue ones that stay paged. `parted`: entity 90 has a second mesh, half-way through its group.
   */
  async function streamed(gpu: ReturnType<typeof fakeGpu>, parted = false): Promise<Scene> {
    const scene = await newScene();
    scene.setLodBuildsEnabled(true);
    const grey = grid(1000, 1500, 0, GREY);
    if (parted) grey.splice(750, 0, { ...FAR, at: [4, 4, 9] });
    upload(scene, gpu, [...compactBatch([...grey, ...grid(3000, 1500, 2, RED), ...grid(5000, 40, 4, BLUE)]), ...compactBatch([FAR], 1), ...f32Boxes([LOOSE])]);
    assert.equal(pages(scene).length, 4);
    return scene;
  }

  /** Run `finalize` a chunk per turn, calling `between` in the turns it leaves free. */
  async function inTurns(finalize: Promise<void>, between: (turn: number) => void): Promise<void> {
    let running = true;
    const settled = finalize.finally(() => { running = false; });
    for (let turn = 0; running; turn++) {
      between(turn);
      await new Promise((resolve) => setImmediate(resolve));
    }
    await settled;
  }

  /** Meshes drawn per entity, and the triangles drawn in all. */
  function drawn(scene: Scene): { meshes: number[]; triangles: number } {
    const batches = scene.getBatchedMeshes();
    let count = 0;
    for (const batch of batches) count += batch.indexFormat === 'uint16' ? triangles(batch, u16(batch.indexBuffer)).length : batch.indexCount / 3;
    return { meshes: batches.flatMap((batch) => batch.expressIds).sort((a, b) => a - b), triangles: count };
  }
  /** Every bucket batch's content, in draw order. */
  const contents = (scene: Scene) => buckets(scene).map((batch) => ({
    key: batch.colorKey, ids: batch.expressIds, origin: batch.origin, indexCount: batch.indexCount,
    vertices: Buffer.from(bytesOf(batch.vertexBuffer)).toString('base64'), indices: Buffer.from(bytesOf(batch.indexBuffer)).toString('base64'),
  }));

  it('moves them over several turns, every mesh drawn once in each, and ends as the synchronous finalize does', async () => {
    const gpuSync = fakeGpu(), sync = await streamed(gpuSync);
    settle(sync, gpuSync);
    assert.deepEqual(sync.getCompactStats()?.decodes, { exact: 1501, shared: 1500 });

    const gpu = fakeGpu(), scene = await streamed(gpu), before = drawn(scene), paged = new Set<number>();
    await inTurns(scene.finalizeStreamingAsync(gpu.device, gpu.pipeline, 0), () => {
      assert.deepEqual(drawn(scene), before);
      assert.equal(scene.isFinalizeInProgress(), true, 'not settled until the swap');
      paged.add(scene.getCompactStats()!.paged);
    });
    assert.ok(paged.size >= 4, `the meshes left their pages in ${paged.size} steps`);
    assert.equal(scene.isFinalizeInProgress(), false);
    flushAll(scene, gpu);
    assert.deepEqual(contents(scene), contents(sync));
    assert.deepEqual(scene.getCompactStats()?.decodes, sync.getCompactStats()?.decodes);
    assert.deepEqual(entitiesOf(pages(scene)), entitiesOf(pages(sync)));
    assert.deepEqual(pages(scene).map((page) => page.lodParts), pages(sync).map((page) => page.lodParts), 'the pages that stay build the same LOD parts');
    assert.ok(pages(scene)[0].lodParts);
  });

  it('keeps drawing every mesh when a cached load has spent its first-paint budget', async () => {
    const gpu = fakeGpu(), scene = await streamed(gpu), before = drawn(scene);
    scene.limitStreamingFragments(0); // what the flat uploads of a cache reload leave of it
    let turns = 0;
    await inTurns(scene.finalizeStreamingAsync(gpu.device, gpu.pipeline, 0), () => {
      assert.deepEqual(drawn(scene), before);
      turns++;
    });
    assert.ok(turns >= 4, `the meshes moved in ${turns} turns`);
    flushAll(scene, gpu);
    assert.deepEqual(scene.getCompactStats()?.decodes, { exact: 1501, shared: 1500 });
  });

  it('never parts an entity\'s meshes of one bucket, which the lattice check judges together', async () => {
    const gpu = fakeGpu(), scene = await streamed(gpu, true), onPages = new Set<number>(), left = new Set<number>();
    await inTurns(scene.finalizeStreamingAsync(gpu.device, gpu.pipeline, 0), () => {
      onPages.add(pages(scene).flatMap((page) => page.expressIds).filter((id) => id === FAR.expressId).length);
      left.add(entitiesOf(pages(scene)).filter((id) => id >= 1000 && id < 2500).length);
    });
    assert.ok([...left].some((count) => count > 0 && count < 1500), 'its group moved in more than one chunk');
    assert.deepEqual([...onPages].sort(), [0, 2]);
  });

  it('keeps an edit made between two turns', async () => {
    const gpu = fakeGpu(), scene = await streamed(gpu);
    await inTurns(scene.finalizeStreamingAsync(gpu.device, gpu.pipeline, 0), (turn) => {
      if (turn !== 1) return;
      scene.removeMeshesForEntities([1499, 4499, 5001]); // one of each colour, still paged
      assert.equal(scene.translateMeshesForEntity(5002, [0, 0, 1]), true);
    });
    scene.rebuildPendingBatches(gpu.device, gpu.pipeline);
    settle(scene, gpu);
    const { meshes } = drawn(scene);
    assert.equal(meshes.length, 1501 + 1501 + 40 - 3);
    assert.equal(new Set(meshes).size, meshes.length, 'each once');
    for (const id of [1499, 4499, 5001]) assert.ok(!meshes.includes(id));
    assert.ok(entitiesOf(buckets(scene)).includes(5002));
    assert.equal(scene.getEntityBoundingBox(5002)!.min.z, 5);
    assert.ok(pages(scene).every((page) => page.lodParts), 'the pages left get their LOD parts');
  });

  it('drains a second model that uploads between two turns, so the finalize it needs can start', async () => {
    const gpu = fakeGpu(), scene = await streamed(gpu);
    const late = compactBatch(grid(7000, 64, 6, BLUE)).map((mesh) => ({ ...mesh, modelIndex: 1 }));
    await inTurns(scene.finalizeStreamingAsync(gpu.device, gpu.pipeline, 0), (turn) => {
      if (turn !== 1) return;
      scene.queueMeshes(late);
      scene.flushPending(gpu.device, gpu.pipeline);
    });
    flushAll(scene, gpu); // the viewer finalizes the second model once this has ended
    settle(scene, gpu);
    const { meshes } = drawn(scene);
    assert.equal(meshes.length, 1501 + 1501 + 40 + 64);
    assert.equal(new Set(meshes).size, meshes.length, 'each once');
    assert.ok(pages(scene).every((page) => page.lodParts), 'every page has its LOD parts');
  });

  it('drains after a recolour of a paged mesh while its stream still runs', async () => {
    const gpu = fakeGpu(), scene = await streamed(gpu);
    scene.updateMeshColors(new Map([[5001, RED]]), gpu.device, gpu.pipeline);
    flushAll(scene, gpu);
    settle(scene, gpu);
    const { meshes } = drawn(scene);
    assert.equal(meshes.length, 1501 + 1501 + 40);
    assert.equal(new Set(meshes).size, meshes.length, 'each once');
    assert.ok(entitiesOf(buckets(scene)).includes(5001));
    assert.ok(pages(scene).every((page) => page.lodParts), 'the pages left get their LOD parts');
  });

  it('lets a synchronous finalize between two turns finish the moves', async () => {
    const gpuSync = fakeGpu(), sync = await streamed(gpuSync);
    settle(sync, gpuSync);
    const gpu = fakeGpu(), scene = await streamed(gpu);
    await inTurns(scene.finalizeStreamingAsync(gpu.device, gpu.pipeline, 0), (turn) => {
      if (turn !== 1) return;
      scene.finalizeStreaming(gpu.device, gpu.pipeline);
      assert.equal(scene.hasStreamingFragments(), false);
      assert.deepEqual(entitiesOf(pages(scene)), entitiesOf(pages(sync)));
    });
    flushAll(scene, gpu);
    assert.deepEqual(contents(scene), contents(sync));
    assert.equal(scene.isFinalizeInProgress(), false);
  });

  it('stays in progress while a finalize that began between two turns still rebuilds', async () => {
    const gpu = fakeGpu(), scene = await streamed(gpu), create = gpu.device.createBuffer, seen: boolean[] = [];
    let second: Promise<void> | undefined;
    await inTurns(scene.finalizeStreamingAsync(gpu.device, gpu.pipeline, 0), (turn) => {
      if (turn !== 1) return;
      gpu.device.createBuffer = (descriptor) => { seen.push(scene.isFinalizeInProgress()); return create(descriptor); };
      second = scene.finalizeStreamingAsync(gpu.device, gpu.pipeline, 0);
    });
    await second;
    gpu.device.createBuffer = create;
    assert.ok(seen.length > 0);
    assert.ok(seen.every(Boolean), 'every batch of the second is built with the flag up');
    assert.equal(scene.isFinalizeInProgress(), false);
    flushAll(scene, gpu);
    const { meshes } = drawn(scene);
    assert.equal(meshes.length, 1501 + 1501 + 40);
    assert.equal(new Set(meshes).size, meshes.length, 'each once');
  });

  it('drops the moves left when the scene is cleared between two turns', async () => {
    const gpu = fakeGpu(), scene = await streamed(gpu);
    await inTurns(scene.finalizeStreamingAsync(gpu.device, gpu.pipeline, 0), (turn) => { if (turn === 1) scene.clear(); });
    assert.deepEqual(scene.getBatchedMeshes(), []);
    assert.equal(scene.isFinalizeInProgress(), false);
    assert.equal(scene.hasStreamingFragments(), false);
  });

  it('keeps the meshes of a chunk that fails, and of those after it, on their pages', async () => {
    const gpu = fakeGpu(), scene = await streamed(gpu), create = gpu.device.createBuffer, before = drawn(scene);
    const warn = console.warn, warnings: unknown[] = [];
    console.warn = (...args: unknown[]) => { warnings.push(args[0]); };
    try {
      await inTurns(scene.finalizeStreamingAsync(gpu.device, gpu.pipeline, 0), (turn) => {
        if (turn === 0) gpu.device.createBuffer = () => { gpu.device.createBuffer = create; throw new Error('out of memory'); };
      });
    } finally { console.warn = warn; }
    assert.equal(warnings.length, 1, 'one report for the reason');
    assert.deepEqual(drawn(scene), before, 'nothing lost, nothing drawn twice');
    assert.ok(pages(scene).some((page) => page.color === GREY), 'the grey ones left stay paged');
    assert.equal(scene.isFinalizeInProgress(), false);
  });

  it('does not end a capture armed between two turns', async () => {
    const gpu = fakeGpu(), scene = await streamed(gpu);
    await inTurns(scene.finalizeStreamingAsync(gpu.device, gpu.pipeline, 0), (turn) => {
      if (turn === 1) scene.captureNextFinalize(() => assert.fail('captured by a finalize that began before it'), () => assert.fail('dropped by a finalize that began before it'));
    });
    assert.equal(scene['snapshots'].capturing, true);
  });
});

describe('entity layers of a compact page (#14772)', () => {
  const ids = [71, 72, 73, 74, 75];
  /** One X-Ray epoch: 71 stays solid, the rest fades. `frame` draws every page as layers and returns their entities. */
  async function xrayed() {
    const gpu = fakeGpu(), scene = await newScene(), layers = new EntityLayers(), visibility = new BatchVisibilityCache();
    upload(scene, gpu, compactBatch(ids.map((expressId, i) => ({ expressId, at: [2 * i, 0, 0], size: 1, color: GREY }))));
    scene.finalizeStreaming(gpu.device, gpu.pipeline);
    const requests = new PartialBatchRequests(null, new XRayAlpha({ ghostExceptIds: new Set([71]) }, new Set()), () => false, undefined);
    const frame = (hidden?: Set<number>): number[][] => {
      layers.begin(gpu.device, 1, scene.getBatchedMeshes());
      return pages(scene).flatMap((page) => {
        const part = hidden ? visibility.classify(page, 1, hidden, null) : null;
        return layers.split(page, part as PartlyVisibleBatch | null, requests, false, gpu.pipeline) ?? [];
      }).map((layer) => [...layer.part.expressIds].sort());
    };
    /** Uniform blocks held beside the one each batch owns. */
    const held = (): number => {
      flushMeshUniforms(gpu.device); // as every frame does: recycles what was released
      return meshUniformArena(gpu.device, 256).liveSlots - scene.getBatchedMeshes().length;
    };
    return { gpu, scene, layers, frame, held };
  }

  it('are released when the page is taken apart', async () => {
    const { gpu, scene, layers, frame, held } = await xrayed();
    assert.deepEqual(frame(), [[72, 73, 74, 75], [71]]);
    assert.equal(held(), 2);
    scene.canPartitionBatch(pages(scene)[0]);
    assert.equal(scene.flushPending(gpu.device, gpu.pipeline, 0), true);
    assert.equal(pages(scene).length, 0, 'setup: the page is gone');
    assert.deepEqual(frame(), []);
    assert.equal(held(), 0);
    assert.equal(layers['splits'].length, 0);
  });

  it('are replaced when a partly hidden page loses a mesh', async () => {
    const { scene, layers, frame, held } = await xrayed();
    const hidden = new Set([75]);
    assert.deepEqual(frame(hidden), [[72, 73, 74], [71]]);
    assert.equal(scene.removeMeshesForEntity(72), true);
    assert.equal(pages(scene).length, 1, 'setup: the page stays');
    assert.deepEqual(frame(hidden), [[73, 74], [71]]);
    assert.equal(held(), 2);
    assert.equal(layers['splits'].length, 1);
  });
});
