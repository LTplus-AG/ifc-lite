/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DecodedInstancedShard } from '@ifc-lite/geometry';
import { Scene } from './scene.js';
import {
  INSTANCE_COLOR_OFFSET,
  INSTANCE_FLAG_HIDDEN,
  INSTANCE_FLAG_SELECTED,
  INSTANCE_FLAGS_OFFSET,
} from './instanced-render.js';

(globalThis as Record<string, unknown>).GPUBufferUsage ??= {
  MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16,
  VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512,
};

interface FakeGpuHarness {
  device: GPUDevice;
  buffers: Map<GPUBuffer, ArrayBuffer>;
  writeCount: number;
  readFlags(buffer: GPUBuffer, byteOffset: number): number;
  readColor(buffer: GPUBuffer, byteOffset: number): number[];
}

function createFakeGpuHarness(): FakeGpuHarness {
  const buffers = new Map<GPUBuffer, ArrayBuffer>();
  const state = { writeCount: 0 };

  const device = {
    limits: { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
    createBuffer: (desc: GPUBufferDescriptor) => {
      const data = new ArrayBuffer(desc.size);
      const buffer = {
        size: desc.size,
        label: desc.label,
        getMappedRange: () => data,
        unmap() {},
        destroy() {},
      } as unknown as GPUBuffer;
      buffers.set(buffer, data);
      return buffer;
    },
    queue: {
      writeBuffer: (buffer: GPUBuffer, offset: number, data: ArrayBufferView) => {
        state.writeCount++;
        const dst = buffers.get(buffer);
        if (!dst) return;
        new Uint8Array(dst, offset, data.byteLength)
          .set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      },
    },
  } as unknown as GPUDevice;

  return {
    device,
    buffers,
    get writeCount() { return state.writeCount; },
    readFlags(buffer: GPUBuffer, byteOffset: number): number {
      const backing = buffers.get(buffer);
      assert.ok(backing, 'missing backing buffer');
      return new DataView(backing).getUint32(byteOffset + INSTANCE_FLAGS_OFFSET, true);
    },
    readColor(buffer: GPUBuffer, byteOffset: number): number[] {
      const backing = buffers.get(buffer);
      assert.ok(backing, 'missing backing buffer');
      const dv = new DataView(backing);
      const base = byteOffset + INSTANCE_COLOR_OFFSET;
      return [
        dv.getFloat32(base, true),
        dv.getFloat32(base + 4, true),
        dv.getFloat32(base + 8, true),
        dv.getFloat32(base + 12, true),
      ];
    },
  };
}

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const ORIGINAL_A: [number, number, number, number] = [0.4, 0.5, 0.6, 1];
const ORIGINAL_B: [number, number, number, number] = [0.2, 0.3, 0.4, 1];

function seedInstancedScene(gpu: FakeGpuHarness): Scene {
  const scene = new Scene();
  const shard: DecodedInstancedShard = {
    carriesItemIds: true,
    templates: [
      {
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
        origin: [0, 0, 0],
      },
      {
        positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
        origin: [0, 0, 0],
      },
    ],
    instances: [
      { templateIndex: 0, entityId: 10, itemId: 101, color: ORIGINAL_A, transform: IDENTITY },
      { templateIndex: 0, entityId: 10, itemId: 102, color: ORIGINAL_A, transform: IDENTITY },
      { templateIndex: 1, entityId: 20, itemId: 201, color: ORIGINAL_B, transform: IDENTITY },
    ],
  };
  scene.addInstancedShard(gpu.device, shard, 0);
  return scene;
}

describe('Scene instanced appearance and visibility lifecycle', () => {
  it('manages selection flags, item-level narrowing (#4382), and template selectedCount', () => {
    const gpu = createFakeGpuHarness();
    const scene = seedInstancedScene(gpu);
    const occ10 = scene['instancedEntityMap'].get(10)!;
    const templates = scene.getInstancedTemplates();
    assert.equal(occ10.length, 2);

    scene.setInstancedSelection(new Set([10]));
    assert.equal(templates[0]?.selectedCount, 2);
    assert.equal(gpu.readFlags(templates[occ10[0]!.templateIndex]!.instanceBuffer, occ10[0]!.byteOffset), INSTANCE_FLAG_SELECTED);
    assert.equal(gpu.readFlags(templates[occ10[1]!.templateIndex]!.instanceBuffer, occ10[1]!.byteOffset), INSTANCE_FLAG_SELECTED);

    const writesAfterSelect = gpu.writeCount;
    scene.setInstancedSelection(new Set([10]));
    assert.equal(gpu.writeCount, writesAfterSelect, 'unchanged selection set must fast-path without GPU writes');

    scene.setInstancedSelection(new Set([10]), 10, 101);
    assert.equal(gpu.readFlags(templates[occ10[0]!.templateIndex]!.instanceBuffer, occ10[0]!.byteOffset), INSTANCE_FLAG_SELECTED);
    assert.equal(gpu.readFlags(templates[occ10[1]!.templateIndex]!.instanceBuffer, occ10[1]!.byteOffset), 0);

    scene.setInstancedSelection(new Set());
    assert.equal(templates[0]?.selectedCount, 0);
    assert.equal(gpu.readFlags(templates[occ10[0]!.templateIndex]!.instanceBuffer, occ10[0]!.byteOffset), 0);
  });

  it('tracks in-place hide/isolate mutations while preserving selection bits and instancedMayDiscard', () => {
    const gpu = createFakeGpuHarness();
    const scene = seedInstancedScene(gpu);
    const occ10 = scene['instancedEntityMap'].get(10)![0]!;
    const occ20 = scene['instancedEntityMap'].get(20)![0]!;
    const templates = scene.getInstancedTemplates();
    const buf10 = templates[occ10.templateIndex]!.instanceBuffer;
    const buf20 = templates[occ20.templateIndex]!.instanceBuffer;

    scene.setInstancedSelection(new Set([10]));
    assert.equal(scene.instancedMayDiscard(), false);

    const hidden = new Set<number>([10]);
    scene.setInstancedVisibility(hidden, null);
    assert.equal(scene.instancedMayDiscard(), true);
    assert.equal(gpu.readFlags(buf10, occ10.byteOffset), INSTANCE_FLAG_SELECTED | INSTANCE_FLAG_HIDDEN);

    hidden.add(20);
    scene.setInstancedVisibility(hidden, null);
    assert.equal(gpu.readFlags(buf20, occ20.byteOffset), INSTANCE_FLAG_HIDDEN);

    scene.setInstancedVisibility(new Set(), null);
    assert.equal(scene.instancedMayDiscard(), false);
    assert.equal(gpu.readFlags(buf10, occ10.byteOffset), INSTANCE_FLAG_SELECTED);
    assert.equal(gpu.readFlags(buf20, occ20.byteOffset), 0);
  });

  it('restores active colour overrides when X-Ray ghosting or user fades clear (#2606, #13179)', () => {
    const gpu = createFakeGpuHarness();
    const scene = seedInstancedScene(gpu);
    const occ10 = scene['instancedEntityMap'].get(10)![0]!;
    const occ20 = scene['instancedEntityMap'].get(20)![0]!;
    const templates = scene.getInstancedTemplates();
    const buf10 = templates[occ10.templateIndex]!.instanceBuffer;
    const buf20 = templates[occ20.templateIndex]!.instanceBuffer;

    const overrideGreen: [number, number, number, number] = [0, 1, 0, 1];
    const translucentBlue: [number, number, number, number] = [0, 0, 1, 0.4];
    scene.setInstancedColorOverrides(new Map([
      [10, overrideGreen],
      [20, translucentBlue],
    ]));
    assert.equal(scene.hasTransparentInstances(), true);

    // Ghost non-excepted occurrences + apply a user transparency fade on overridden entity 10.
    scene.setInstancedGhosting(new Set(), null, 0.25, new Map([[10, 0.5]]));
    assert.deepEqual(gpu.readColor(buf10, occ10.byteOffset), [0, 1, 0, 0.5]);

    // Clearing ghosting + fades must restore entity 10 to its active green override, not ORIGINAL_A.
    scene.setInstancedGhosting(null, null, 0.25);
    assert.deepEqual(gpu.readColor(buf10, occ10.byteOffset), overrideGreen);

    scene.setInstancedColorOverrides(null);
    assert.equal(scene.hasTransparentInstances(), false);
    assert.deepEqual(
      gpu.readColor(buf20, occ20.byteOffset),
      ORIGINAL_B.map((v) => Math.fround(v)),
    );
  });

  it('keeps CPU instancedTemplateCpu buffers in byte lockstep with GPU writes (#10767)', () => {
    const gpu = createFakeGpuHarness();
    const scene = seedInstancedScene(gpu);
    const occ20 = scene['instancedEntityMap'].get(20)![0]!;
    const buf20 = scene.getInstancedTemplates()[occ20.templateIndex]!.instanceBuffer;
    const cpuData = scene['instancedTemplateCpu'][occ20.templateIndex]?.instanceData;
    assert.ok(cpuData);

    scene.setInstancedSelection(new Set([20]));
    scene.setInstancedColorOverrides(new Map([[20, [0.75, 0.25, 0.5, 1]]]));

    const cpuDv = new DataView(cpuData);
    assert.equal(
      cpuDv.getUint32(occ20.byteOffset + INSTANCE_FLAGS_OFFSET, true),
      gpu.readFlags(buf20, occ20.byteOffset),
    );
    const colBase = occ20.byteOffset + INSTANCE_COLOR_OFFSET;
    assert.deepEqual(
      [
        cpuDv.getFloat32(colBase, true),
        cpuDv.getFloat32(colBase + 4, true),
        cpuDv.getFloat32(colBase + 8, true),
        cpuDv.getFloat32(colBase + 12, true),
      ],
      gpu.readColor(buf20, occ20.byteOffset),
    );
  });
});
