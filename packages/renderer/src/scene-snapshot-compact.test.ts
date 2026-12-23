/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A finished scene with compact pages, out of one Scene and into another. The
 * snapshot holds the bucket batches only; a hydrating reopen queues its compact
 * meshes for pages again, with the verdicts the cold load's settle reached, and
 * neither side decodes a paged mesh.
 */

import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { adoptCompactMeshes, compactHydrationStats, loadCompactGeometry, type CompactPayload } from '@ifc-lite/geometry/compact';
import { loadCompactPages } from './compact-page-deps.js';
import { Scene } from './scene.js';
import type { RenderPipeline } from './pipeline.js';
import { uploadIndividualMesh } from './individual-mesh-upload.js';
import { hydratePickMeshes, planPickMeshHydration } from './pick-mesh-budget.js';
import { colorSaltByte, packEntityLane } from './scene-geometry.js';
import { decodeSceneSnapshot, encodeSceneSnapshot, type SceneSnapshot } from './scene-snapshot.js';
import type { BatchedMesh } from './types.js';
import { batchEntityIdAnchor, resolveLaneEntityId } from './entity-color-table.js';
import { POOL_STATE_USER_HIDDEN } from './gpu-instance-cull.js';
import { refineLaneHit } from './pick-lane-route.js';

Object.assign(globalThis, {
  GPUBufferUsage: { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256 },
  GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
});

type Rgba = [number, number, number, number];
const GREY: Rgba = [0.5, 0.5, 0.5, 1];
const RED: Rgba = [1, 0, 0, 1];
const BLUE: Rgba = [0, 0, 1, 1];

interface FakeBuffer { size: number; data: Uint8Array; destroyed: boolean; destroy(): void }

function fakeGpu(): { device: GPUDevice; pipeline: RenderPipeline } {
  const device = {
    limits: { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
    createBuffer(descriptor: GPUBufferDescriptor): FakeBuffer {
      return { size: descriptor.size, data: new Uint8Array(descriptor.size), destroyed: false, destroy() { this.destroyed = true; } };
    },
    createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}), createShaderModule: () => ({}), createComputePipeline: () => ({}),
    pushErrorScope() {}, popErrorScope: async () => null,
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
  return { device, pipeline: { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) } as unknown as RenderPipeline };
}

interface Box { expressId: number; at: [number, number, number]; color: Rgba }
const BOX_TRIANGLES = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5];
const corner = (box: Box, c: number, axis: number): number => box.at[axis] + ((c >> axis) & 1);

/** Unit boxes as a geometry worker sends them: one compact batch (level 10, cell 0), lanes stamped. */
function compactBoxes(boxes: readonly Box[]): MeshData[] {
  const scale = 1024, windowOf = (v: number): number => (Math.abs(v) < 32 ? 0 : Math.floor(v) * scale) - 16 * scale; // a far box gets its own window
  const payload: CompactPayload = {
    records: new Uint8Array(boxes.length * 96), indices: new Uint16Array(boxes.length * 36),
    table: new Uint32Array(boxes.length * 7), windows: new Float64Array(boxes.flatMap((box) => box.at.map((v) => windowOf(v)))),
    bounds: new Float64Array(boxes.length * 6), cells: new Int32Array(boxes.length * 3),
  };
  const view = new DataView(payload.records.buffer);
  boxes.forEach((box, row) => {
    payload.table.set([row, row * 8, 8, row * 36, 36, 10, 24], row * 7);
    payload.bounds.set([...box.at, box.at[0] + 1, box.at[1] + 1, box.at[2] + 1], row * 6);
    payload.indices.set(BOX_TRIANGLES, row * 36);
    for (let c = 0; c < 8; c++) {
      const at = (row * 8 + c) * 12;
      for (let axis = 0; axis < 3; axis++) view.setUint16(at + axis * 2, Math.round(corner(box, c, axis) * scale) - windowOf(box.at[axis]), true);
      view.setUint16(at + 6, 0x8080, true);
      view.setUint32(at + 8, packEntityLane(box.expressId, colorSaltByte(box.color)), true);
    }
  });
  const meshes = boxes.map((box, row) => ({
    expressId: box.expressId, modelIndex: 0, color: box.color,
    positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0), compact: { batch: 0, row },
  })) as unknown as MeshData[];
  adoptCompactMeshes(meshes, [payload]);
  return meshes;
}

/** A unit box as the cache reads back a compact mesh the cold load decoded: ordinary f32 arrays. */
function f32Box(box: Box): MeshData {
  const positions = new Float32Array(24), normals = new Float32Array(24).fill(Math.SQRT1_2);
  for (let c = 0; c < 8; c++) for (let axis = 0; axis < 3; axis++) positions[c * 3 + axis] = corner(box, c, axis);
  return { expressId: box.expressId, modelIndex: 0, color: box.color, positions, normals, indices: new Uint32Array(BOX_TRIANGLES) } as MeshData;
}

/** The reopen's meshes as the cache reads them back: the f32 ones (#13 decoded at the cold settle), the paged ones compact. */
const reopened = (): MeshData[] => [triangle(1, 0, RED), triangle(2, 2, BLUE),
  ...compactBoxes([{ expressId: 11, at: [0, 0, 0], color: GREY }, { expressId: 12, at: [2, 0, 0], color: GREY }]), f32Box({ expressId: 13, at: [4, 0, 0], color: BLUE })];

function triangle(expressId: number, x: number, color: Rgba): MeshData {
  return { expressId, modelIndex: 0, color, positions: new Float32Array([x, 0, 0, x + 1, 0, 0, x, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]) } as MeshData;
}

/** Each triangle of `mesh` as its three vertices' coordinates, in index order. */
const triangleCoords = (mesh: MeshData): string[] => Array.from({ length: mesh.indices.length / 3 }, (_, t) =>
  [0, 1, 2].map((k) => Array.from(mesh.positions.subarray(mesh.indices[t * 3 + k] * 3, mesh.indices[t * 3 + k] * 3 + 3)).join(',')).join(' '));

/** A load: two f32 triangles (red, blue), two grey compact boxes, and one blue compact box whose bucket holds an f32 mesh too. */
const load = (): MeshData[] => [
  triangle(1, 0, RED), triangle(2, 2, BLUE),
  ...compactBoxes([{ expressId: 11, at: [0, 0, 0], color: GREY }, { expressId: 12, at: [2, 0, 0], color: GREY }, { expressId: 13, at: [4, 0, 0], color: BLUE }]),
];

async function newScene(canPickSnapshot: (withInstanced: boolean) => boolean = () => true): Promise<Scene> {
  const scene = new Scene(undefined, canPickSnapshot);
  scene.setQuantizedBatches(true);
  await loadCompactPages();
  return scene;
}

