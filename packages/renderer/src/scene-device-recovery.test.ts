/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { flushMeshUniforms, meshUniformArena } from './mesh-uniform-arena.js';
import { describe, it } from 'node:test';
import assert from 'node:assert';
import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import { Scene } from './scene.js';
import { INSTANCE_COLOR_OFFSET, INSTANCE_FLAGS_OFFSET, INSTANCE_STRIDE_BYTES } from './instanced-render.js';
import type { RenderPipeline } from './pipeline.js';
import type { BatchedMesh, Mesh } from './types.js';

(globalThis as Record<string, unknown>).GPUBufferUsage = {
  COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64,
};

interface FakeBuffer {
  size: number;
  destroyed: number;
  destroy(): void;
}

function buffer(size = 16): FakeBuffer {
  return { size, destroyed: 0, destroy() { this.destroyed++; } };
}

/** Uniform slots still held in the device's mesh arena once released slots are recycled. */
function liveArenaSlots(gpu: GPUDevice): number {
  flushMeshUniforms(gpu);
  return meshUniformArena(gpu, 256).liveSlots;
}

function device() {
  const created: FakeBuffer[] = [], writes: Array<{ offset: number; data: Uint8Array }> = [];
  return {
    created,
    writes,
    gpu: {
      limits: { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
      // Arena pages are shared, not per-batch: `liveArenaSlots` covers them.
      createBuffer(desc: { size: number; label?: string }) { const value = buffer(desc.size); if (desc.label !== 'mesh-uniform-arena') created.push(value); return value; },
      createBindGroup() { return {}; },
      queue: {
        writeBuffer(_target: unknown, offset: number, source: ArrayBufferView) {
          writes.push({ offset, data: new Uint8Array(source.buffer, source.byteOffset, source.byteLength).slice() });
        },
      },
    } as unknown as GPUDevice,
  };
}

function batch(id: number): BatchedMesh & { vertexBuffer: FakeBuffer; indexBuffer: FakeBuffer } {
  return {
    id, colorKey: `batch-${id}`, vertexBuffer: buffer(), indexBuffer: buffer(), indexCount: 3,
    color: [1, 1, 1, 1], expressIds: [id],
  } as unknown as BatchedMesh & { vertexBuffer: FakeBuffer; indexBuffer: FakeBuffer };
}

function triangle(id: number, x = 0): MeshData {
  return {
    expressId: id,
    positions: new Float32Array([x, 0, 0, x + 1, 0, 0, x, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color: [0.2, 0.3, 0.4, 1],
  };
}

function testPipeline(): RenderPipeline {
  return {
    getUniformBufferSize: () => 256,
    getBindGroupLayout: () => ({}),
  } as unknown as RenderPipeline;
}

function shard(): DecodedInstancedShard {
  return {
    templates: [{ ...triangle(0), origin: [0, 0, 0] }],
    instances: [{
      templateIndex: 0,
      entityId: 42,
      color: [0.4, 0.5, 0.6, 1],
      transform: new Float32Array([1, 0, 0, 2, 0, 1, 0, 3, 0, 0, 1, 4, 0, 0, 0, 1]),
    }],
    carriesItemIds: false,
  };
}

function repeatedEntityShard(): DecodedInstancedShard {
  return {
    templates: [{ ...triangle(0), origin: [0, 0, 0] }],
    instances: [
      {
        templateIndex: 0,
        entityId: 42,
        color: [0.1, 0.2, 0.3, 1],
        transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
      },
      {
        templateIndex: 0,
        entityId: 42,
        color: [0.7, 0.8, 0.9, 1],
        transform: new Float32Array([1, 0, 0, 2, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
      },
    ],
    carriesItemIds: false,
  };
}

describe('Scene device recovery (#4885)', () => {
  it('refuses GPU-only and unsettled scenes before releasing anything', async () => {
    const released = new Scene();
    released['geometryReleased'] = true;
    assert.deepStrictEqual(await released.prepareDeviceRecovery(), { ok: false, reason: 'cpu-geometry-released' });

    const streaming = new Scene();
    streaming['streamingFragments'] = [batch(1)];
    assert.deepStrictEqual(await streaming.prepareDeviceRecovery(), { ok: false, reason: 'scene-not-settled' });

    const previewing = new Scene();
    previewing['appearanceController'] = {
      hasActiveDrafts: () => true,
    } as unknown as NonNullable<Scene['appearanceController']>;
    assert.deepStrictEqual(await previewing.prepareDeviceRecovery(), { ok: false, reason: 'scene-not-settled' });

    const authored = new Scene();
    authored['meshes'] = [{ hydrated: false } as Mesh];
    assert.deepStrictEqual(await authored.prepareDeviceRecovery(), { ok: false, reason: 'unsupported-authored-meshes' });
  });

  it('keeps cold buckets lazy during recovery preparation', async () => {
    const scene = new Scene(), shell = batch(3);
    shell.gpuResident = false;
    shell.bounds = { min: [0, 0, 0], max: [1, 1, 1] };
    scene['buckets'].set('cold', { key: 'cold', meshData: [], batchedMesh: shell, vertexBytes: 0 });
    scene['coldBuckets'].add('cold');
    scene['drainColdTier'] = async () => assert.fail('recovery must not warm the cold tier');
    assert.deepStrictEqual(await scene.prepareDeviceRecovery(), { ok: true });
    assert.strictEqual(scene['coldBuckets'].has('cold'), true);
    assert.strictEqual(scene['buckets'].get('cold')?.batchedMesh, shell);
  });

  it('visits a many-piece entity linearly across cold bucket evictions (#15259)', async () => {
    const scene = new Scene();
    const first = triangle(7), last = triangle(7);
    const cold = Array.from({ length: 256 }, () => triangle(7));
    const pieces = [first, ...cold, last];
    const initialLength = pieces.length;
    let reads = 0;
    const tracked = new Proxy(pieces, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    scene.meshDataMap.set(7, tracked);
    for (const [i, meshData] of [cold.slice(0, 128), cold.slice(128), [first, last]].entries()) {
      const shell = batch(i + 1);
      shell.gpuResident = i === 2;
      shell.expressIds = meshData.map(mesh => mesh.expressId);
      const key = shell.colorKey;
      const bucket = { key, meshData, batchedMesh: shell, vertexBytes: 84 * meshData.length };
      scene.buckets.set(key, bucket);
      for (const mesh of meshData) scene.meshDataBucket.set(mesh, bucket);
    }
    scene.setColdGeometryProvider({ loadMeshesInBounds: async () => [] });
    await scene.drainColdTier();
    for (let i = 0; i < 35; i++) scene.beginResidencyFrame();
    scene.setHostResidencyBudget(2 * (first.positions.byteLength + first.normals.byteLength + first.indices.byteLength));
    scene['enforceHostBudget']();

    assert.ok(reads <= 2 * initialLength, `${reads} indexed reads for ${initialLength} pieces`);
    assert.equal(scene.coldBuckets.size, 2);
    assert.strictEqual(scene.meshDataMap.get(7), tracked);
    assert.equal(tracked.length, 2);
    assert.strictEqual(tracked[0], first);
    assert.strictEqual(tracked[1], last);
    assert.ok(cold.every(mesh => !scene.meshDataBucket.has(mesh)));
  });

  it('repartitions a lazy cold restore for a smaller replacement device', async () => {
    const scene = new Scene(), shell = batch(3), first = triangle(3), second = triangle(3);
    const key = scene['bucketBaseKey'](first);
    shell.colorKey = key; shell.gpuResident = false;
    shell.bounds = { min: [0, 0, 0], max: [1, 1, 1] };
    scene['buckets'].set(key, { key, meshData: [first, second], batchedMesh: shell, vertexBytes: 168 });
    scene['batchedMeshes'] = [shell];
    scene.setColdGeometryProvider({ loadMeshesInBounds: async () => [first, second] });
    await scene.drainColdTier(); // The cold tier is loaded on demand.

    scene.setHostResidencyBudget(1);
    for (let i = 0; i < 120; i++) scene.beginResidencyFrame();
    scene['enforceHostBudget']();
    assert.ok(scene['coldBuckets'].has(key));
    scene.restoreGpuResourcesAfterRecovery(
      { limits: { maxBufferSize: 120 } } as unknown as GPUDevice,
      {} as RenderPipeline,
    );
    scene.requestBatchResidency(shell);
    assert.strictEqual(scene.processResidencyRestores({} as GPUDevice, {} as RenderPipeline), 0);
    await new Promise<void>(resolve => setTimeout(resolve, 0));

    const uploads: MeshData[][] = [];
    scene['createBatchedMesh'] = (parts) => { uploads.push(parts); return batch(10 + uploads.length); };
    assert.strictEqual(scene.processResidencyRestores({} as GPUDevice, {} as RenderPipeline, Infinity), 2);
    assert.deepStrictEqual(uploads.map(parts => parts.map(part => part.expressId)), [[3], [3]]);
    assert.strictEqual(scene['buckets'].size, 2);
    assert.ok([...scene['buckets'].keys()].every(bucketKey => bucketKey.includes('#')),
      'every recovery partition is sealed from ambiguous provider re-hydration');

    for (const restored of scene['batchedMeshes']) restored.gpuResident = false;
    scene['hostBudgetBytes'] = 0;
    scene['enforceHostBudget']();
    assert.strictEqual(scene['coldBuckets'].size, 0, 'sealed recovery partitions cannot be cold-demoted');
    assert.strictEqual(scene['meshDataMap'].get(3)?.length, 2, 'both exact pieces remain owned once');
  });

  it('replaces flat GPU batches without losing their CPU pieces', () => {
    const scene = new Scene(), source = triangle(7), old = batch(1), replacement = batch(2);
    const bucketState = { key: 'flat', meshData: [source], batchedMesh: old, vertexBytes: source.positions.byteLength };
    scene['buckets'].set('flat', bucketState);
    scene['meshDataMap'].set(7, [source]);
    scene['meshDataBucket'].set(source, bucketState);
    scene['batchedMeshes'] = [old];
    scene.discardGpuResourcesForRecovery();

    assert.strictEqual(old.vertexBuffer.destroyed, 1);
    assert.strictEqual(scene.getMeshData(7), source, 'CPU reconstruction source must survive teardown');
    scene['createBatchedMesh'] = () => replacement;
    scene.restoreGpuResourcesAfterRecovery({} as GPUDevice, {} as RenderPipeline);

    assert.deepStrictEqual(scene.getBatchedMeshes(), [replacement]);
    assert.strictEqual(scene.getMeshData(7), source);
    assert.strictEqual(scene['buckets'].get('flat')?.batchedMesh, replacement);
  });

  it('repartitions flat buckets for a replacement device with a smaller buffer limit', () => {
    const scene = new Scene(), first = triangle(21), second = triangle(22), old = batch(1);
    const bucketState = { key: 'flat', meshData: [first, second], batchedMesh: old, vertexBytes: 168 };
    scene['buckets'].set('flat', bucketState);
    scene['meshDataBucket'].set(first, bucketState);
    scene['meshDataBucket'].set(second, bucketState);
    scene['batchedMeshes'] = [old];
    scene.discardGpuResourcesForRecovery();

    const uploads: Array<{ parts: MeshData[]; key: string | undefined }> = [];
    scene['createBatchedMesh'] = (parts, _color, _device, _pipeline, key) => {
      uploads.push({ parts, key });
      const replacement = batch(10 + uploads.length);
      replacement.colorKey = key ?? 'missing';
      return replacement;
    };
    const smaller = { limits: { maxBufferSize: 120 } } as unknown as GPUDevice;
    scene.restoreGpuResourcesAfterRecovery(smaller, {} as RenderPipeline);

    assert.deepStrictEqual(uploads.map(({ parts }) => parts), [[first], [second]]);
    assert.strictEqual(scene.getBatchedMeshes().length, 2);
    assert.strictEqual(scene['buckets'].size, 2);
    assert.notStrictEqual(uploads[0].key, uploads[1].key);
    assert.ok(uploads.every(({ key }) => key?.includes('#')),
      'all recovery-created partitions are sealed from cold demotion');
    assert.strictEqual(scene['meshDataBucket'].get(first)?.meshData[0], first);
    assert.strictEqual(scene['meshDataBucket'].get(second)?.meshData[0], second);
  });

  it('keeps a source bucket complete when a later repartition upload fails', () => {
    const scene = new Scene(), first = triangle(27), second = triangle(28), old = batch(1), partial = batch(2);
    const bucketState = { key: 'flat', meshData: [first, second], batchedMesh: old, vertexBytes: 168 };
    scene['buckets'].set('flat', bucketState);
    scene['meshDataBucket'].set(first, bucketState);
    scene['meshDataBucket'].set(second, bucketState);
    scene['meshDataMap'].set(27, [first]);
    scene['meshDataMap'].set(28, [second]);
    scene['batchedMeshes'] = [old];
    scene.discardGpuResourcesForRecovery();

    let upload = 0;
    scene['createBatchedMesh'] = () => {
      if (upload++ === 0) return partial;
      throw new Error('second partition failed');
    };
    const smaller = { limits: { maxBufferSize: 120 } } as unknown as GPUDevice;
    assert.throws(
      () => scene.restoreGpuResourcesAfterRecovery(smaller, {} as RenderPipeline),
      /second partition failed/,
    );

    assert.strictEqual(partial.vertexBuffer.destroyed, 1, 'the unreachable staged upload is released');
    assert.strictEqual(scene['buckets'].size, 1);
    assert.strictEqual(scene['buckets'].get('flat'), bucketState);
    assert.deepStrictEqual(bucketState.meshData, [first, second]);
    assert.strictEqual(scene['meshDataBucket'].get(first), bucketState);
    assert.strictEqual(scene['meshDataBucket'].get(second), bucketState);

    const restored: MeshData[][] = [];
    scene['createBatchedMesh'] = (parts) => { restored.push(parts); return batch(10 + restored.length); };
    assert.doesNotThrow(() => scene.restoreGpuResourcesAfterRecovery(smaller, {} as RenderPipeline));
    assert.deepStrictEqual(restored, [[first], [second]], 'retry restores every source piece');
  });

  it('invalidates and releases a detached authored transaction before recovery', () => {
    const scene = new Scene(), first = device();
    const pipeline = {
      getUniformBufferSize: () => 256,
      getBindGroupLayout: () => ({}),
    } as unknown as RenderPipeline;
    const prepared = scene.prepareAuthoredOwner([triangle(23)], first.gpu, pipeline);
    assert.ok(first.created.length > 0);
    assert.deepStrictEqual(first.created.map(value => value.destroyed), first.created.map(() => 0));

    scene.discardGpuResourcesForRecovery();
    assert.deepStrictEqual(first.created.map(value => value.destroyed), first.created.map(() => 1));
    assert.throws(() => prepared.commit(), /released/);
    assert.strictEqual(scene.getMeshData(23), undefined);
    prepared.dispose();
    assert.deepStrictEqual(first.created.map(value => value.destroyed), first.created.map(() => 1));
    assert.strictEqual(liveArenaSlots(first.gpu), 0, 'the staged batch uniform slot is released too');
  });

  it('invalidates and releases a detached authored transaction on an ordinary scene reload', () => {
    const scene = new Scene(), first = device();
    const pipeline = {
      getUniformBufferSize: () => 256,
      getBindGroupLayout: () => ({}),
    } as unknown as RenderPipeline;
    const prepared = scene.prepareAuthoredOwner([triangle(24)], first.gpu, pipeline);

    scene.clearFlatGeometry();

    assert.deepStrictEqual(first.created.map(value => value.destroyed), first.created.map(() => 1));
    assert.strictEqual(liveArenaSlots(first.gpu), 0, 'the staged batch uniform slot is released too');
    assert.throws(() => prepared.commit(), /released/);
  });

  it('preserves evicted residency shells instead of eagerly re-uploading them', () => {
    const scene = new Scene(), source = triangle(10), shell = batch(1), replacement = batch(2);
    shell.colorKey = 'flat';
    shell.gpuResident = false;
    const bucketState = { key: 'flat', meshData: [source], batchedMesh: shell, vertexBytes: source.positions.byteLength };
    scene['buckets'].set('flat', bucketState);
    scene['batchedMeshes'] = [shell];
    scene.discardGpuResourcesForRecovery();

    assert.strictEqual(shell.vertexBuffer.destroyed, 0, 'already-evicted buffers must not be disposed again');
    scene['createBatchedMesh'] = () => assert.fail('an evicted bucket must stay lazy during recovery');
    scene.restoreGpuResourcesAfterRecovery({} as GPUDevice, {} as RenderPipeline);
    assert.deepStrictEqual(scene.getBatchedMeshes(), [shell]);
    assert.strictEqual(bucketState.batchedMesh, shell);

    scene.requestBatchResidency(shell);
    scene['createBatchedMesh'] = () => replacement;
    assert.strictEqual(scene.processResidencyRestores({} as GPUDevice, {} as RenderPipeline), 1);
    assert.strictEqual(bucketState.batchedMesh, replacement);
  });

  it('repartitions evicted shells for a smaller replacement limit without allocating buffers', () => {
    const scene = new Scene(), first = triangle(25), second = triangle(26), shell = batch(1);
    shell.colorKey = 'flat';
    shell.gpuResident = false;
    const bucketState = { key: 'flat', meshData: [first, second], batchedMesh: shell, vertexBytes: 168 };
    scene['buckets'].set('flat', bucketState);
    scene['batchedMeshes'] = [shell];
    scene.discardGpuResourcesForRecovery();

    const smaller = { limits: { maxBufferSize: 120 } } as unknown as GPUDevice;
    scene.restoreGpuResourcesAfterRecovery(smaller, {} as RenderPipeline);

    assert.strictEqual(scene['buckets'].size, 2);
    assert.ok([...scene['buckets'].keys()].every(key => key.includes('#')));
    assert.deepStrictEqual(scene.getBatchedMeshes().map((entry) => entry.gpuResident), [false, false]);
    assert.strictEqual(new Set(scene.getBatchedMeshes().map((entry) => entry.id)).size, 2);
    assert.strictEqual(shell.vertexBuffer.destroyed, 0);
  });

  it('rebinds cached appearance-history GPU closures to the replacement device', () => {
    const scene = new Scene(), source = triangle(11), old = batch(1), replacement = batch(2);
    const first = device(), second = device();
    const oldPipeline = {} as RenderPipeline, replacementPipeline = {} as RenderPipeline;
    const bucketState = { key: 'flat', meshData: [source], batchedMesh: old, vertexBytes: source.positions.byteLength };
    scene['buckets'].set('flat', bucketState);
    scene['batchedMeshes'] = [old];
    scene.appearancePreview(first.gpu, oldPipeline);
    scene.discardGpuResourcesForRecovery();

    let capturedDevice: GPUDevice | undefined, capturedPipeline: RenderPipeline | undefined;
    scene['createBatchedMesh'] = (_parts, _color, targetDevice, targetPipeline) => {
      capturedDevice = targetDevice;
      capturedPipeline = targetPipeline;
      return replacement;
    };
    scene.restoreGpuResourcesAfterRecovery(second.gpu, replacementPipeline);
    capturedDevice = undefined;
    capturedPipeline = undefined;

    scene['appearanceAccessState']?.buckets.create([source], 'appearance-test');
    assert.strictEqual(capturedDevice, second.gpu);
    assert.strictEqual(capturedPipeline, replacementPipeline);
  });

  it('recreates slot-stable instances and reapplies selection and visibility with global colour overrides', () => {
    const scene = new Scene(), first = device();
    scene.addInstancedShard(first.gpu, shard(), 9);
    scene.setInstancedSelection(new Set([42]));
    scene.setInstancedVisibility(new Set([42]), null);
    scene.setColorOverrides(
      new Map([[42, [1, 0, 0, 0.5] as [number, number, number, number]]]),
      first.gpu,
      {} as RenderPipeline,
    );
    const old = scene.getInstancedTemplates()[0].vertexBuffer as unknown as FakeBuffer;
    const oldDeltas = scene.getInstancedTemplates()[0].rteDeltas.buffer as unknown as FakeBuffer;

    scene.discardGpuResourcesForRecovery();
    const second = device();
    scene.restoreGpuResourcesAfterRecovery(second.gpu, {} as RenderPipeline);

    assert.strictEqual(old.destroyed, 1);
    assert.strictEqual(oldDeltas.destroyed, 1, 'the RTE delta stream is released with its template (#6393)');
    const restored = scene.getInstancedTemplates()[0];
    assert.notStrictEqual(restored.rteDeltas.buffer, oldDeltas, 'a fresh delta stream on the new device');
    assert.strictEqual(restored.rteDeltas.camera, null, 'packed for no camera until the next frame uploads it');
    assert.strictEqual(scene.getInstancedTemplates().length, 1);
    assert.strictEqual(scene.getInstancedTemplates()[0].modelIndex, 9);
    assert.strictEqual(scene.getInstancedTemplates()[0].selectedCount, 1);
    assert.deepStrictEqual([...scene.getInstancedEntityIds()], [42]);
    const flags = second.writes
      .filter(write => write.offset % INSTANCE_STRIDE_BYTES === INSTANCE_FLAGS_OFFSET)
      .map(write => new DataView(write.data.buffer, write.data.byteOffset, write.data.byteLength).getUint32(0, true));
    assert.deepStrictEqual(flags, [3], 'selected and hidden flags must survive the global override rebuild');
  });

  it('keeps a template\'s place in the draw order, for a hidden element too (#14934)', () => {
    const scene = new Scene();
    scene.addInstancedShard(device().gpu, shard());
    const placeOf = () => scene.getInstancedTemplates().map((template) => template.firstEntityId);
    assert.deepStrictEqual(placeOf(), [42]);
    scene.discardGpuResourcesForRecovery();
    scene.restoreGpuResourcesAfterRecovery(device().gpu, {} as RenderPipeline);
    assert.deepStrictEqual(placeOf(), [42]);
  });

  it('preserves distinct occurrence colours for a shared express ID', () => {
    const scene = new Scene(), first = device();
    scene.addInstancedShard(first.gpu, repeatedEntityShard(), 9);
    scene['instancedGhosted'].set(42, 0.25);
    scene.discardGpuResourcesForRecovery();

    const second = device();
    scene.restoreGpuResourcesAfterRecovery(second.gpu, {} as RenderPipeline);
    const colors = second.writes
      .filter(write => write.offset % INSTANCE_STRIDE_BYTES === INSTANCE_COLOR_OFFSET)
      .map(write => [...new Float32Array(write.data.buffer)]);

    assert.strictEqual(colors.length, 2);
    const expected = [[0.1, 0.2, 0.3, 0.25], [0.7, 0.8, 0.9, 0.25]];
    for (let occurrence = 0; occurrence < expected.length; occurrence++) {
      for (let channel = 0; channel < expected[occurrence].length; channel++) {
        assert.ok(Math.abs(colors[occurrence][channel] - expected[occurrence][channel]) < 1e-6);
      }
    }
  });

  it('restores an instance-specific override independently of the flat override map', () => {
    const scene = new Scene(), first = device();
    scene.addInstancedShard(first.gpu, shard(), 9);
    scene.setColorOverrides(new Map([[42, [1, 0, 0, 1]]]), first.gpu, {} as RenderPipeline);
    scene.setInstancedColorOverrides(new Map([[42, [0, 1, 0, 0.5]]]));
    scene.discardGpuResourcesForRecovery();

    const second = device();
    scene.restoreGpuResourcesAfterRecovery(second.gpu, {} as RenderPipeline);
    const color = second.writes
      .filter(write => write.offset % INSTANCE_STRIDE_BYTES === INSTANCE_COLOR_OFFSET)
      .map(write => [...new Float32Array(write.data.buffer)])
      .at(-1);

    assert.deepStrictEqual(color, [0, 1, 0, 0.5]);
    assert.deepStrictEqual(scene['instancedOverrideColors']?.get(42), [0, 1, 0, 0.5]);
  });

  it('does not retain stale warmed bounds when a model translates while GPU resources are discarded (#16115)', () => {
    const scene = new Scene(), first = device();
    scene.addInstancedShard(first.gpu, shard(), 9);
    const before = scene.getEntityBoundingBox(42);
    assert.ok(before);
    assert.strictEqual(before.min.x, 2);
    assert.strictEqual(before.max.x, 3);

    scene.discardGpuResourcesForRecovery();
    assert.strictEqual(scene.setModelTranslation(9, [100, 0, 0]), true);
    scene.restoreGpuResourcesAfterRecovery(device().gpu, {} as RenderPipeline);

    const after = scene.getEntityBoundingBox(42);
    assert.ok(after);
    assert.strictEqual(after.min.x, 102);
    assert.strictEqual(after.max.x, 103);

    // Also verify a mixed flat+instanced entity drops stale pre-recovery extent while preserving its flat part.
    const mixed = new Scene();
    mixed.addMeshData({ ...triangle(42), modelIndex: 9 });
    mixed.addInstancedShard(device().gpu, shard(), 9);
    const mixedBefore = mixed.getEntityBoundingBox(42);
    assert.ok(mixedBefore);
    assert.strictEqual(mixedBefore.min.x, 0);
    assert.strictEqual(mixedBefore.max.x, 3);

    mixed.discardGpuResourcesForRecovery();
    assert.strictEqual(mixed.setModelTranslation(9, [100, 0, 0]), true);
    mixed.restoreGpuResourcesAfterRecovery(device().gpu, {} as RenderPipeline);

    const mixedAfter = mixed.getEntityBoundingBox(42);
    assert.ok(mixedAfter);
    assert.strictEqual(mixedAfter.min.x, 100);
    assert.strictEqual(mixedAfter.max.x, 103);
  });

  it('preserves cold flat contributions across recovery while dropping stale pre-translate extents (#16115)', async () => {
    const pipeline = testPipeline();
    const scene = new Scene(), first = device();
    const flat: MeshData = { ...triangle(42), modelIndex: 9 };
    scene.appendToBatches([flat], first.gpu, pipeline);
    scene.addInstancedShard(first.gpu, shard(), 9);

    // Warm the mixed entity spanning x=0..3 (flat x=0..1 + instanced x=2..3).
    const before = scene.getEntityBoundingBox(42);
    assert.ok(before);
    assert.strictEqual(before.min.x, 0);
    assert.strictEqual(before.max.x, 3);

    // Evict the flat x=0..1 bucket to cold residency (removes flat pieces from meshDataMap).
    scene.setColdGeometryProvider({ loadMeshesInBounds: async () => [flat] });
    await scene.drainColdTier();
    scene.setGpuResidencyBudget(1);
    scene.setHostResidencyBudget(1);
    for (let i = 0; i < 1000; i++) scene.beginResidencyFrame();
    for (let i = 0; i < 240; i++) scene.enforceGpuBudget();
    assert.strictEqual(scene.getMeshDataPieces(42), undefined, 'setup: flat bucket evicted to cold residency');
    assert.strictEqual(scene['coldBuckets'].size, 1, 'setup: flat bucket is cold');

    // Recover without moving: box must stay x=0..3 (must not shrink to x=2..3).
    scene.discardGpuResourcesForRecovery();
    scene.restoreGpuResourcesAfterRecovery(device().gpu, pipeline);
    assert.strictEqual(scene['coldBuckets'].size, 1, 'recovery leaves cold flat bucket cold');
    const recovered = scene.getEntityBoundingBox(42);
    assert.ok(recovered);
    assert.strictEqual(recovered.min.x, 0, 'cold flat x=0..1 contribution survives recovery');
    assert.strictEqual(recovered.max.x, 3);

    // Warm -> discard -> translate 100 m -> restore must drop the stale pre-translate extent.
    scene.discardGpuResourcesForRecovery();
    assert.strictEqual(scene.setModelTranslation(9, [100, 0, 0]), true);
    scene.restoreGpuResourcesAfterRecovery(device().gpu, pipeline);
    const moved = scene.getEntityBoundingBox(42);
    assert.ok(moved);
    assert.strictEqual(moved.min.x, 100, 'stale pre-translate x=0 extent is dropped');
    assert.strictEqual(moved.max.x, 103);
  });

  it('drops deleted cold entities from bounds before and after cold bucket rehydration (#16115)', async () => {
    const pipeline = testPipeline();
    for (const sharedBucket of [false, true]) {
      const scene = new Scene(), first = device();
      const flat42: MeshData = { ...triangle(42, 0), modelIndex: 9 };
      const flat43: MeshData = { ...triangle(43, 10), modelIndex: 9 };
      const uploaded = sharedBucket ? [flat42, flat43] : [flat42];
      scene.appendToBatches(uploaded, first.gpu, pipeline);
      scene.addInstancedShard(first.gpu, shard(), 9);

      const before = scene.getEntityBoundingBox(42);
      assert.ok(before);
      assert.strictEqual(before.min.x, 0);
      assert.strictEqual(before.max.x, 3);

      scene.setColdGeometryProvider({ loadMeshesInBounds: async () => uploaded });
      await scene.drainColdTier();
      scene.setGpuResidencyBudget(1);
      scene.setHostResidencyBudget(1);
      for (let i = 0; i < 1000; i++) scene.beginResidencyFrame();
      for (let i = 0; i < 240; i++) scene.enforceGpuBudget();
      assert.strictEqual(scene.getMeshDataPieces(42), undefined);
      assert.strictEqual(scene['coldBuckets'].size, 1);

      assert.strictEqual(scene.removeMeshesForEntity(42), true);
      assert.strictEqual(scene.getEntityBoundingBox(42), null, `shared=${sharedBucket}: deleted cold entity has null bounds before rehydration`);
      if (sharedBucket) {
        const survivorBefore = scene.getEntityBoundingBox(43);
        assert.ok(survivorBefore);
        assert.strictEqual(survivorBefore.min.x, 10);
        assert.strictEqual(survivorBefore.max.x, 11);
      }

      await scene.drainColdTier();
      assert.strictEqual(scene['coldBuckets'].size, 0);
      assert.strictEqual(scene.getMeshDataPieces(42), undefined, `shared=${sharedBucket}: rehydration must not resurrect deleted pieces`);
      assert.strictEqual(scene.getEntityBoundingBox(42), null, `shared=${sharedBucket}: deleted cold entity stays null after rehydration`);
      if (sharedBucket) {
        assert.strictEqual(scene.getMeshDataPieces(43)?.length, 1);
        const survivorAfter = scene.getEntityBoundingBox(43);
        assert.ok(survivorAfter);
        assert.strictEqual(survivorAfter.min.x, 10);
        assert.strictEqual(survivorAfter.max.x, 11);
      }
    }
  });

  it('updates warmed shared-ID bounds when translating an exclusively cold flat owner alongside warm and instanced pieces (#16115)', async () => {
    const pipeline = testPipeline();
    const buildSharedScene = async () => {
      const scene = new Scene(), first = device();
      const coldFlat: MeshData = { ...triangle(42, 0), modelIndex: 1 };
      const warmFlat: MeshData = { ...triangle(42, 20), modelIndex: 2 };
      scene.appendToBatches([coldFlat], first.gpu, pipeline);
      scene.appendToBatches([warmFlat], first.gpu, pipeline);
      scene.addInstancedShard(first.gpu, shard(), 2);
      const warmBatch = scene.getBatchedMeshes().find((b) => b.modelIndices?.[0] === 2);
      assert.ok(warmBatch, 'setup: model 2 warm batch exists');

      const warmed = scene.getEntityBoundingBox(42);
      assert.ok(warmed);
      assert.strictEqual(warmed.min.x, 0);
      assert.strictEqual(warmed.max.x, 21);

      scene.setColdGeometryProvider({ loadMeshesInBounds: async () => [coldFlat] });
      await scene.drainColdTier();
      scene.setGpuResidencyBudget(1);
      scene.setHostResidencyBudget(1);
      for (let i = 0; i < 1000; i++) {
        scene.beginResidencyFrame();
        scene.recordBatchDrawn(warmBatch);
      }
      for (let i = 0; i < 240; i++) {
        scene.beginResidencyFrame();
        scene.recordBatchDrawn(warmBatch);
        scene.enforceGpuBudget();
      }
      assert.strictEqual(scene['coldBuckets'].size, 1, 'setup: model 1 flat bucket is cold');
      assert.strictEqual(scene.getMeshDataPieces(42, 1), undefined, 'setup: model 1 flat evicted');
      assert.strictEqual(scene.getMeshDataPieces(42, 2)?.length, 1, 'setup: model 2 flat stays warm');
      return scene;
    };

    // Unsuppressed: moving model 1 by +100 updates warmed cache from [0, 21] to [2, 101].
    const unsuppressed = await buildSharedScene();
    assert.strictEqual(unsuppressed.setModelTranslation(1, [100, 0, 0]), true);
    const moved = unsuppressed.getEntityBoundingBox(42);
    assert.ok(moved);
    assert.strictEqual(moved.min.x, 2, 'stale cold min x=0 dropped; model 2 instance min x=2 kept');
    assert.strictEqual(moved.max.x, 101, 'translated model 1 cold flat max x=101 applied');
    await unsuppressed.drainColdTier();
    assert.strictEqual(unsuppressed['coldBuckets'].size, 0);
    const rehydrated = unsuppressed.getEntityBoundingBox(42);
    assert.ok(rehydrated);
    assert.strictEqual(rehydrated.min.x, 2);
    assert.strictEqual(rehydrated.max.x, 101);

    // Suppressed: moving model 1 by +100 updates warmed cache to [20, 101] without reintroducing [2, 3] or stale 0.
    const suppressed = await buildSharedScene();
    const lease = suppressed.retainInstancedOccurrence(42, 2);
    lease.setSuppressed(true);
    const suppressedBefore = suppressed.getEntityBoundingBox(42);
    assert.ok(suppressedBefore);
    assert.strictEqual(suppressedBefore.min.x, 0);
    assert.strictEqual(suppressedBefore.max.x, 21);

    assert.strictEqual(suppressed.setModelTranslation(1, [100, 0, 0]), true);
    const suppressedMoved = suppressed.getEntityBoundingBox(42);
    assert.ok(suppressedMoved);
    assert.strictEqual(suppressedMoved.min.x, 20, 'suppressed instance [2, 3] excluded and stale min x=0 dropped');
    assert.strictEqual(suppressedMoved.max.x, 101);

    await suppressed.drainColdTier();
    assert.strictEqual(suppressed['coldBuckets'].size, 0);
    const suppressedRehydrated = suppressed.getEntityBoundingBox(42);
    assert.ok(suppressedRehydrated);
    assert.strictEqual(suppressedRehydrated.min.x, 20, 'rehydration keeps suppressed bounds [20, 101] without stale min');
    assert.strictEqual(suppressedRehydrated.max.x, 101);

    lease.release();
    const restored = suppressed.getEntityBoundingBox(42);
    assert.ok(restored);
    assert.strictEqual(restored.min.x, 2);
    assert.strictEqual(restored.max.x, 101);
  });

  it('preserves cold flat contributions across recovery -> CPU release -> model translation (#16115)', async () => {
    const pipeline = testPipeline();
    const scene = new Scene(), first = device();
    const flat: MeshData = { ...triangle(42, 0), modelIndex: 9 };
    scene.appendToBatches([flat], first.gpu, pipeline);
    scene.addInstancedShard(first.gpu, shard(), 9);

    const before = scene.getEntityBoundingBox(42);
    assert.ok(before);
    assert.strictEqual(before.min.x, 0);
    assert.strictEqual(before.max.x, 3);

    scene.setColdGeometryProvider({ loadMeshesInBounds: async () => [flat] });
    await scene.drainColdTier();
    scene.setGpuResidencyBudget(1);
    scene.setHostResidencyBudget(1);
    for (let i = 0; i < 1000; i++) scene.beginResidencyFrame();
    for (let i = 0; i < 240; i++) scene.enforceGpuBudget();
    assert.strictEqual(scene['coldBuckets'].size, 1);

    // [0, 3] recovery -> CPU release -> +100 translate -> [100, 103] (not [102, 103]).
    scene.discardGpuResourcesForRecovery();
    scene.restoreGpuResourcesAfterRecovery(device().gpu, pipeline);
    const recovered = scene.getEntityBoundingBox(42);
    assert.ok(recovered);
    assert.strictEqual(recovered.min.x, 0);
    assert.strictEqual(recovered.max.x, 3);

    scene.releaseGeometryData();
    assert.strictEqual(scene.isGeometryDataReleased(), true);
    assert.strictEqual(scene['coldBuckets'].size, 0);
    const released = scene.getEntityBoundingBox(42);
    assert.ok(released);
    assert.strictEqual(released.min.x, 0);
    assert.strictEqual(released.max.x, 3);

    assert.strictEqual(scene.setModelTranslation(9, [100, 0, 0]), true);
    const translated = scene.getEntityBoundingBox(42);
    assert.ok(translated);
    assert.strictEqual(translated.min.x, 100, 'released cold flat contribution shifts from 0 to 100');
    assert.strictEqual(translated.max.x, 103);

    assert.strictEqual(scene.setModelTranslation(9, [250, 0, 0]), true);
    const translatedAgain = scene.getEntityBoundingBox(42);
    assert.ok(translatedAgain);
    assert.strictEqual(translatedAgain.min.x, 250);
    assert.strictEqual(translatedAgain.max.x, 253);
  });

  it('preserves released flat bounds for suppressed instances across ephemeral completion, placements, and unsuppression (#16115)', async () => {
    const pipeline = testPipeline();
    const scene = new Scene(), first = device();
    const coldFlat: MeshData = { ...triangle(42, 0), modelIndex: 1 };
    const warmFlat: MeshData = { ...triangle(42, 20), modelIndex: 2 };
    scene.appendToBatches([coldFlat], first.gpu, pipeline);
    scene.appendToBatches([warmFlat], first.gpu, pipeline);
    scene.addInstancedShard(first.gpu, shard(), 2);
    const warmBatch = scene.getBatchedMeshes().find((b) => b.modelIndices?.[0] === 2);
    assert.ok(warmBatch, 'setup: model 2 warm batch exists');

    scene.setColdGeometryProvider({ loadMeshesInBounds: async () => [coldFlat] });
    await scene.drainColdTier();
    scene.setGpuResidencyBudget(1);
    scene.setHostResidencyBudget(1);
    for (let i = 0; i < 1000; i++) {
      scene.beginResidencyFrame();
      scene.recordBatchDrawn(warmBatch);
    }
    for (let i = 0; i < 240; i++) {
      scene.beginResidencyFrame();
      scene.recordBatchDrawn(warmBatch);
      scene.enforceGpuBudget();
    }
    assert.strictEqual(scene['coldBuckets'].size, 1, 'setup: model 1 flat bucket is cold');
    assert.strictEqual(scene.getMeshDataPieces(42, 1), undefined);
    assert.strictEqual(scene.getMeshDataPieces(42, 2)?.length, 1);

    const lease = scene.retainInstancedOccurrence(42, 2);
    lease.setSuppressed(true);
    assert.strictEqual(scene.setModelTranslation(1, [100, 0, 0]), true);
    const beforeFinish = scene.getEntityBoundingBox(42);
    assert.ok(beforeFinish);
    assert.strictEqual(beforeFinish.min.x, 20);
    assert.strictEqual(beforeFinish.max.x, 101);

    // Complete ephemeral streaming while the suppression lease stays active.
    scene.setEphemeralStreamingMode(true);
    scene.appendToBatches([{ ...triangle(99, 5), modelIndex: 3 }], first.gpu, pipeline, true);
    scene.finishEphemeralStreaming();
    assert.strictEqual(scene.isGeometryDataReleased(), true);
    assert.strictEqual(scene['coldBuckets'].size, 0);
    assert.strictEqual(scene.getMeshDataPieces(42), undefined);
    assert.strictEqual(scene.getInstancedEntityBounds(42), null);

    const afterFinish = scene.getEntityBoundingBox(42);
    assert.ok(afterFinish, 'suppressed entity retains released flat bounds after ephemeral completion');
    assert.strictEqual(afterFinish.min.x, 20);
    assert.strictEqual(afterFinish.max.x, 101);

    // Subsequent model placements keep and recompute released flat bounds without dropping the cache.
    assert.strictEqual(scene.setModelTranslation(1, [200, 0, 0]), true);
    const cachedMovedFlat = scene['boundingBoxes'].get(42);
    assert.ok(cachedMovedFlat, 'placement keeps rebuilt released flat cache for suppressed entity');
    assert.strictEqual(cachedMovedFlat.min.x, 20);
    assert.strictEqual(cachedMovedFlat.max.x, 201);
    const movedFlat = scene.getEntityBoundingBox(42);
    assert.ok(movedFlat, 'moving released flat model preserves suppressed entity bounds');
    assert.strictEqual(movedFlat.min.x, 20);
    assert.strictEqual(movedFlat.max.x, 201);

    assert.strictEqual(scene.setModelTranslation(2, [50, 0, 0]), true);
    const movedOwner = scene.getEntityBoundingBox(42);
    assert.ok(movedOwner, 'moving suppressed instance model preserves released flat bounds and excludes instance');
    assert.strictEqual(movedOwner.min.x, 70);
    assert.strictEqual(movedOwner.max.x, 201);

    // Toggling suppression after release restores and re-hides the moved instance cleanly.
    lease.setSuppressed(false);
    const unsuppressed = scene.getEntityBoundingBox(42);
    assert.ok(unsuppressed);
    assert.strictEqual(unsuppressed.min.x, 52);
    assert.strictEqual(unsuppressed.max.x, 201);

    lease.setSuppressed(true);
    const cachedResuppressed = scene['boundingBoxes'].get(42);
    assert.ok(cachedResuppressed);
    assert.strictEqual(cachedResuppressed.min.x, 70);
    assert.strictEqual(cachedResuppressed.max.x, 201);
    const resuppressed = scene.getEntityBoundingBox(42);
    assert.ok(resuppressed);
    assert.strictEqual(resuppressed.min.x, 70);
    assert.strictEqual(resuppressed.max.x, 201);

    lease.release();
    const restored = scene.getEntityBoundingBox(42);
    assert.ok(restored);
    assert.strictEqual(restored.min.x, 52);
    assert.strictEqual(restored.max.x, 201);
  });

  it('preserves unwarmed resident and cold flat contributions when ephemeral streaming and instances precede completion (#16115)', async () => {
    const pipeline = testPipeline();
    const buildUnwarmedScene = async () => {
      const scene = new Scene(), first = device();
      const coldFlat: MeshData = { ...triangle(42, 0), modelIndex: 1 };
      const residentFlat: MeshData = { ...triangle(42, 20), modelIndex: 2 };
      const ephemeralFlat: MeshData = { ...triangle(42, 10), modelIndex: 3 };
      scene.appendToBatches([coldFlat], first.gpu, pipeline);
      scene.appendToBatches([residentFlat], first.gpu, pipeline);
      const warmBatch = scene.getBatchedMeshes().find((b) => b.modelIndices?.[0] === 2);
      assert.ok(warmBatch, 'setup: model 2 resident batch exists');

      scene.setColdGeometryProvider({ loadMeshesInBounds: async () => [coldFlat] });
      await scene.drainColdTier();
      scene.setGpuResidencyBudget(1);
      scene.setHostResidencyBudget(1);
      for (let i = 0; i < 1000; i++) {
        scene.beginResidencyFrame();
        scene.recordBatchDrawn(warmBatch);
      }
      for (let i = 0; i < 240; i++) {
        scene.beginResidencyFrame();
        scene.recordBatchDrawn(warmBatch);
        scene.enforceGpuBudget();
      }
      assert.strictEqual(scene['coldBuckets'].size, 1, 'setup: cold [0, 1] evicted');
      assert.strictEqual(scene.getMeshDataPieces(42, 1), undefined);
      assert.strictEqual(scene.getMeshDataPieces(42, 2)?.length, 1, 'setup: resident [20, 21] stays warm');
      assert.strictEqual(scene['boundingBoxes'].has(42), false, 'setup: entity 42 bounds remain unwarmed');

      // Append ephemeral [10, 11], then instance [2, 3], without warming bounds first.
      scene.setEphemeralStreamingMode(true);
      scene.appendToBatches([ephemeralFlat], first.gpu, pipeline, true);
      scene.addInstancedShard(first.gpu, shard(), 2);
      return scene;
    };

    // Querying before completion folds resident [20, 21] and cold [0, 1] alongside ephemeral [10, 11] and instance [2, 3].
    const queriedBefore = await buildUnwarmedScene();
    const beforeFinish = queriedBefore.getEntityBoundingBox(42);
    assert.ok(beforeFinish);
    assert.strictEqual(beforeFinish.min.x, 0);
    assert.strictEqual(beforeFinish.max.x, 21);
    queriedBefore.finishEphemeralStreaming();
    const afterQueriedFinish = queriedBefore.getEntityBoundingBox(42);
    assert.ok(afterQueriedFinish);
    assert.strictEqual(afterQueriedFinish.min.x, 0);
    assert.strictEqual(afterQueriedFinish.max.x, 21);

    // Completing directly without a prior bounds query must still yield [0, 21] (not [0, 11]).
    const directFinish = await buildUnwarmedScene();
    directFinish.finishEphemeralStreaming();
    const afterFinish = directFinish.getEntityBoundingBox(42);
    assert.ok(afterFinish);
    assert.strictEqual(afterFinish.min.x, 0);
    assert.strictEqual(afterFinish.max.x, 21, 'unwarmed resident [20, 21] survives ephemeral completion');

    // Subsequent translations move each model contribution independently while keeping the instance [2, 3].
    assert.strictEqual(directFinish.setModelTranslation(1, [100, 0, 0]), true);
    const movedCold = directFinish.getEntityBoundingBox(42);
    assert.ok(movedCold);
    assert.strictEqual(movedCold.min.x, 2);
    assert.strictEqual(movedCold.max.x, 101);

    assert.strictEqual(directFinish.setModelTranslation(2, [200, 0, 0]), true);
    const movedResidentAndInstance = directFinish.getEntityBoundingBox(42);
    assert.ok(movedResidentAndInstance);
    assert.strictEqual(movedResidentAndInstance.min.x, 10);
    assert.strictEqual(movedResidentAndInstance.max.x, 221);

    assert.strictEqual(directFinish.setModelTranslation(3, [-50, 0, 0]), true);
    const movedEphemeral = directFinish.getEntityBoundingBox(42);
    assert.ok(movedEphemeral);
    assert.strictEqual(movedEphemeral.min.x, -40);
    assert.strictEqual(movedEphemeral.max.x, 221);
  });

  it('does not rebuild bounds for an authored replacement\'s suppressed instance', () => {
    const scene = new Scene(), first = device();
    scene.addInstancedShard(first.gpu, shard(), 9);
    const lease = scene['instanceSuppression'].acquire(42, 9);
    lease.setSuppressed(true);
    assert.strictEqual(scene.getInstancedEntityBounds(42), null);

    scene.discardGpuResourcesForRecovery();
    scene.restoreGpuResourcesAfterRecovery(device().gpu, {} as RenderPipeline);

    assert.strictEqual(scene.getInstancedEntityBounds(42), null);
    lease.release();
  });

  it('cleans a partial replacement upload and remains retryable', () => {
    const scene = new Scene(), source = triangle(8), later = triangle(9), old = batch(1), partial = batch(2);
    const bucketState = { key: 'flat', meshData: [source], batchedMesh: old, vertexBytes: source.positions.byteLength };
    const laterBucket = { key: 'later', meshData: [later], batchedMesh: null, vertexBytes: later.positions.byteLength };
    scene['buckets'].set('flat', bucketState);
    scene['buckets'].set('later', laterBucket);
    scene['batchedMeshes'] = [old];
    scene.discardGpuResourcesForRecovery();
    scene['createBatchedMesh'] = (_pieces, _color, _device, _pipeline, key) => {
      if (key === 'flat') return partial;
      throw new Error('replacement failed');
    };

    assert.throws(() => scene.restoreGpuResourcesAfterRecovery({} as GPUDevice, {} as RenderPipeline), /replacement failed/);
    assert.strictEqual(partial.vertexBuffer.destroyed, 1);
    assert.strictEqual(scene['buckets'].get('flat')?.meshData[0], source);
    assert.deepStrictEqual(scene.getBatchedMeshes(), []);
  });

  // Allocation order: vertex, index, instance record, RTE delta stream (#6393).
  for (const failAt of [2, 3]) {
    it(`destroys partial instance allocations when allocation #${failAt + 1} of a template fails`, () => {
      const scene = new Scene(), first = device();
      scene.addInstancedShard(first.gpu, shard(), 9);
      scene.discardGpuResourcesForRecovery();

      const created: FakeBuffer[] = [];
      const failing = {
        limits: { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
        createBuffer(desc: { size: number }) {
          if (created.length === failAt) throw new Error('instance allocation failed');
          const value = buffer(desc.size);
          created.push(value);
          return value;
        },
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;

      assert.throws(
        () => scene.restoreGpuResourcesAfterRecovery(failing, {} as RenderPipeline),
        /instance allocation failed/,
      );
      assert.deepStrictEqual(created.map(value => value.destroyed), created.map(() => 1));
      assert.strictEqual(created.length, failAt);
      assert.deepStrictEqual(scene.getInstancedTemplates(), []);
    });
  }
});
