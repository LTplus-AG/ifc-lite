/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Phase 2 of GPU-driven instancing: the pool is requested, not forced. It engages once a load holds
// `minOccurrences` instanced occurrences (taking over the templates already uploaded), sizes its tables
// to need, and a draw group's templates share one base mesh.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DecodedInstancedShard } from '@ifc-lite/geometry';
import { Scene } from './scene.js';
import { GpuInstancePool } from './gpu-instance-pool.js';
import { DrawGroups } from './gpu-instance-groups.js';
import { SceneInstancePool } from './scene-gpu-instancing.js';
import { POOL_STATE_HIDDEN, POOL_STATE_SELECTED, POOL_STATE_USER_HIDDEN } from './gpu-instance-cull.js';
import { INSTANCE_FLAGS_OFFSET, INSTANCE_FLAG_HIDDEN } from './instanced-render.js';
import type { InstancedOccurrence } from './scene-instance-types.js';

/** Pool capacity step (`POOL_CAPACITY_STEP` in gpu-instance-groups.ts); a literal so the test loads against main for the revert oracle; keep it equal to the source constant. */
const POOL_CAPACITY_STEP = 4096;

const host = globalThis as Record<string, unknown>;
host.GPUBufferUsage ??= { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 };
host.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };

interface FakeBuffer { size: number; label?: string; destroyed: boolean; destroy(): void }

function device(): { device: GPUDevice; buffers: FakeBuffer[] } {
  const buffers: FakeBuffer[] = [];
  const d = {
    limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 },
    createBuffer: ({ size, label }: GPUBufferDescriptor) => {
      const b: FakeBuffer = { size, label, destroyed: false, destroy() { b.destroyed = true; } };
      buffers.push(b);
      return Object.assign(b, { getMappedRange: () => new ArrayBuffer(size), unmap() {} });
    },
    createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}), createShaderModule: () => ({}), createComputePipeline: () => ({}),
    createBindGroup: () => ({}), pushErrorScope() {}, popErrorScope: async () => null,
    createCommandEncoder: () => ({ copyBufferToBuffer() {}, finish: () => ({}) }),
    queue: { submit() {}, writeBuffer() {} },
  } as unknown as GPUDevice;
  return { device: d, buffers };
}