function flushAll(scene: Scene, gpu: ReturnType<typeof fakeGpu>): void {
  for (let pass = 0; scene.hasQueuedMeshes(); pass++) {
    assert.ok(pass < 1000, 'the mesh queue never drained');
    scene.flushPending(gpu.device, gpu.pipeline, 0);
  }
}

const pages = (scene: Scene): BatchedMesh[] => scene.getBatchedMeshes().filter((batch) => batch.indexFormat === 'uint16');
const buckets = (scene: Scene): BatchedMesh[] => scene.getBatchedMeshes().filter((batch) => batch.indexFormat === undefined);
const ids = (batches: readonly BatchedMesh[]): number[] => batches.flatMap((batch) => batch.expressIds).sort((a, b) => a - b);
const roundTrip = async (snapshot: SceneSnapshot) => decodeSceneSnapshot(await encodeSceneSnapshot(snapshot).arrayBuffer())!;

let decodedBefore = 0;
const decoded = (): number => compactHydrationStats().meshes - decodedBefore;

await loadCompactGeometry();

/** The cold load: queue, drain, finalize with a capture armed. Returns the snapshot, its sources and the scene. */
async function coldLoad(meshes: MeshData[], gpu: ReturnType<typeof fakeGpu>, beforeFinalize: (scene: Scene) => void = () => {}) {
  const scene = await newScene();
  const out: { captured: { snapshot: SceneSnapshot; sources: readonly MeshData[]; unchanged: () => boolean } | null; dropped: string | null } = { captured: null, dropped: null };
  scene.captureNextFinalize((snapshot, sources, unchanged) => { out.captured = { snapshot, sources, unchanged }; }, (reason) => { out.dropped = reason; });
  scene.clearFlatGeometry();
  scene.queueMeshes(meshes);
  flushAll(scene, gpu);
  beforeFinalize(scene);
  await scene.finalizeStreamingAsync(gpu.device, gpu.pipeline);
  flushAll(scene, gpu);
  return { scene, ...out };
}

/** What a click or hover pick on a small model leaves in the scene: one hydrated copy per piece (`PickingManager.pickRoute`). */
function pickOnce(scene: Scene, gpu: ReturnType<typeof fakeGpu>): void {
  const plan = planPickMeshHydration(scene);
  assert.equal(plan.overBudget, false, 'fixture: small enough for individual pick meshes');
  assert.equal(hydratePickMeshes(scene, plan, (piece) => {
    const { expressId, modelIndex, color } = piece;
    scene.addMesh({ expressId, modelIndex, color, hydrated: true, ...uploadIndividualMesh(gpu.device, piece, scene.getIndividualMeshFrame(piece)) });
    return { ok: true, value: undefined };
  }), true);
}

describe('finished-scene snapshot of a compact load', () => {
  beforeEach(() => { decodedBefore = compactHydrationStats().meshes; });

  it('captures the bucket batches, with the compact mesh settle moved into a bucket as a queued piece', async () => {
    const gpu = fakeGpu();
    const meshes = load();
    const { scene, captured, dropped } = await coldLoad(meshes, gpu);
    assert.equal(dropped, null);
    assert.ok(captured, 'a scene with pages is captured');
    assert.deepEqual(ids(pages(scene)), [11, 12], 'the grey boxes stay paged');
    assert.deepEqual(ids(buckets(scene)), [1, 2, 13], 'the blue box shares the blue triangle\'s bucket');
    assert.equal(meshes[4].compact, undefined, 'and was decoded in place, as the cache then stores it');
    assert.equal(captured.snapshot.pieceCount, 3);
    const greyBoxes = [11, 8, 36, 12, 8, 36]; // [expressId, vertexCount, indexCount] of each box it left paged, which a reopen must hand back
    assert.deepEqual([...captured.snapshot.paged], greyBoxes);
    assert.deepEqual([...(await roundTrip(captured.snapshot)).paged], greyBoxes);
    assert.deepEqual(captured.snapshot.batches.flatMap((batch) => [...batch.pieceIndexCounts]).sort((a, b) => a - b), [3, 3, 36]);
    assert.deepEqual([...captured.sources].map((m) => m.expressId).sort((a, b) => a - b), [1, 2, 13]);
    assert.equal(captured.unchanged(), true);
    scene.demoteCompact();
    assert.equal(captured.unchanged(), false, 'a paged mesh moved to a bucket since the swap');
  });

  it('captures a compact mesh demoted mid-stream as the pieces it split into, and a reopen hydrates them all', async () => {
    const gpu = fakeGpu();
    const limits = Scene as unknown as { STREAMING_FRAGMENT_MAX_INDICES: number };
    const maxIndices = limits.STREAMING_FRAGMENT_MAX_INDICES;
    limits.STREAMING_FRAGMENT_MAX_INDICES = 18; // a box (36 indices) splits in two
    try {
      const scene = await newScene();
      const out: { captured: { snapshot: SceneSnapshot } | null; dropped: string | null } = { captured: null, dropped: null };
      scene.captureNextFinalize((snapshot) => { out.captured = { snapshot }; }, (reason) => { out.dropped = reason; });
      scene.clearFlatGeometry();
      scene.queueMeshes([triangle(1, 0, RED), ...compactBoxes([{ expressId: 11, at: [0, 0, 0], color: GREY }])]);
      flushAll(scene, gpu);
      assert.deepEqual(ids(pages(scene)), [11], 'paged while the stream is still open');
      assert.equal(scene.demoteCompact(), true); // joins the open stream as fragments
      flushAll(scene, gpu);
      await scene.finalizeStreamingAsync(gpu.device, gpu.pipeline);
      flushAll(scene, gpu);
      assert.equal(out.dropped, null);
      assert.ok(out.captured, 'the demoted mesh\'s pieces are the bucket\'s pieces');
      assert.equal(out.captured.snapshot.pieceCount, 3, 'the triangle and both halves of #11');
      assert.deepEqual(ids(buckets(scene)), [1, 11, 11]);
      assert.deepEqual(pages(scene), []);

      const reopen = await newScene();
      const adoption = reopen.adoptSceneSnapshot(await roundTrip(out.captured.snapshot), gpu.device, gpu.pipeline)!;
      assert.ok(adoption);
      // The cache stores #11 as the settle decoded it: f32, split again by the hydration.
      assert.equal(reopen.hydrateSceneSnapshot(adoption, [triangle(1, 0, RED), f32Box({ expressId: 11, at: [0, 0, 0], color: GREY })]), true);
      assert.deepEqual(ids(buckets(reopen)), [1, 11, 11]);
      const halves = reopen['meshDataMap'].get(11) ?? [];
      assert.equal(halves.length, 2, 'both pieces registered for picking');
      // Their triangles together are the box's, each once: a duplicated half with the other missing fails here.
      assert.deepEqual(halves.flatMap(triangleCoords).sort(), triangleCoords(f32Box({ expressId: 11, at: [0, 0, 0], color: GREY })).sort());
    } finally {
      limits.STREAMING_FRAGMENT_MAX_INDICES = maxIndices;
    }
  });

  it('#14580 a pick between the last upload and the finalize does not cost the load its snapshot', async () => {
    const gpu = fakeGpu();
    const plain = await coldLoad(load(), gpu);
    const picked = await coldLoad(load(), gpu, (scene) => pickOnce(scene, gpu));
    assert.equal(picked.scene.getMeshes().length, 5, 'the pick copies are still in the scene');
    assert.equal(picked.dropped, null);
    assert.ok(picked.captured, 'the copies duplicate pieces the snapshot already holds');
    assert.deepEqual(picked.captured.snapshot, plain.captured!.snapshot, 'and leave no trace in it');
    assert.equal(picked.captured.unchanged(), true);
  });

  it('an individual mesh that is scene geometry of its own is still not captured', async () => {
    const gpu = fakeGpu();
    const out = await coldLoad(load(), gpu, (scene) => {
      const own = triangle(50, 8, RED);
      scene.addMesh({ expressId: 50, modelIndex: 0, color: RED, ...uploadIndividualMesh(gpu.device, own, scene.getIndividualMeshFrame(own)) });
    });
    assert.equal(out.captured, null, 'a reopen from the snapshot would lose #50');
    assert.equal(out.dropped, 'not-exact');
  });

  it('a paged mesh traded for another after the swap (same count on pages) changes the captured scene', async () => {
    const gpu = fakeGpu();
    const { scene, captured } = await coldLoad(load(), gpu);
    assert.ok(captured);
    assert.equal(captured.unchanged(), true);
    scene['compact']!.demote({ ids: [11] }); // #11 leaves its page for a bucket...
    scene.queueMeshes(compactBoxes([{ expressId: 99, at: [6, 0, 0], color: GREY }])); // ...and #99 takes a page
    flushAll(scene, gpu);
    scene.rebuildPendingBatches(gpu.device, gpu.pipeline);
    assert.deepEqual(ids(pages(scene)), [12, 99], 'two meshes on pages, as at the swap');
    assert.equal(captured.unchanged(), false, 'but not the two the snapshot recorded');
  });

  it('reopens with the stored bucket batches and the compact meshes on pages, decoding none, and settles without a finalize', async () => {
    const gpu = fakeGpu();
    const { captured } = await coldLoad(load(), gpu);
    const scene = await newScene();
    const adoption = scene.adoptSceneSnapshot(await roundTrip(captured!.snapshot), gpu.device, gpu.pipeline)!;
    assert.ok(adoption);
    const reopen = reopened();
    decodedBefore = compactHydrationStats().meshes;
    const adopted = buckets(scene);
    assert.equal(scene.hydrateSceneSnapshot(adoption, reopen), true);
    flushAll(scene, gpu);
    assert.ok(buckets(scene).length === adopted.length && buckets(scene).every((batch, i) => batch === adopted[i]), 'the adopted batches are drawn as stored');
    assert.deepEqual(ids(pages(scene)), [11, 12]);
    assert.equal(decoded(), 0, 'no paged mesh decoded');
    assert.equal(scene.hasStreamingFragments(), false, 'pages trimmed at their upload: nothing left for a finalize');
    assert.deepEqual(scene.getCompactStats()?.decodes, {}, 'the cold load\'s verdicts kept: nothing moved again');
    assert.deepEqual(scene.getEntityBoundingBox(12), { min: { x: 2, y: 0, z: 0 }, max: { x: 3, y: 1, z: 1 } });
  });

  /** The stored scene drawn on its own, as a reopen from the browser's stored copy does: no source mesh is ever supplied. */
  async function directReopen(gpu: ReturnType<typeof fakeGpu>, snapshot: SceneSnapshot): Promise<Scene> {
    const scene = await newScene();
    const adoption = scene.adoptSceneSnapshot(await roundTrip(snapshot), gpu.device, gpu.pipeline);
    assert.ok(adoption && scene.commitDirectSnapshot(adoption, 0));
    return scene;
  }
  const byId = (counts: ReadonlyMap<number, number> | null) => counts && [...counts].sort(([a], [b]) => a - b);

  it('#14759 a scene drawn from its stored copy counts the triangles the first opening counted', async () => {
    const gpu = fakeGpu();
    const { scene: first, captured } = await coldLoad(load(), gpu);
    const expected = [[1, 1], [2, 1], [11, 12], [12, 12], [13, 12]];
    assert.deepEqual(byId(first.getTriangleCounts()), expected);
    decodedBefore = compactHydrationStats().meshes;
    const scene = await directReopen(gpu, captured!.snapshot);
    assert.deepEqual(byId(scene.getTriangleCounts()), expected, 'bucket pieces and paged compact meshes');
    assert.equal(decoded(), 0, 'counted from the stored table');
    scene.removeMeshesForEntity(11);
    assert.equal(scene.getTriangleCounts()?.has(11), false, 'a removed element no longer counts');
  });

  it('#14759 counts a stored scene together with a model loaded beside it, and after either one is removed', async () => {
    const gpu = fakeGpu();
    const { captured } = await coldLoad(load(), gpu);
    const stored = [[1, 1], [2, 1], [11, 12], [12, 12], [13, 12]];
    const second = { ...f32Box({ expressId: 101, at: [9, 0, 0], color: RED }), modelIndex: 1 };
    const mixed = async () => {
      const scene = await directReopen(gpu, captured!.snapshot);
      scene.clearFlatGeometryForRebuild([second], new Set([0, 1]));
      scene.queueMeshes([second]);
      flushAll(scene, gpu);
      assert.deepEqual(byId(scene.getTriangleCounts()), [...stored, [101, 12]]);
      return scene;
    };
    const keepsStored = await mixed();
    keepsStored.clearFlatGeometryForRebuild([], new Set([0]));
    assert.deepEqual(byId(keepsStored.getTriangleCounts()), stored, 'the second model is gone');

    const keepsSecond = await mixed();
    keepsSecond.clearFlatGeometryForRebuild([second], new Set([1]));
    keepsSecond.queueMeshes([second]);
    flushAll(keepsSecond, gpu);
    assert.deepEqual(byId(keepsSecond.getTriangleCounts()), [[101, 12]], 'the stored model is gone');
  });

  it('an all-compact load (nothing to rebuild) ends its capture with a drop, never leaving it armed for a later finalize', async () => {
    const gpu = fakeGpu();
    const grey = [{ expressId: 11, at: [0, 0, 0], color: GREY }, { expressId: 12, at: [2, 0, 0], color: GREY }] as const satisfies readonly Box[];
    const { scene, captured, dropped } = await coldLoad(compactBoxes(grey), gpu);
    assert.equal(captured, null, 'a snapshot needs bucket pieces');
    assert.equal(dropped, 'not-exact', 'its owner is told at this finalize');
    assert.deepEqual(ids(pages(scene)), [11, 12]);
    assert.equal(scene['snapshots'].capturing, false, 'nothing left armed for a later finalize to complete');
  });

  it('an all-compact load whose every group moves to buckets (exact f32, LOD builds off) is captured, and reopens with those buckets', async () => {
    const gpu = fakeGpu();
    // One grey group spanning 101 m: past the quantized extent, so its bucket batch stays exact f32 and the settle moves it.
    const far = [{ expressId: 11, at: [0, 0, 0], color: GREY }, { expressId: 12, at: [100, 0, 0], color: GREY }] as const satisfies readonly Box[];
    const { scene, captured, dropped } = await coldLoad(compactBoxes(far), gpu);
    assert.equal(scene.getCompactStats()?.decodes.exact, 2, 'the settle moved both');
    assert.deepEqual(pages(scene), []);
    assert.deepEqual(ids(buckets(scene)), [11, 12]);
    assert.equal(dropped, null);
    assert.ok(captured, 'the finalize rebuilt exactly the pieces the settle moved');
    assert.deepEqual([...captured.snapshot.paged], []);
    assert.equal(scene['snapshots'].capturing, false, 'nothing left armed for a later finalize to complete');

    const reopen = await newScene();
    const adoption = reopen.adoptSceneSnapshot(await roundTrip(captured.snapshot), gpu.device, gpu.pipeline)!;
    assert.ok(adoption);
    const drawn = (of: Scene) => buckets(of).map((batch) => [batch.colorKey, batch.expressIds, batch.origin, batch.indexCount,
      (batch.vertexBuffer as unknown as FakeBuffer).data, (batch.indexBuffer as unknown as FakeBuffer).data]);
    assert.deepEqual(drawn(reopen), drawn(scene), 'the stored batches are the ones the load drew');
    assert.equal(reopen.hydrateSceneSnapshot(adoption, far.map(f32Box)), true);
    flushAll(reopen, gpu);
    assert.deepEqual(ids(buckets(reopen)), [11, 12]);
    assert.deepEqual(pages(reopen), []);
  });

  it('an all-compact load whose meshes are still queued for pages (admission pending) also ends its capture', async () => {
    const gpu = fakeGpu();
    const scene = await newScene();
    const out: { dropped: string | null } = { dropped: null };
    scene.captureNextFinalize(() => assert.fail('captured a scene whose meshes never reached a page'), (reason) => { out.dropped = reason; });
    scene.clearFlatGeometry();
    scene['quantizedBatchesEnabled'] = false;
    scene.beginQuantizedProbe();
    scene.queueMeshes(compactBoxes([{ expressId: 11, at: [0, 0, 0], color: GREY }]));
    await scene.finalizeStreamingAsync(gpu.device, gpu.pipeline);
    assert.equal(out.dropped, 'not-exact');
    assert.equal(scene['snapshots'].capturing, false);
  });

  it('refuses a reopen whose compact meshes are not the ones the snapshot left out, and adopts nothing paged', async () => {
    const gpu = fakeGpu();
    const { captured } = await coldLoad(load(), gpu);
    // The cache holding #13 compact, where the snapshot has it in a bucket: one piece short.
    const scene = await newScene();
    const adoption = scene.adoptSceneSnapshot(await roundTrip(captured!.snapshot), gpu.device, gpu.pipeline)!;
    assert.ok(adoption, 'adopted, so a refusal below is the hydration\'s own');
    assert.equal(scene.hydrateSceneSnapshot(adoption, load()), false);
    assert.equal(scene.getBatchedMeshes().length, 0);
    assert.equal(scene.hasQueuedMeshes(), false, 'no compact mesh was queued');
  });

  it('refuses a reopen missing one of the compact meshes the snapshot left on pages, though every bucket piece is there', async () => {
    const gpu = fakeGpu();
    const { captured } = await coldLoad(load(), gpu);
    const scene = await newScene();
    const adoption = scene.adoptSceneSnapshot(await roundTrip(captured!.snapshot), gpu.device, gpu.pipeline)!;
    assert.ok(adoption, 'adopted, so a refusal below is the hydration\'s own');
    const short = reopened().filter((mesh) => mesh.expressId !== 12); // grey box #12, a paged one, absent
    decodedBefore = compactHydrationStats().meshes;
    assert.equal(scene.hydrateSceneSnapshot(adoption, short), false, 'it would draw without #12');
    assert.equal(scene.getBatchedMeshes().length, 0, 'the adopted batches are dropped for the fallback');
    assert.equal(scene.hasQueuedMeshes(), false, 'no compact mesh was queued');
    assert.equal(decoded(), 0);
  });

  it('refuses a reopen whose compact meshes number the same but are not the ones it left paged (#11 and #99 for #11 and #12)', async () => {
    const gpu = fakeGpu();
    const { captured } = await coldLoad(load(), gpu);
    const scene = await newScene();
    const adoption = scene.adoptSceneSnapshot(await roundTrip(captured!.snapshot), gpu.device, gpu.pipeline)!;
    assert.ok(adoption, 'adopted, so a refusal below is the hydration\'s own');
    const swapped = [...reopened().filter((mesh) => mesh.expressId !== 11 && mesh.expressId !== 12),
      ...compactBoxes([{ expressId: 11, at: [0, 0, 0], color: GREY }, { expressId: 99, at: [2, 0, 0], color: GREY }])];
    decodedBefore = compactHydrationStats().meshes;
    assert.equal(scene.hydrateSceneSnapshot(adoption, swapped), false, '#12 missing and #99 never captured, though the count matches');
    assert.equal(scene.getBatchedMeshes().length, 0);
    assert.equal(scene.hasQueuedMeshes(), false);
    assert.equal(decoded(), 0);
  });

  it('refuses a reopen whose bucket piece is another size than the one captured, though its entity matches', async () => {
    const gpu = fakeGpu();
    const { captured } = await coldLoad(load(), gpu);
    const scene = await newScene();
    const adoption = scene.adoptSceneSnapshot(await roundTrip(captured!.snapshot), gpu.device, gpu.pipeline)!;
    assert.ok(adoption, 'adopted, so a refusal below is the hydration\'s own');
    // The blue batch's pieces trade sizes (#2 takes the box's 36 indices, #13 the triangle's 3): each entity in its
    // place and the batch's index total unchanged, so only each piece's own count can tell.
    const traded = reopened().map((mesh) => mesh.expressId === 2 ? { ...mesh, indices: new Uint32Array(36).map((_, i) => i % 3) } as MeshData
      : mesh.expressId === 13 ? { ...mesh, indices: new Uint32Array([0, 1, 2]) } as MeshData : mesh);
    assert.equal(scene.hydrateSceneSnapshot(adoption, traded), false);
    assert.equal(scene.getBatchedMeshes().length, 0);
  });

  it('refuses a reopen whose pages cannot draw: without quantized pipelines the stored scene is not used', async () => {
    const gpu = fakeGpu();
    const { captured } = await coldLoad(load(), gpu);
    const scene = await newScene();
    const adoption = scene.adoptSceneSnapshot(await roundTrip(captured!.snapshot), gpu.device, gpu.pipeline)!;
    assert.ok(adoption, 'adopted, so a refusal below is the hydration\'s own');
    scene['quantizedBatchesEnabled'] = false; // as if admission were withdrawn between adoption and hydration
    const reopen = reopened();
    decodedBefore = compactHydrationStats().meshes;
    assert.equal(scene.hydrateSceneSnapshot(adoption, reopen), false);
    assert.equal(decoded(), 0);
  });

  it('captures nothing while compact work could still move a mesh into a bucket', async () => {
    const gpu = fakeGpu();
    const scene = await newScene();
    const out: { dropped: string | null } = { dropped: null };
    scene.captureNextFinalize(() => assert.fail('captured an unsettled scene'), (reason) => { out.dropped = reason; });
    scene.clearFlatGeometry();
    scene.queueMeshes([triangle(1, 0, RED)]);
    flushAll(scene, gpu);
    // A paged box arrives after the f32 stream drained, and the finalize meets it still queued (probe in flight).
    scene['quantizedBatchesEnabled'] = false;
    scene.beginQuantizedProbe();
    scene.queueMeshes(compactBoxes([{ expressId: 11, at: [0, 0, 0], color: GREY }]));
    await scene.finalizeStreamingAsync(gpu.device, gpu.pipeline);
    assert.equal(out.dropped, 'not-exact');
  });
});