/** One template (a unit triangle) with `n` occurrences for ids `firstId..` at x = 3 * id (keyed when `key` is given). */
function shard(n: number, firstId: number, key?: string): DecodedInstancedShard {
  return {
    templates: [{
      expressId: 0, color: [0.2, 0.3, 0.4, 1], origin: [0, 0, 0],
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
    }],
    instances: Array.from({ length: n }, (_, i) => ({ templateIndex: 0, entityId: firstId + i, color: [0.4, 0.5, 0.6, 1] as [number, number, number, number],
      transform: new Float32Array([1, 0, 0, 3 * (firstId + i), 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) })),
    carriesItemIds: false,
    ...(key !== undefined ? { templateKeys: [key] } : {}),
  } as unknown as DecodedInstancedShard;
}

type Internals = { instancedTemplates: ({ vertexBuffer: FakeBuffer; indexBuffer: FakeBuffer; instanceBuffer: FakeBuffer; rteDeltas: { buffer: FakeBuffer } } | undefined)[] };

describe('adaptive GPU instance pool', () => {
  it('#14787 retries every pool upload even when the CPU already has the requested pose', () => {
    function run(fail: number) {
      const scene = new Scene(), { device: d } = device();
      scene.setGpuInstancing(true, 0);
      scene.addInstancedShard(d, shard(2, 10), 0);
      scene.addInstancedShard(d, shard(2, 20), 0);
      const writes = new Map<string, number[]>();
      let step = 0;
      d.queue.writeBuffer = (buffer, offset, data, start = 0, size) => {
        if (++step === fail) throw new RangeError('upload');
        const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
        writes.set(`${buffer.label}:${offset}`, [...bytes.subarray(start, size === undefined ? undefined : start + size)]);
      };
      const move = () => scene.setModelTranslation(0, [7, 0, 0]);
      if (fail) assert.throws(move, /upload/);
      assert.ok(move());
      assert.equal(move(), false);
      return { writes, boxes: [10, 11, 20, 21].map(id => scene.getEntityBoundingBox(id)) };
    }
    const expected = run(0);
    assert.equal(expected.writes.size, 4);
    for (let step = 1; step <= 4; step++) assert.deepEqual(run(step), expected, `upload ${step}`);
  });

  it('stays on the per-template path below the threshold: no pool, no tables', () => {
    const scene = new Scene();
    const { device: d } = device();
    assert.equal(scene.setGpuInstancing(true, 10), true);
    scene.addInstancedShard(d, shard(4, 100), 0);
    assert.ok(scene.getGpuInstancePool() === null);
    const stats = scene.getInstancingStats();
    assert.deepEqual([stats.requested, stats.engaged, stats.occurrences, stats.poolCapacity], [true, false, 4, 0]);
    const t = (scene as unknown as Internals).instancedTemplates[0]!;
    assert.equal(t.instanceBuffer.size, 4 * 88, 'per-template records');
  });

  it('engages when a load crosses the threshold, moving the uploaded templates into the pool with their selection', () => {
    const scene = new Scene();
    const { device: d } = device();
    scene.setGpuInstancing(true, 6);
    scene.addInstancedShard(d, shard(4, 100), 0);
    scene.setInstancedSelection(new Set([101]));
    const first = (scene as unknown as Internals).instancedTemplates[0]!;
    const records = first.instanceBuffer, deltas = first.rteDeltas.buffer;
    scene.addInstancedShard(d, shard(4, 200), 0);
    const pool = scene.getGpuInstancePool();
    assert.ok(pool, 'engaged');
    assert.equal(pool.occurrenceCount, 8, 'the migrated and the crossing shard\'s occurrences');
    assert.ok(records.destroyed && deltas.destroyed, 'the migrated template\'s own records and delta stream are freed');
    assert.equal(first.instanceBuffer.size, 16, 'a stand-in');
    const second = (scene as unknown as Internals).instancedTemplates[1]!;
    assert.equal(second.vertexBuffer, first.vertexBuffer, 'identical geometry: one shared base mesh');
    const state = (pool as unknown as { state: Uint32Array }).state;
    assert.equal(state[1]! & POOL_STATE_SELECTED, POOL_STATE_SELECTED, 'selection recorded before engagement carries over');
    assert.equal(state[0]! & POOL_STATE_SELECTED, 0);
    const gpu = scene.getResidentGpuBytes();
    assert.equal(second.instanceBuffer, first.instanceBuffer, 'one shared stand-in');
    assert.equal(gpu.instanced, pool.gpuBytes() + first.instanceBuffer.size + first.vertexBuffer.size + first.indexBuffer.size, 'the shared base mesh and stand-in are counted once');
  });

  it('#12980 engages before the first upload when the occurrences known to follow reach the threshold', () => {
    const scene = new Scene();
    const { device: d, buffers } = device();
    scene.setGpuInstancing(true, 6);
    scene.addInstancedShard(d, shard(4, 100), 0, 4);
    const pool = scene.getGpuInstancePool();
    assert.ok(pool, 'engaged by the first shard: a stored scene is uploaded once, never migrated');
    assert.equal(pool.occurrenceCount, 4);
    const live = buffers.filter((b) => !b.destroyed);
    scene.addInstancedShard(d, shard(4, 200), 0, 0);
    assert.equal(scene.getGpuInstancePool(), pool, 'the later shard joins the same pool');
    assert.equal(pool.occurrenceCount, 8);
    assert.equal(scene.getInstancingStats().seen, 8, 'announced occurrences are counted once, when they upload');
    assert.ok(live.every((b) => !b.destroyed), 'no table was replaced for the later shard');
    assert.ok(buffers.filter((b) => !b.destroyed).length <= live.length + 2);
  });

  it('#12980 a load whose announced occurrences stay below the threshold keeps the per-template path', () => {
    const scene = new Scene();
    const { device: d } = device();
    scene.setGpuInstancing(true, 10);
    scene.addInstancedShard(d, shard(4, 100), 0, 4);
    scene.addInstancedShard(d, shard(4, 200), 0, 0);
    assert.ok(scene.getGpuInstancePool() === null);
  });

  it('a scene clear waits for the next load\'s threshold again; a release blocks engagement', () => {
    const scene = new Scene();
    const { device: d } = device();
    scene.setGpuInstancing(true, 6);
    scene.addInstancedShard(d, shard(8, 100), 0);
    assert.ok(scene.getGpuInstancePool());
    scene.clear();
    assert.equal(scene.getInstancingStats().engaged, false);
    scene.addInstancedShard(d, shard(4, 100), 0);
    scene.releaseInstancedCpuGeometry();
    scene.addInstancedShard(d, shard(4, 200), 0);
    assert.ok(scene.getGpuInstancePool() === null, 'templates without CPU geometry cannot be grouped');
  });

  it('removing a model keeps a base mesh another model\'s template still draws', () => {
    const scene = new Scene();
    const { device: d } = device();
    scene.setGpuInstancing(true, 0);
    scene.addInstancedShard(d, shard(2, 100), 0);
    scene.addInstancedShard(d, shard(2, 200), 1);
    const [a, b] = (scene as unknown as Internals).instancedTemplates;
    assert.equal(a!.vertexBuffer, b!.vertexBuffer);
    scene.removeInstancedTemplatesForModel(0);
    assert.equal(b!.vertexBuffer.destroyed, false);
    scene.removeInstancedTemplatesForModel(1);
    assert.equal(b!.vertexBuffer.destroyed, true, 'the last member frees it');
  });

  it('pooled templates share one stand-in buffer, which no template removal frees', () => {
    const scene = new Scene();
    const { device: d, buffers } = device();
    scene.setGpuInstancing(true, 6);
    scene.addInstancedShard(d, shard(4, 100), 0);
    scene.addInstancedShard(d, shard(4, 200), 1); // engages: the first template migrates
    scene.addInstancedShard(d, shard(4, 300), 1); // uploads straight to the pool
    const [a, b, c] = (scene as unknown as Internals).instancedTemplates;
    const standIn = a!.instanceBuffer;
    for (const t of [a, b, c]) assert.ok(t!.instanceBuffer === standIn && t!.rteDeltas.buffer === standIn, 'one shared stand-in, not two buffers per template');
    assert.equal(buffers.filter((x) => x.label === 'instanced-pool-standin').length, 1);
    scene.removeInstancedTemplatesForModel(1);
    assert.equal(standIn.destroyed, false, 'the survivor still holds it');
  });

  it('an override applied before engagement and cleared after it restores the record colour', () => {
    const scene = new Scene();
    const { device: d } = device();
    scene.setGpuInstancing(true, 6);
    scene.addInstancedShard(d, shard(4, 100), 0);
    scene.setInstancedColorOverrides(new Map([[101, [1, 0, 0, 1] as [number, number, number, number]]]));
    scene.addInstancedShard(d, shard(4, 200), 0); // engages
    const pool = scene.getGpuInstancePool()!;
    const cpu = (scene as unknown as { instancedTemplateCpu: { instanceData: ArrayBuffer }[] }).instancedTemplateCpu[0]!;
    const colour = new Float32Array(cpu.instanceData, 88 + 68, 4); // occurrence 1's colour lane
    assert.deepEqual([...colour].map((c) => Math.round(c * 10) / 10), [0.4, 0.5, 0.6, 1], 'the pool\'s source record is the original colour');
    const state = (pool as unknown as { state: Uint32Array }).state;
    const paletteIndex = state[1]! >>> 16;
    assert.notEqual(paletteIndex, 0, 'the override lives in the palette');
    let paletteWrite: number[] | undefined;
    d.queue.writeBuffer = (buffer, _offset, data) => {
      if (buffer.label !== 'gpu-instance-pool-meta' || !(data instanceof Uint32Array)) return;
      // This fixture has fewer than four groups, so the palette starts after four layout words.
      paletteWrite = [...new Float32Array(data.buffer, data.byteOffset + (4 + 4 * paletteIndex) * 4, 4)];
    };
    pool.flush();
    assert.deepEqual(paletteWrite, [1, 0, 0, 1]);
    scene.setInstancedColorOverrides(null);
    assert.equal(state[1]! >>> 16, 0, 'cleared: back to the record\'s own colour');
  });

  it('does not engage when the load would not fit the device\'s pool tables', () => {
    const scene = new Scene();
    const { device: d } = device();
    (d as unknown as { limits: Record<string, number> }).limits = { maxBufferSize: 5 * 88, maxStorageBufferBindingSize: 5 * 88 };
    scene.setGpuInstancing(true, 6);
    scene.addInstancedShard(d, shard(4, 100), 0);
    scene.addInstancedShard(d, shard(4, 200), 0);
    assert.ok(scene.getGpuInstancePool() === null, 'every template keeps drawing on the per-template path');
  });

  it('keeps later shards drawable when an engaged pool reaches its device limit (#13106)', () => {
    const scene = new Scene();
    const { device: d } = device();
    (d as unknown as { limits: Record<string, number> }).limits = { maxBufferSize: 6 * 88, maxStorageBufferBindingSize: 6 * 88 };
    scene.setGpuInstancing(true, 4);
    scene.addInstancedShard(d, shard(4, 100), 0);
    scene.addInstancedShard(d, shard(4, 200), 1);
    const [pooled, overflow] = scene.getInstancedTemplates();
    assert.equal(scene.getGpuInstancePool()?.occurrenceCount, 4);
    assert.notEqual(pooled!.poolGroup, undefined);
    assert.equal(overflow!.poolGroup, undefined);
    assert.notEqual(overflow!.instanceBuffer, pooled!.instanceBuffer);
    assert.ok(overflow!.rteDeltas.scratch.length > 0);
    const cpu = (scene as unknown as { instancedTemplateCpu: { instanceData: ArrayBuffer }[] }).instancedTemplateCpu[1]!;
    const directHidden = () => new DataView(cpu.instanceData).getUint32(INSTANCE_FLAGS_OFFSET, true) & INSTANCE_FLAG_HIDDEN;
    scene.setInstancedVisibility(new Set([200]), null);
    assert.equal(directHidden(), INSTANCE_FLAG_HIDDEN);
    assert.equal(scene.instancedMayDiscard(), true);
    scene.setInstancedVisibility(null, new Set([100]));
    assert.equal(directHidden(), INSTANCE_FLAG_HIDDEN);
    scene.setInstancedVisibility(null, null);
    assert.equal(directHidden(), 0);
    assert.equal(scene.instancedMayDiscard(), false);
    assert.equal(scene.getInstancingStats().occurrences, 8);
    scene.removeMeshesForEntity(200);
    assert.equal(scene.getInstancingStats().occurrences, 7);
  });

  it('uses the default threshold for a non-finite override (#13106)', () => {
    const pool = new SceneInstancePool();
    pool.setEnabled(true, false, NaN);
    assert.equal(pool.wantsEngage(16_383), false);
    assert.equal(pool.wantsEngage(1), true);
  });

  it('retries engagement after the pending upload scope settles without another shard (#13106)', async () => {
    const pool = new SceneInstancePool();
    pool.setEnabled(true, false, 2);
    const batch: Record<"onGpuConfirmed" | "onGpuRejected" | "onSubmitFailed", Array<() => void>> = { onGpuConfirmed: [], onGpuRejected: [], onSubmitFailed: [] };
    let shouldEngage = false;
    pool.trackUpload(batch, () => { shouldEngage = pool.wantsEngage(0); });
    assert.equal(pool.wantsEngage(2), false);
    for (const recover of batch.onGpuRejected) recover();
    await Promise.resolve();
    assert.equal(shouldEngage, true);
    assert.equal(pool.stats().seen, 2);
  });

  it('ignores pending completions and queued retries from a cleared scene (#13106)', async () => {
    const pool = new SceneInstancePool();
    pool.setEnabled(true, false, 2);
    function makeBatch() {
      return { onGpuConfirmed: [] as Array<() => void>, onGpuRejected: [] as Array<() => void>, onSubmitFailed: [] as Array<() => void> };
    }
    const queued = makeBatch();
    const stale = makeBatch();
    const current = makeBatch();
    let retries = 0;
    const countRetry = () => { retries++; };
    pool.trackUpload(queued, countRetry);
    queued.onGpuConfirmed.forEach(settle => settle());
    pool.trackUpload(stale, countRetry);

    pool.reset();
    assert.equal(pool.wantsEngage(2), true, 'a cleared upload cannot fence a new load');
    pool.trackUpload(current, countRetry);
    stale.onGpuRejected.forEach(settle => settle());
    await Promise.resolve();
    assert.equal(retries, 0);
    assert.equal(pool.wantsEngage(0), false, 'the current upload still owns the fence');

    current.onGpuConfirmed.forEach(settle => settle());
    await Promise.resolve();
    assert.equal(retries, 1);
    assert.equal(pool.wantsEngage(0), true);
  });

  it('excludes tombstones from engagement but keeps their slots in the fit check (#13106)', () => {
    const scene = new Scene();
    const { device: d } = device();
    scene.setGpuInstancing(true, 5);
    scene.addInstancedShard(d, shard(4, 100), 0);
    scene.removeMeshesForEntity(100);
    scene.addInstancedShard(d, shard(1, 200), 0);
    assert.ok(scene.getGpuInstancePool() === null);
    assert.equal(scene.getInstancingStats().seen, 4);
    (d as unknown as { limits: Record<string, number> }).limits = { maxBufferSize: 5 * 88, maxStorageBufferBindingSize: 5 * 88 };
    scene.addInstancedShard(d, shard(1, 201), 0);
    assert.ok(scene.getGpuInstancePool() === null, 'all six slots must fit even with one tombstone');
  });

  it('counts live occurrences: a removed model no longer counts toward the threshold', () => {
    const scene = new Scene();
    const { device: d } = device();
    scene.setGpuInstancing(true, 6);
    scene.addInstancedShard(d, shard(4, 100), 0);
    scene.removeInstancedTemplatesForModel(0);
    scene.addInstancedShard(d, shard(4, 200), 1);
    assert.ok(scene.getGpuInstancePool() === null);
    assert.equal(scene.getInstancingStats().seen, 4);
  });

  it('counts occurrences toward the threshold only while requested and not engaged', () => {
    const pool = new SceneInstancePool();
    assert.equal(pool.wantsEngage(1e6), false, 'not requested');
    pool.setEnabled(true, false, 10);
    assert.equal(pool.wantsEngage(5), false);
    assert.equal(pool.wantsEngage(5), true);
  });
});

describe('keyed slots handed to the pool mid-load (joint policy)', () => {
  const pick = (scene: Scene, x: number, hidden?: Set<number>) => scene.raycast({ x: x + 0.2, y: 2, z: -0.2 }, { x: 0, y: -1, z: 0 }, hidden)?.expressId ?? null;
  const poolIndex = (scene: Scene, id: number) => (scene as unknown as { instancedEntityMap: Map<number, InstancedOccurrence[]> }).instancedEntityMap.get(id)![0]!.poolIndex!;

  it('seals the open slot, moves its records into the pool and keeps pick, hide and highlight on them', () => {
    const scene = new Scene();
    const { device: d } = device();
    scene.setGpuInstancing(true, 25);
    scene.addInstancedShard(d, shard(10, 100, '21:7'), 0); // ids 100..109 at x = 300 .. 327
    scene.addInstancedShard(d, shard(10, 200, '21:7'), 0);
    assert.equal(scene.getInstancedTemplates().length, 1, 'one keyed slot before the pool engages');
    assert.ok(scene.getGpuInstancePool() === null);
    scene.setInstancedSelection(new Set([105]));
    const hidden = new Set([107]);
    scene.setInstancedVisibility(hidden, null);
    scene.addInstancedShard(d, shard(10, 300, '21:7'), 0); // 30 >= 25: engages
    const pool = scene.getGpuInstancePool();
    assert.ok(pool, 'engaged');
    assert.equal(pool.occurrenceCount, 30);
    const [slot, late] = scene.getInstancedTemplates();
    assert.equal(slot!.instanceCount, 20, 'the sealed slot holds its live count, not its capacity');
    assert.equal(late!.vertexBuffer, slot!.vertexBuffer, 'the record after engagement joins the slot\'s draw group and base mesh');
    assert.equal(late!.poolGroup, slot!.poolGroup);
    scene.setInstancedVisibility(hidden, null); // the next frame's sync
    pool.flush();
    const state = (pool as unknown as { state: Uint32Array }).state;
    assert.equal(state[poolIndex(scene, 105)]! & POOL_STATE_SELECTED, POOL_STATE_SELECTED, 'highlight carried over');
    assert.equal(state[poolIndex(scene, 107)]! & (POOL_STATE_HIDDEN | POOL_STATE_USER_HIDDEN), POOL_STATE_USER_HIDDEN, 'hide moved to the pool\'s user bit, not a stuck record tombstone');
    hidden.clear();
    scene.setInstancedVisibility(hidden, null);
    assert.equal(state[poolIndex(scene, 107)]! & (POOL_STATE_HIDDEN | POOL_STATE_USER_HIDDEN), 0, 'and unhides');
    assert.equal(pick(scene, 3 * 105), 105, 'a moved record still picks');
    assert.equal(pick(scene, 3 * 107, new Set([107])), null);
    assert.equal(pick(scene, 3 * 102), 102);
  });
});

describe('GPU instance pool sizing', () => {
  const geometry = { vertexBuffer: {} as GPUBuffer, indexBuffer: {} as GPUBuffer, indexCount: 3, positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) };
  it('sizes its tables to need and gives growth slack back on trim', () => {
    const pool = new GpuInstancePool(device().device);
    pool.addTemplate(0, pool.allocate(10), geometry, new ArrayBuffer(10 * 88), new Float64Array(30), new Float32Array(10));
    assert.equal(pool.stats().poolCapacity, POOL_CAPACITY_STEP, 'one step, not a fixed 64k floor');
    const n = 3 * POOL_CAPACITY_STEP + 1;
    pool.addTemplate(1, pool.allocate(n), geometry, new ArrayBuffer(n * 88), new Float64Array(n * 3), new Float32Array(n));
    assert.equal(pool.stats().poolCapacity, 4 * POOL_CAPACITY_STEP);
    const m = POOL_CAPACITY_STEP;
    pool.addTemplate(2, pool.allocate(m), geometry, new ArrayBuffer(m * 88), new Float64Array(m * 3), new Float32Array(m));
    assert.equal(pool.stats().poolCapacity, 6 * POOL_CAPACITY_STEP, '1.5x growth');
    pool.trim();
    assert.equal(pool.stats().poolCapacity, 5 * POOL_CAPACITY_STEP, 'trimmed to the ids in use, rounded to a step');
  });

  it('gives a freed tail back: trim shrinks after the last template goes', () => {
    const pool = new GpuInstancePool(device().device);
    const n = 3 * POOL_CAPACITY_STEP;
    pool.addTemplate(0, pool.allocate(10), geometry, new ArrayBuffer(10 * 88), new Float64Array(30), new Float32Array(10));
    pool.addTemplate(1, pool.allocate(n), geometry, new ArrayBuffer(n * 88), new Float64Array(n * 3), new Float32Array(n));
    pool.removeTemplate(1);
    assert.equal(pool.occurrenceCount, 10);
    pool.trim();
    assert.equal(pool.stats().poolCapacity, POOL_CAPACITY_STEP);
    assert.equal(pool.allocate(5), 10, 'the next allocation continues at the new end');
  });

  it('draw group members share the first member\'s base mesh; the last leaver frees it', () => {
    const groups = new DrawGroups();
    const a = { ...geometry, vertexBuffer: { a: 1 } as unknown as GPUBuffer }, b = { ...geometry, vertexBuffer: { b: 1 } as unknown as GPUBuffer };
    const g = groups.join(0, a, 1);
    assert.equal(groups.join(1, b, 1), g);
    assert.equal(groups.at(g)!.members[0]!.vertexBuffer, a.vertexBuffer);
    assert.equal(groups.leave(g, 0), false);
    assert.equal(groups.at(g)!.members[0]!.vertexBuffer, a.vertexBuffer, 'the survivor draws with the shared mesh');
    assert.equal(groups.leave(g, 1), true);
  });

  it('recovers templates back to per-template buffers when compute-pipeline validation fails asynchronously', async () => {
    let recoveredRedraws = 0;
    const scene = new Scene(() => { recoveredRedraws++; });
    const { device: base } = device();
    let inComputeScope = false;
    let resolveComputeScope!: (err: GPUError | null) => void;
    const rejectingDevice = Object.assign(Object.create(base), {
      createComputePipeline: () => { inComputeScope = true; return {}; },
      popErrorScope: () => {
        if (!inComputeScope) return Promise.resolve(null);
        inComputeScope = false;
        return new Promise<GPUError | null>((resolve) => { resolveComputeScope = resolve; });
      },
    }) as GPUDevice;
    scene.setGpuInstancing(true, 6);
    scene.addInstancedShard(rejectingDevice, shard(4, 100), 0);
    scene.setInstancedSelection(new Set([101]));
    scene.addInstancedShard(rejectingDevice, shard(4, 200), 0);
    assert.ok(scene.getGpuInstancePool(), 'pool engaged before async validation resolves');
    // Even if CPU vertex release is requested before popErrorScope settles, recovery keeps CPU vertices until validated.
    scene.releaseInstancedCpuGeometry();

    resolveComputeScope({ message: 'simulated compute pipeline rejection' } as GPUError);
    await new Promise((r) => setTimeout(r, 10));

    assert.ok(scene.getGpuInstancePool() === null, 'rejected pool must be disabled and destroyed');
    assert.ok(recoveredRedraws >= 1, 'recovery must request a redraw');
    const templates = (scene as unknown as Internals).instancedTemplates;
    const cpu = (scene as unknown as { instancedTemplateCpu: Array<{ positions: Float32Array; indices: Uint32Array } | undefined> }).instancedTemplateCpu;
    const t0 = templates[0]!, t1 = templates[1]!;
    assert.equal((t0 as unknown as { poolGroup?: number }).poolGroup, undefined);
    assert.equal((t1 as unknown as { poolGroup?: number }).poolGroup, undefined);
    assert.equal(t0.instanceBuffer.size, 4 * 88, 'template 0 restored per-template instance buffer');
    assert.equal(t1.instanceBuffer.size, 4 * 88, 'template 1 restored per-template instance buffer');
    assert.equal(t0.instanceBuffer.destroyed, false);
    assert.equal(t1.instanceBuffer.destroyed, false);
    assert.notEqual(t0.vertexBuffer, t1.vertexBuffer, 'shared base mesh must be unshared for independent per-template lifecycle');
    assert.equal(cpu[0]!.positions.length, 0, 'deferred CPU geometry release must finish on template 0 after successful fallback');
    assert.equal(cpu[1]!.positions.length, 0, 'deferred CPU geometry release must finish on template 1 after successful fallback');

    // Subsequent loads on the same rejected device stay on the per-template path.
    scene.clear();
    scene.setGpuInstancing(true, 2);
    scene.addInstancedShard(rejectingDevice, shard(4, 300), 0);
    assert.ok(scene.getGpuInstancePool() === null, 'previously rejected device must not re-engage broken pool');
  });

  it('keeps templates uncorrupted, cleans up staged allocations, preserves shared base meshes on model removal, and routes to device recovery when fallback allocation fails', async () => {
    const recoveryFailures: unknown[] = [];
    const scene = new Scene(() => {}, undefined, (err) => { recoveryFailures.push(err); });
    const { device: base, buffers } = device();
    let inComputeScope = false;
    let resolveComputeScope!: (err: GPUError | null) => void;
    let failOnCreateCount = -1;
    let createCallsAfterScope = 0;
    const failingDevice = Object.assign(Object.create(base), {
      createComputePipeline: () => { inComputeScope = true; return {}; },
      popErrorScope: () => {
        if (!inComputeScope) return Promise.resolve(null);
        inComputeScope = false;
        return new Promise<GPUError | null>((resolve) => { resolveComputeScope = resolve; });
      },
      createBuffer: (desc: GPUBufferDescriptor) => {
        if (failOnCreateCount > 0) {
          createCallsAfterScope++;
          if (createCallsAfterScope === failOnCreateCount) throw new Error('simulated OOM on 3rd fallback buffer');
        }
        return base.createBuffer(desc);
      },
    }) as GPUDevice;
    scene.setGpuInstancing(true, 6);
    // Two models sharing byte-identical geometry merge into one pool draw group (shared vertexBuffer).
    scene.addInstancedShard(failingDevice, shard(4, 100), 0);
    scene.addInstancedShard(failingDevice, shard(4, 200), 1);
    assert.ok(scene.getGpuInstancePool(), 'pool engaged across model 0 and model 1');
    scene.releaseInstancedCpuGeometry();

    const buffersBeforeFallback = buffers.length;
    // Fail on the 3rd fallback allocation (after template 0's instanceBuffer + rteDeltas succeed).
    failOnCreateCount = 3;
    resolveComputeScope({ message: 'simulated compute pipeline rejection' } as GPUError);
    await new Promise((r) => setTimeout(r, 10));
    failOnCreateCount = -1;

    assert.equal(recoveryFailures.length, 1, 'unrecoverable fallback allocation failure must route to device recovery');
    assert.ok(scene.getGpuInstancePool() === null, 'broken pool must be disabled');
    assert.equal(scene.getInstancedTemplates().length, 0, 'unrecovered stand-in templates must not enter conventional live draw list');
    // Every buffer allocated during failed staging must be destroyed (zero GPU leak).
    const stagedBuffers = buffers.slice(buffersBeforeFallback);
    assert.equal(stagedBuffers.length, 2, 'two buffers were staged before the 3rd threw');
    for (const buf of stagedBuffers) assert.equal(buf.destroyed, true, 'staged buffer must be destroyed on rollback');

    // Deferred CPU vertices remain intact so device recovery can rebuild without losing geometry.
    const cpu = (scene as unknown as { instancedTemplateCpu: Array<{ positions: Float32Array } | undefined> }).instancedTemplateCpu;
    assert.ok(cpu[0]!.positions.length > 0 && cpu[1]!.positions.length > 0, 'failed fallback must keep CPU vertices intact for device recovery');

    // Removing model 0 must NOT destroy model 1's shared vertex buffer.
    const t1Before = (scene as unknown as Internals).instancedTemplates[1]!;
    scene.removeInstancedTemplatesForModel(0);
    assert.equal(t1Before.vertexBuffer.destroyed, false, 'removing model 0 must preserve surviving model 1 shared vertexBuffer');
  });

  it('rolls back staged buffers and keeps CPU geometry when WebGPU reports async OOM via error scope during fallback staging', async () => {
    const recoveryFailures: unknown[] = [];
    const scene = new Scene(() => {}, undefined, (err) => { recoveryFailures.push(err); });
    const { device: base, buffers } = device();
    const scopes: string[] = [];
    let resolvePipelineScope!: (err: GPUError | null) => void;
    let inPipelineScope = false;
    let asyncOomActive = false;
    const oomDevice = Object.assign(Object.create(base), {
      pushErrorScope: (filter: string) => { scopes.push(filter); },
      createComputePipeline: () => { inPipelineScope = true; return {}; },
      popErrorScope: () => {
        const filter = scopes.pop();
        if (inPipelineScope) {
          inPipelineScope = false;
          return new Promise<GPUError | null>((resolve) => { resolvePipelineScope = resolve; });
        }
        if (asyncOomActive && filter === 'out-of-memory') {
          return Promise.resolve({ message: 'simulated async WebGPU OOM' } as GPUError);
        }
        return Promise.resolve(null);
      },
    }) as GPUDevice;
    scene.setGpuInstancing(true, 6);
    scene.addInstancedShard(oomDevice, shard(4, 100), 0);
    scene.addInstancedShard(oomDevice, shard(4, 200), 1);
    scene.releaseInstancedCpuGeometry();

    const buffersBeforeFallback = buffers.length;
    asyncOomActive = true;
    resolvePipelineScope({ message: 'simulated compute pipeline rejection' } as GPUError);
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(recoveryFailures.length, 1, 'async WebGPU OOM must route to device recovery');
    assert.equal(scene.getInstancedTemplates().length, 0, 'unconfirmed stand-in templates must not enter live draw list');
    const stagedBuffers = buffers.slice(buffersBeforeFallback);
    assert.ok(stagedBuffers.length >= 4, 'staged fallback buffers were allocated before async OOM settled');
    for (const buf of stagedBuffers) assert.equal(buf.destroyed, true, 'every async-OOM staged buffer must be destroyed on rollback');
    const cpu = (scene as unknown as { instancedTemplateCpu: Array<{ positions: Float32Array } | undefined> }).instancedTemplateCpu;
    assert.ok(cpu[0]!.positions.length > 0 && cpu[1]!.positions.length > 0, 'async OOM rollback must retain CPU vertices for device recovery');
  });

  it('routes post-staging appearance-restore exceptions to device recovery without unhandled rejections', async () => {
    const recoveryFailures: unknown[] = [];
    let redraws = 0;
    const scene = new Scene(() => { redraws++; }, undefined, (err) => { recoveryFailures.push(err); });
    const { device: base } = device();
    let inComputeScope = false;
    let resolveComputeScope!: (err: GPUError | null) => void;
    const stagingResolvers: Array<(err: GPUError | null) => void> = [];
    let deferStagingScopes = false;
    let failAppearanceWrite = false;
    let appearanceWriteThrown = false;
    const rejectingDevice = Object.assign(Object.create(base), {
      createComputePipeline: () => { inComputeScope = true; return {}; },
      popErrorScope: () => {
        if (inComputeScope) {
          inComputeScope = false;
          return new Promise<GPUError | null>((resolve) => { resolveComputeScope = resolve; });
        }
        if (deferStagingScopes) {
          return new Promise<GPUError | null>((resolve) => { stagingResolvers.push(resolve); });
        }
        return Promise.resolve(null);
      },
      queue: Object.assign(Object.create(base.queue), {
        writeBuffer: (buf: GPUBuffer, offset: number, data: BufferSource, ...rest: number[]) => {
          if (failAppearanceWrite && offset > 0) {
            appearanceWriteThrown = true;
            throw new DOMException('device lost during appearance restore', 'OperationError');
          }
          return (base.queue.writeBuffer as (...a: unknown[]) => void)(buf, offset, data, ...rest);
        },
      }),
    }) as GPUDevice;
    scene.setGpuInstancing(true, 6);
    scene.addInstancedShard(rejectingDevice, shard(4, 100), 0);
    scene.setInstancedSelection(new Set([101]));
    scene.addInstancedShard(rejectingDevice, shard(4, 200), 0);
    scene.releaseInstancedCpuGeometry();

    // Defer fallback error scopes so staging runs cleanly first, then fail strictly inside restoreInstancedAppearance.
    deferStagingScopes = true;
    resolveComputeScope({ message: 'simulated compute pipeline rejection' } as GPUError);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(stagingResolvers.length, 2, 'fallback staging completed and pushed both error scopes');
    assert.equal(recoveryFailures.length, 0, 'staging itself succeeded without throwing');

    failAppearanceWrite = true;
    for (const r of stagingResolvers) r(null);
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(appearanceWriteThrown, true, 'failure must happen inside post-staging restoreInstancedAppearance');
    assert.equal(recoveryFailures.length, 1, 'post-staging appearance write throw must route to device recovery');
    assert.equal(redraws, 0, 'failed appearance restore must not request a redraw');
    const cpu = (scene as unknown as { instancedTemplateCpu: Array<{ positions: Float32Array } | undefined> }).instancedTemplateCpu;
    assert.ok(cpu[0]!.positions.length > 0 && cpu[1]!.positions.length > 0, 'failed appearance restore must keep CPU vertices intact');
  });

  it('defers stand-in writes, replays model rotations, and releases orphaned shared base meshes across async fallback confirmation', async () => {
    const scene = new Scene(() => {});
    const { device: base } = device();
    let inComputeScope = false;
    let resolveComputeScope!: (err: GPUError | null) => void;
    const stagingResolvers: Array<(err: GPUError | null) => void> = [];
    let deferStagingScopes = false;
    const standInWrites: number[] = [];
    const lastFullWrites = new Map<GPUBuffer, Uint8Array>();
    const deferredDevice = Object.assign(Object.create(base), {
      createComputePipeline: () => { inComputeScope = true; return {}; },
      popErrorScope: () => {
        if (inComputeScope) {
          inComputeScope = false;
          return new Promise<GPUError | null>((resolve) => { resolveComputeScope = resolve; });
        }
        if (deferStagingScopes) {
          return new Promise<GPUError | null>((resolve) => { stagingResolvers.push(resolve); });
        }
        return Promise.resolve(null);
      },
      queue: Object.assign(Object.create(base.queue), {
        writeBuffer: (buf: GPUBuffer, offset: number, data: ArrayBufferView | ArrayBuffer, ...rest: number[]) => {
          if (buf.size === 16) standInWrites.push(offset);
          if (offset === 0 && buf.size >= 4 * 88 && ArrayBuffer.isView(data)) {
            lastFullWrites.set(buf, new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)));
          }
          return (base.queue.writeBuffer as (...a: unknown[]) => void)(buf, offset, data, ...rest);
        },
      }),
    }) as GPUDevice;
    scene.setGpuInstancing(true, 6);
    scene.addInstancedShard(deferredDevice, shard(4, 100), 0);
    scene.addInstancedShard(deferredDevice, shard(4, 200), 1);
    const originalSharedVb = (scene as unknown as Internals).instancedTemplates[0]!.vertexBuffer;
    const originalSharedIb = (scene as unknown as Internals).instancedTemplates[0]!.indexBuffer;

    deferStagingScopes = true;
    resolveComputeScope({ message: 'simulated compute pipeline rejection' } as GPUError);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(stagingResolvers.length, 2, 'fallback error scopes pending');

    // During pending confirmation:
    // 1) Selection + color overrides must NOT write past the 16-byte stand-in buffer,
    //    and hover template lookup must exclude unrecovered stand-ins until confirmation settles.
    assert.deepEqual(scene.getInstancedTemplatesOf(201), [], 'hover lookup must exclude stand-in templates while fallback confirmation is pending');
    scene.setInstancedSelection(new Set([201]));
    scene.setInstancedColorOverrides(new Map([[202, [1, 0, 0, 1] as const]]));
    assert.deepEqual(standInWrites, [], 'appearance updates during pending fallback must never write to 16 B stand-in');
    // 2) Rotating model 1 by 90 deg updates CPU matrices while GPU staging is pending.
    scene.setModelRotation(1, Math.PI / 2, [0, 0, 0]);
    // 3) Removing model 0 (designated owner of shared base mesh) during pending confirmation.
    scene.removeInstancedTemplatesForModel(0);
    assert.equal(originalSharedVb.destroyed, false, 'shared base stays alive while model 1 still references it');

    // Confirm fallback scopes.
    for (const r of stagingResolvers) r(null);
    await new Promise((r) => setTimeout(r, 10));

    // Verify model 0's original shared base mesh was released once model 1 switched to its staged clone.
    assert.equal(originalSharedVb.destroyed, true, 'orphaned original shared vertexBuffer must be destroyed on commit');
    assert.equal(originalSharedIb.destroyed, true, 'orphaned original shared indexBuffer must be destroyed on commit');
    // Verify model 1's committed GPU instanceBuffer carries the 90 deg rotated first matrix column [~0, 0, ~-1, 0].
    const t1 = (scene as unknown as Internals).instancedTemplates[1]!;
    assert.equal(t1.vertexBuffer.destroyed, false);
    assert.equal(scene.getInstancedTemplatesOf(201).length, 1, 'hover lookup restores recovered template after fallback confirmation');
    const gpuBytes = lastFullWrites.get(t1.instanceBuffer as unknown as GPUBuffer);
    assert.ok(gpuBytes, 'committed instanceBuffer must receive synchronized CPU instanceData');
    const view = new DataView(gpuBytes.buffer, gpuBytes.byteOffset, gpuBytes.byteLength);
    assert.ok(Math.abs(view.getFloat32(0, true)) < 1e-5, 'rotated column 0 x must be ~0');
    assert.ok(Math.abs(view.getFloat32(8, true) - -1) < 1e-5, 'rotated column 0 z must be ~-1');
  });
});

it('pool migration cannot union a loose culling box back into the exact entity box (#16115)', async () => {
  const scene = new Scene(), { device: d } = device();
  const turned = shard(1, 1), c = Math.SQRT1_2;
  turned.instances[0].transform.set([c,-c,0,0, c,c,0,0, 0,0,1,0, 0,0,0,1]);
  scene.setGpuInstancing(true, 2);
  scene.addInstancedShard(d, turned);
  assert.equal(scene.getGpuInstancePool(), null);
  scene.addInstancedShard(d, shard(2, 2));
  const pool = scene.getGpuInstancePool();
  assert.ok(pool);
  scene.releaseGeometryData();
  assert.ok(await pool.validationDone);
  assert.ok(Math.abs(scene.getEntityBoundingBox(1)!.min.z + c) < .001);
  scene.setModelRotation(0, -.2, [0, 0, 0]);
  assert.ok(Math.abs(scene.getEntityBoundingBox(1)!.min.z + Math.cos(Math.PI / 4 - .2)) < .001);
});