describe('direct scene snapshot lifecycle, compact pages, and federated ownership', () => {
  const pair = (): MeshData[] => [triangle(1, 0, RED), triangle(2, 5, BLUE)];
  const samplePage = (modelIndex?: number, expressId = 77) => ({
    key: `cp${expressId}`, colorKey: `cp${expressId}#0`, color: GREY, origin: [5, 0, 0] as [number, number, number],
    bounds: { min: [5, 0, 0] as [number, number, number], max: [6, 1, 1] as [number, number, number] },
    quantized: { min: [0, 0, 0] as [number, number, number], step: 2 ** -10 },
    expressIds: new Uint32Array([expressId]), vertexData: new Uint8Array(36).fill(7), indices: new Uint16Array([0, 1, 2, 0]),
    ...(modelIndex !== undefined ? { modelIndex } : {}),
    lodParts: [{ bounds: { min: [5, 0, 0] as [number, number, number], max: [6, 1, 1] as [number, number, number] }, lod0Start: 0, lod0Count: 3, lod1: false, lod1Start: 0, lod1Count: 0 }],
  });
  const instShard = (tx: number, entityId = 500) => ({
    templates: [{ positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]), origin: [tx, 0, 0] as [number, number, number] }],
    instances: [{ templateIndex: 0, entityId, transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), color: GREY }],
    carriesItemIds: false,
  });

  it('adopts an f32 snapshot onto a quantized scene while rejecting a quantized snapshot on an f32 scene', async () => {
    const gpu = fakeGpu(), f32 = new Scene(); f32.setQuantizedBatches(false);
    let f32Snap: SceneSnapshot | null = null;
    f32.captureNextFinalize((s) => { f32Snap = s; }); f32.clearFlatGeometry(); f32.queueMeshes(pair()); flushAll(f32, gpu); await f32.finalizeStreamingAsync(gpu.device, gpu.pipeline);
    assert.ok(f32Snap && (await newScene()).adoptSceneSnapshot(await roundTrip(f32Snap), gpu.device, gpu.pipeline));
    const fTarget = new Scene(); fTarget.setQuantizedBatches(false);
    assert.equal(fTarget.adoptSceneSnapshot(await roundTrip((await coldLoad(pair(), gpu)).captured!.snapshot), gpu.device, gpu.pipeline), null);
  });

  it('#14141 retires adopted compact pages when the live upload drains without a finalize', async () => {
    const gpu = fakeGpu();
    const { captured } = await coldLoad(load(), gpu);
    assert.ok(captured);
    const scene = await newScene();
    const snapshot = { ...captured.snapshot, compactPages: [samplePage(0, 11), samplePage(0, 12)] };
    const adoption = scene.adoptSceneSnapshot(await roundTrip(snapshot), gpu.device, gpu.pipeline);
    assert.ok(adoption);
    const adopted = pages(scene);
    assert.deepEqual(ids(adopted), [11, 12]);
    assert.equal(scene.hydrateSceneSnapshot(adoption, reopened()), true);
    flushAll(scene, gpu);
    const live = pages(scene);
    assert.deepEqual(ids(live), [11, 12], 'each entity is drawn exactly once');
    assert.ok(live.every((batch) => !adopted.includes(batch)), 'live pages replace the snapshot');
  });

  it('commits a direct snapshot, preserves streamed meshes, notifies geometry observers, and survives federated rebuilds', async () => {
    const gpu = fakeGpu(), target = await newScene(), adoption = target.adoptSceneSnapshot(await roundTrip((await coldLoad(pair(), gpu)).captured!.snapshot), gpu.device, gpu.pipeline);
    assert.ok(adoption && target.isSceneSnapshotHydrating());
    target.queueMeshes([{ ...pair()[0], expressId: 900 }]); flushAll(target, gpu); await Promise.resolve();
    let observerCalls = 0; target.onGeometryChange(() => { observerCalls++; });
    const revBefore = target.getPickGeometryRevision();
    assert.equal(target.commitDirectSnapshot({}), false); await Promise.resolve();
    assert.deepEqual([target.getPickGeometryRevision(), observerCalls], [revBefore, 0]);
    assert.equal(target.commitDirectSnapshot(adoption, 0), true); await Promise.resolve();
    assert.ok(target.getPickGeometryRevision() > revBefore && observerCalls === 1 && !target.isSceneSnapshotHydrating() && target.hasDirectSnapshot());
    target.finalizeStreaming(gpu.device, gpu.pipeline);
    assert.ok(target.getBatchedMeshes().some((b) => b.expressIds.includes(900)));
    const n0 = target.getBatchedMeshes().length;
    assert.ok(target.setDirectSnapshotHidden(true) && target.getBatchedMeshes().length < n0);
    assert.ok(target.setDirectSnapshotHidden(false) && target.getBatchedMeshes().length === n0);
    target.clearFlatGeometryForRebuild([], new Set([0, 1])); assert.equal(target.hasDirectSnapshot(), true);
    const n1 = target.getBatchedMeshes().length;
    target.queueMeshes([{ ...pair()[0], expressId: 901, modelIndex: 1 }]); flushAll(target, gpu);
    assert.ok(target.getBatchedMeshes().length > n1);
    target.clearFlatGeometryForRebuild([], new Set([1]));
    assert.deepEqual([target.hasDirectSnapshot(), target.getBatchedMeshes().length], [false, 0]);
  });

  it('#12979 refuses a direct commit if a finalize replaced an adopted colour batch', async () => {
    const gpu = fakeGpu();
    const source = (await coldLoad([triangle(11, 0, RED), triangle(12, 2, BLUE)], gpu)).captured!;
    const target = await newScene();
    const adoption = target.adoptSceneSnapshot(await roundTrip(source.snapshot), gpu.device, gpu.pipeline);
    assert.ok(adoption);
    target.queueMeshes([triangle(900, 4, RED)]);
    flushAll(target, gpu);
    await target.finalizeStreamingAsync(gpu.device, gpu.pipeline);
    assert.deepEqual(ids(target.getBatchedMeshes()), [12, 900], 'finalize replaced the adopted red batch');

    const rev = target.getPickGeometryRevision();
    assert.equal(target.commitDirectSnapshot(adoption), false);
    assert.equal(target.getPickGeometryRevision(), rev);
    assert.equal(target.hasDirectSnapshot(), false);
    target.abandonSceneSnapshot(adoption);
    assert.deepEqual(target.getBatchedMeshes(), [], 'the caller can abandon the incomplete adoption');
  });

  it('#12979 keeps hydration available when lane picking is unavailable', async () => {
    const gpu = fakeGpu();
    const original = [triangle(11, 0, RED), triangle(12, 2, BLUE)];
    const snapshot = await roundTrip((await coldLoad(original, gpu)).captured!.snapshot);
    for (const withInstanced of [false, true]) {
      let readinessRequests = 0;
      const target = await newScene((instanced) => {
        assert.equal(instanced, withInstanced);
        readinessRequests++;
        return false;
      });
      const adoption = target.adoptSceneSnapshot(snapshot, gpu.device, gpu.pipeline);
      assert.ok(adoption);
      if (withInstanced) target.addInstancedShard(gpu.device, instShard(10, 500), 0);
      assert.equal(target.commitDirectSnapshot(adoption), false);
      assert.equal(readinessRequests, 1);
      assert.equal(target.hasDirectSnapshot(), false);
      assert.equal(target.hydrateSceneSnapshot(adoption, original), true);
      assert.deepEqual(ids(target.getBatchedMeshes()), [11, 12]);
    }
  });

  it('#12979 refuses GPU-only batches whose ids do not fit the lane pick format', async () => {
    const gpu = fakeGpu();
    const mesh = triangle(0x40000001, 0, RED);
    const snapshot = await roundTrip((await coldLoad([mesh], gpu)).captured!.snapshot);
    const target = await newScene();
    const adoption = target.adoptSceneSnapshot(snapshot, gpu.device, gpu.pipeline);
    assert.ok(adoption);
    assert.equal(target.commitDirectSnapshot(adoption), false);
    assert.equal(target.hasDirectSnapshot(), false);
    assert.equal(target.hydrateSceneSnapshot(adoption, [mesh]), true);
  });

  it('prunes only evicted models on federated rebuild when a multi-model direct snapshot spans {0, 1}', async () => {
    const gpu = fakeGpu(), base = (await coldLoad(pair(), gpu)).captured!.snapshot;
    const multi: SceneSnapshot = { ...base, batches: base.batches.map((b, i) => ({ ...b, modelIndex: i })), compactPages: [samplePage(0, 77), samplePage(1, 78)] };
    const target = await newScene(), adoption = target.adoptSceneSnapshot(await roundTrip(multi), gpu.device, gpu.pipeline);
    assert.ok(adoption && target.commitDirectSnapshot(adoption));
    target.addInstancedShard(gpu.device, instShard(10, 500), 0); target.addInstancedShard(gpu.device, instShard(20, 501), 1);
    target.clearFlatGeometryForRebuild([], new Set([0]));
    const allIds = ids(target.getBatchedMeshes());
    assert.ok(target.hasDirectSnapshot() && allIds.includes(77) && !allIds.includes(78));
    assert.deepEqual([target.getInstancedTemplates().length, target.getInstancedTemplatesOf(500).length, target.getInstancedTemplatesOf(501).length], [1, 1, 0]);
  });

  it('#14787 a retired direct snapshot is drawn until its source meshes replace it, and its instanced templates stay', async () => {
    const gpu = fakeGpu(), source = await coldLoad(pair(), gpu);
    const target = await newScene(), adoption = target.adoptSceneSnapshot(await roundTrip(source.captured!.snapshot), gpu.device, gpu.pipeline);
    assert.equal(target.retireDirectSnapshot(), false, 'nothing is committed yet');
    assert.ok(adoption && target.commitDirectSnapshot(adoption, 0));
    target.addInstancedShard(gpu.device, instShard(10, 500), 0);
    const stored = target.getBatchedMeshes().slice(), drawn = ids(stored);
    const buffers = stored.map((batch) => batch.vertexBuffer as unknown as FakeBuffer);
    assert.equal(target.retireDirectSnapshot(), true);
    assert.deepEqual([ids(target.getBatchedMeshes()), buffers.some((b) => b.destroyed)], [drawn, false], 'the picture does not change before the rebuild');
    target.clearFlatGeometryForRebuild(pair(), new Set([0]));
    assert.deepEqual([target.hasDirectSnapshot(), target.getBatchedMeshes().length, buffers.every((b) => b.destroyed)], [false, 0, true]);
    assert.equal(target.getInstancedTemplatesOf(500).length, 1, 'the model is still there');
    target.queueMeshes(pair()); flushAll(target, gpu);
    assert.deepEqual(ids(target.getBatchedMeshes()), drawn, 'each element is drawn exactly once');
    assert.equal(target.getTriangleCounts()?.get(pair()[0].expressId), source.scene.getTriangleCounts()?.get(pair()[0].expressId), 'and counted once');
  });

  it('#14787 a retired direct snapshot of a model that left takes its instanced templates with it', async () => {
    const gpu = fakeGpu(), snapshot = await roundTrip((await coldLoad(pair(), gpu)).captured!.snapshot);
    for (const clear of [(scene: Scene) => scene.clearFlatGeometryForRebuild([], new Set([1])), (scene: Scene) => scene.clearFlatGeometry()]) {
      const target = await newScene(), adoption = target.adoptSceneSnapshot(snapshot, gpu.device, gpu.pipeline);
      assert.ok(adoption && target.commitDirectSnapshot(adoption, 0));
      target.addInstancedShard(gpu.device, instShard(10, 500), 0);
      assert.equal(target.retireDirectSnapshot(), true);
      clear(target);
      assert.deepEqual([target.hasDirectSnapshot(), target.getBatchedMeshes().length, target.getInstancedTemplatesOf(500).length], [false, 0, 0]);
    }
  });

  it('#14787 a model hidden when its direct snapshot is retired follows the caller\'s hidden ids after the rebuild, drawn and queried alike', async () => {
    const gpu = fakeGpu(), snapshot = await roundTrip((await coldLoad(pair(), gpu)).captured!.snapshot);
    for (const pooled of [true, false]) {
      const target = await newScene(); if (pooled) assert.equal(target.setGpuInstancing(true, 0), true);
      const adoption = target.adoptSceneSnapshot(snapshot, gpu.device, gpu.pipeline);
      assert.ok(adoption && target.commitDirectSnapshot(adoption, 0));
      target.addInstancedShard(gpu.device, instShard(10, 500), 0);
      const pool = target.getGpuInstancePool(), drawn = new Map<number, boolean>();
      assert.equal(pool !== null, pooled);
      if (pool) {
        const setBit = pool.setVisibilityBit.bind(pool);
        pool.setVisibilityBit = (index, bit, on) => { if (bit === POOL_STATE_USER_HIDDEN) drawn.set(index, !on); setBit(index, bit, on); };
      }
      assert.ok(target.setDirectSnapshotHidden(true));
      target.setInstancedVisibility(null, null);
      if (pooled) assert.deepEqual([...drawn], [[0, false]], 'hidden with its snapshot');
      assert.equal(target.retireDirectSnapshot(), true);
      target.clearFlatGeometryForRebuild(pair(), new Set([0]));
      const hidden = new Set([500]); // what the caller passes for a hidden model that is not drawn from a snapshot
      target.setInstancedVisibility(hidden, null);
      assert.deepEqual([target.instancedMayDiscard(), pooled ? drawn.get(0) : false], [true, false], 'still hidden');
      assert.equal(target.raycast({ x: 10.2, y: 5, z: -0.2 }, { x: 0, y: -1, z: 0 }, hidden), null);
      target.setInstancedVisibility(null, null);
      assert.deepEqual([target.instancedMayDiscard(), pooled ? drawn.get(0) : true], [false, true], 'shown again');
      assert.equal(target.getInstancedTemplatesOf(500).length, 1);
    }
  });

  it('#14787 a retired snapshot of a model shown meanwhile is not left hidden on the GPU', async () => {
    const gpu = fakeGpu(), target = await newScene(); assert.equal(target.setGpuInstancing(true, 0), true);
    const adoption = target.adoptSceneSnapshot(await roundTrip((await coldLoad(pair(), gpu)).captured!.snapshot), gpu.device, gpu.pipeline);
    assert.ok(adoption && target.commitDirectSnapshot(adoption, 0));
    target.addInstancedShard(gpu.device, instShard(10, 500), 0);
    const pool = target.getGpuInstancePool()!, bits: Array<[number, boolean]> = [], setBit = pool.setVisibilityBit.bind(pool);
    pool.setVisibilityBit = (index, bit, on) => { if (bit === POOL_STATE_USER_HIDDEN) bits.push([index, on]); setBit(index, bit, on); };
    target.setDirectSnapshotHidden(true); target.setInstancedVisibility(null, null);
    target.retireDirectSnapshot(); target.clearFlatGeometryForRebuild(pair(), new Set([0]));
    target.setInstancedVisibility(null, null);
    assert.deepEqual(bits, [[0, true], [0, false]], 'the unchanged id sets are applied again');
  });

  it('#14787 a rebuild that fails keeps the retired picture, and the next one replaces it', async () => {
    const gpu = fakeGpu(), target = await newScene();
    const adoption = target.adoptSceneSnapshot(await roundTrip((await coldLoad(pair(), gpu)).captured!.snapshot), gpu.device, gpu.pipeline);
    assert.ok(adoption && target.commitDirectSnapshot(adoption, 0));
    target.addInstancedShard(gpu.device, instShard(10, 500), 0);
    target.retainInstancedOccurrence(500, 0).setSuppressed(true);
    const drawn = target.getBatchedMeshes().slice(), buffers = drawn.map((batch) => batch.vertexBuffer as unknown as FakeBuffer);
    assert.equal(target.retireDirectSnapshot(), true);
    const queue = gpu.device.queue, write = queue.writeBuffer;
    let failures = 1;
    queue.writeBuffer = ((...args: Parameters<typeof write>) => { if (failures-- > 0) throw new Error('buffer upload failure'); return write.apply(queue, args); }) as typeof write;
    for (const clear of [() => target.clearFlatGeometryForRebuild(pair(), new Set([0])), () => target.clearFlatGeometry()]) {
      failures = 1;
      assert.throws(clear, /buffer upload failure/);
      assert.deepEqual([target.hasDirectSnapshot(), buffers.some((b) => b.destroyed)], [true, false]);
      assert.ok(target.getBatchedMeshes().length === drawn.length && target.getBatchedMeshes().every((batch, i) => batch === drawn[i]));
    }
    target.clearFlatGeometryForRebuild(pair(), new Set([0]));
    assert.deepEqual([target.hasDirectSnapshot(), target.getBatchedMeshes().length, buffers.every((b) => b.destroyed)], [false, 0, true]);
    assert.equal(target.getInstancedTemplatesOf(500).length, 1);
  });

  it('applies model translation once across adoption, commitDirect, reassignment, and lodParts, and reports recovery failure', async () => {
    const gpu = fakeGpu(), withPage: SceneSnapshot = { ...(await coldLoad(pair(), gpu)).captured!.snapshot, compactPages: [samplePage(0, 77)] };
    const same = await newScene(), ad0 = same.adoptSceneSnapshot(await roundTrip(withPage), gpu.device, gpu.pipeline)!;
    const p0 = same.getBatchedMeshes().find((b) => b.expressIds.includes(77))!, baseX = p0.origin![0], partX = p0.lodParts![0].bounds.min[0];
    assert.ok(same.setModelTranslation(0, [20, 0, 0]) && same.commitDirectSnapshot(ad0, 0));
    const p1 = same.getBatchedMeshes().find((b) => b.expressIds.includes(77))!;
    assert.deepEqual([p1.origin![0] - baseX, p1.lodParts![0].bounds.min[0] - partX], [20, 20]);
    assert.ok(same.setModelTranslation(0, [30, 0, 0]));
    assert.deepEqual([p1.origin![0] - baseX, p1.lodParts![0].bounds.min[0] - partX], [30, 30]);
    const target = await newScene(); assert.ok(target.setModelTranslation(1, [20, 0, 0]));
    const ad1 = target.adoptSceneSnapshot(await roundTrip(withPage), gpu.device, gpu.pipeline)!;
    assert.ok(target.commitDirectSnapshot(ad1, 1));
    const moved = target.getBatchedMeshes().find((b) => b.expressIds.includes(77))!;
    assert.deepEqual([moved.origin![0] - baseX, moved.lodParts![0].bounds.min[0] - partX], [20, 20]);
    target.addInstancedShard(gpu.device, instShard(0, 500), 1); target.clearFlatGeometryForRebuild([], new Set([1]));
    assert.ok(target.hasDirectSnapshot() && target.setModelTranslation(1, [25, 0, 0]));
    assert.deepEqual([moved.origin![0] - baseX, moved.lodParts![0].bounds.min[0] - partX], [25, 25]);
    assert.ok(target.setDirectSnapshotHidden(true));
    assert.deepEqual([target.getBatchedMeshes().length, target.getInstancedTemplates().length, target.getInstancedTemplatesOf(500).length], [0, 0, 0]);
    assert.ok(target.setDirectSnapshotHidden(false) && target.getBatchedMeshes().length > 0 && target.getInstancedTemplates().length === 1);
    assert.deepEqual(target.prepareDeviceRecovery(), { ok: false, reason: 'cpu-geometry-released' });
  });

  it('retains undestroyed compact-page buffers across setQuantizedBatches(false -> true) and preserves high-id anchors', async () => {
    const gpu = fakeGpu(), base = (await coldLoad(pair(), gpu)).captured!.snapshot, page = samplePage(0, 77);
    const target = await newScene(), adoption = target.adoptSceneSnapshot(await roundTrip({ ...base, compactPages: [page] }), gpu.device, gpu.pipeline);
    assert.ok(adoption && target.commitDirectSnapshot(adoption, 0));
    const n0 = target.getBatchedMeshes().length, retained = target.getBatchedMeshes().find((b) => b.expressIds.includes(77))!;
    const vBuf = retained.vertexBuffer as unknown as FakeBuffer, iBuf = retained.indexBuffer as unknown as FakeBuffer, expectedVerts = Uint8Array.from(vBuf.data);
    target.setQuantizedBatches(false);
    assert.deepEqual([target.getBatchedMeshes().length, target.getCompactStats(), vBuf.destroyed, iBuf.destroyed], [n0 - 1, null, false, false]);
    target.setQuantizedBatches(true);
    assert.deepEqual([target.getBatchedMeshes().length, target.getCompactStats()?.paged, vBuf.destroyed, iBuf.destroyed, vBuf.data], [n0, 1, false, false, expectedVerts]);
    const highId = 16_777_217, highVerts = new Uint8Array(36), highDv = new DataView(highVerts.buffer);
    for (let v = 0; v < 3; v++) highDv.setUint32(v * 12 + 8, highId & 0x00FFFFFF, true);
    const highTarget = await newScene();
    assert.ok(highTarget.adoptSceneSnapshot(await roundTrip({ ...base, compactPages: [{ ...page, expressIds: new Uint32Array([highId]), vertexData: highVerts }] }), gpu.device, gpu.pipeline));
    const compactBatch = highTarget.getBatchedMeshes().find((b) => b.expressIds.includes(highId))!;
    const uploadedLane = new DataView((compactBatch.vertexBuffer as unknown as FakeBuffer).data.buffer).getUint32(8, true);
    assert.deepEqual([batchEntityIdAnchor(compactBatch), resolveLaneEntityId(batchEntityIdAnchor(compactBatch)!, uploadedLane)], [highId, highId]);
  });

  it('hides only the direct-snapshot model in GpuInstancePool, raycast, snapOccurrences, and refineLaneHit when two models share an expressId', async () => {
    const gpu = fakeGpu(), target = await newScene(); assert.equal(target.setGpuInstancing(true, 0), true);
    const adoption = target.adoptSceneSnapshot(await roundTrip((await coldLoad(pair(), gpu)).captured!.snapshot), gpu.device, gpu.pipeline);
    assert.ok(adoption && target.commitDirectSnapshot(adoption, 0));
    target.addInstancedShard(gpu.device, instShard(10, 500), 0); target.addInstancedShard(gpu.device, instShard(100, 500), 1);
    target.addMeshData({ ...triangle(500, 10, BLUE), modelIndex: 1, positions: new Float32Array([10, 0, -2, 11, 0, -2, 10, 1, -2]) });
    const pool = target.getGpuInstancePool()!, bitCalls: Array<[number, number, boolean]> = [], origSetBit = pool.setVisibilityBit.bind(pool);
    pool.setVisibilityBit = (idx: number, bit: number, on: boolean) => { bitCalls.push([idx, bit, on]); origSetBit(idx, bit, on); };
    const residentBefore = target.getResidentGpuBytes().total;
    assert.ok(target.setDirectSnapshotHidden(true) && target.getResidentGpuBytes().total === residentBefore);
    target.setInstancedVisibility(null, null); assert.deepEqual(bitCalls, [[0, POOL_STATE_USER_HIDDEN, true]]);
    assert.deepEqual([[...target.snapOccurrences()].filter(Boolean).length, target.getVisibleInstancedMeshDataPieces(500)?.length], [1, 1]);
    assert.equal(refineLaneHit(target, { expressId: 500 }, { origin: { x: 10.2, y: 0.2, z: 5 }, direction: { x: 0, y: 0, z: -1 } }, undefined, null).modelIndex, 1);
    assert.deepEqual([target.raycast({ x: 10.2, y: 5, z: -0.2 }, { x: 0, y: -1, z: 0 }), target.raycast({ x: 100.2, y: 5, z: -0.2 }, { x: 0, y: -1, z: 0 })?.expressId], [null, 500]);
    target.releaseGeometryData();
    assert.deepEqual([target.raycast({ x: 10.2, y: 5, z: -0.2 }, { x: 0, y: -1, z: 0 }), target.raycast({ x: 100.2, y: 5, z: -0.2 }, { x: 0, y: -1, z: 0 })?.expressId], [null, 500]);
    bitCalls.length = 0; assert.ok(target.setDirectSnapshotHidden(false));
    target.setInstancedVisibility(null, null); assert.deepEqual(bitCalls, [[0, POOL_STATE_USER_HIDDEN, false]]);
    const revBeforeClear = target.getPickGeometryRevision(); target.clearDirectSnapshot();
    assert.ok(target.getPickGeometryRevision() > revBeforeClear);
  });
});
