/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SceneInstancePool } from './scene-gpu-instancing.js';
import { Scene } from './scene.js';
import { restoredGpuRollback } from './scene-streaming-recovery.js';
import { DrawGroups, ColourPalette, FreeRanges } from './gpu-instance-groups.js';
import { INSTANCE_COLOR_OFFSET, INSTANCE_FLAG_HIDDEN, INSTANCE_FLAGS_OFFSET, INSTANCE_STRIDE_BYTES } from './instanced-render.js';
import { GpuInstancePool } from './gpu-instance-pool.js';
import { POOL_STATE_DEAD, POOL_STATE_HIDDEN, POOL_STATE_HOVER, POOL_STATE_USER_HIDDEN } from './gpu-instance-cull.js';
import type { InstancedOccurrence, InstancedTemplateCpu, InstancedTemplateGPU } from './scene-instance-types.js';

const host = globalThis as Record<string, unknown>;
host.GPUBufferUsage ??= { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256 };
host.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };

/** A device with no-op GPU objects: enough for the pool's CPU bookkeeping. */
function fakeDevice(): { device: GPUDevice } {
  const device = {
    createBuffer: (d: GPUBufferDescriptor) => ({ size: d.size, usage: d.usage, destroy() {} }), createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}),
    createShaderModule: () => ({}), createComputePipeline: () => ({}), createBindGroup: () => ({}), pushErrorScope() {}, popErrorScope: async () => null,
    createCommandEncoder: () => ({ copyBufferToBuffer() {}, finish: () => ({}) }), queue: { submit() {}, writeBuffer() {} },
  } as unknown as GPUDevice;
  return { device };
}

function template(count: number): { gpu: InstancedTemplateGPU; cpu: InstancedTemplateCpu } {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const indices = new Uint32Array([0, 1, 2]);
  const gpu = { vertexBuffer: { destroy() {} } as GPUBuffer, indexBuffer: { destroy() {} } as GPUBuffer, indexCount: 3, instanceCount: count } as InstancedTemplateGPU;
  const cpu = { positions, normals: new Float32Array(9), indices, instanceData: new ArrayBuffer(count * INSTANCE_STRIDE_BYTES), canonicalAnchors: new Float64Array(count * 3) } as InstancedTemplateCpu;
  return { gpu, cpu };
}

describe('scene GPU instance pool', () => {
  it('stays off (no pool) until enabled', () => {
    const scene = new SceneInstancePool();
    assert.equal(scene.ensure(fakeDevice().device), null);
    assert.equal(scene.pool, null);
    assert.equal(scene.gpuBytes(), 0);
    scene.setEnabled(true, false, 0);
    assert.notEqual(scene.ensure(fakeDevice().device), null);
  });

  it('rebuilds after device loss, re-pointing occurrences and sharing a group for identical geometry', () => {
    const scene = new SceneInstancePool(); scene.setEnabled(true, false, 0);
    const a = template(2), b = template(3);
    const occurrences = new Map<number, InstancedOccurrence[]>([
      [10, [{ templateIndex: 0, byteOffset: INSTANCE_STRIDE_BYTES, originalColor: [1, 1, 1, 1] }]],
      [20, [{ templateIndex: 1, byteOffset: 2 * INSTANCE_STRIDE_BYTES, originalColor: [1, 1, 1, 1] }]],
    ]);
    scene.rebuild(fakeDevice().device, [a.gpu, b.gpu], [a.cpu, b.cpu], occurrences, new Map([[0, new Float32Array(2)], [1, new Float32Array(3)]]));
    assert.equal(scene.pool!.occurrenceCount, 5);
    assert.deepEqual([occurrences.get(10)![0]!.poolIndex, occurrences.get(20)![0]!.poolIndex], [1, 4]);
    assert.equal(a.gpu.poolGroup, b.gpu.poolGroup, 'byte-identical geometry shares one indirect draw');
  });

  it('applies hide/isolate only to changed ids once the occurrence set is stable', () => {
    const scene = new SceneInstancePool(); scene.setEnabled(true, false, 0);
    const t = template(4);
    const occurrences = new Map<number, InstancedOccurrence[]>([1, 2, 3, 4].map((id, i) => [id, [{ templateIndex: 0, byteOffset: i * INSTANCE_STRIDE_BYTES, originalColor: [1, 1, 1, 1] }]]));
    const fake = fakeDevice();
    scene.rebuild(fake.device, [t.gpu], [t.cpu], occurrences, new Map([[0, new Float32Array(4)]]));
    const pool = scene.pool!;
    const bits: [number, number, boolean][] = [];
    const original = pool.setVisibilityBit.bind(pool);
    pool.setVisibilityBit = (o, bit, on) => { bits.push([o, bit, on]); original(o, bit, on); };
    scene.applyVisibility(occurrences, new Set([2]), null); // first apply after a rebuild: full
    scene.applyVisibility(occurrences, new Set([2, 3]), null);
    const second = bits.slice(1);
    assert.deepEqual(second.map(([o, , on]) => [o, on]), [[2, true]], 'only the newly hidden id is written');
    scene.applyVisibility(occurrences, new Set([3]), new Set([4]));
    assert.ok(bits.some(([o, , on]) => o === 1 && !on), 'the unhidden id is cleared');
    assert.ok(bits.some(([o, , on]) => o === 3 && on), 'the isolated id is set');
  });

  it('refuses to switch paths while instanced templates exist', () => {
    const scene = new SceneInstancePool();
    assert.equal(scene.setEnabled(true, true, 0), false);
    assert.equal(scene.enabled, false);
    assert.equal(scene.setEnabled(true, false, 0), true);
    assert.equal(scene.setEnabled(false, true), false, 'turning it off with pooled templates would orphan them');
    assert.equal(scene.enabled, true);
  });

  it('clears to the per-template path', () => {
    const scene = new SceneInstancePool(); scene.setEnabled(true, false, 0);
    scene.ensure(fakeDevice().device);
    scene.clear();
    assert.equal(scene.pool, null);
  });
});

describe('GPU instance draw groups and palette', () => {
  const geo = (p: number[], n: number[] = Array(9).fill(0)) => ({ vertexBuffer: {} as GPUBuffer, indexBuffer: {} as GPUBuffer, indexCount: 3, positions: new Float32Array(p), normals: new Float32Array(n), indices: new Uint32Array([0, 1, 2]) });
  it('lays out one compacted region per group and drops a removed template from it', () => {
    const groups = new DrawGroups();
    const g0 = groups.join(0, geo([0, 0, 0, 1, 0, 0, 0, 1, 0]), 5);
    const g1 = groups.join(1, geo([0, 0, 0, 2, 0, 0, 0, 2, 0]), 2);
    assert.equal(groups.join(2, geo([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3), g0);
    const args = groups.layout(5);
    assert.deepEqual([groups.at(g0)!.base, groups.at(g0)!.capacity, groups.at(g1)!.base, groups.at(g1)!.capacity], [0, 8, 8, 2]);
    assert.deepEqual([args[0], args[1], args[5]], [3, 0, 3]);
    groups.leave(g0, 2);
    groups.layout(5);
    assert.deepEqual([groups.at(g0)!.capacity, groups.at(g1)!.base], [5, 5]);
  });
  it('separates geometry that differs in any one word, before and after its CPU arrays are released', () => {
    // 200 vertices: a sampled bucket key skips most words, so only the full compare or full hashes tell these apart.
    const base = Array.from({ length: 600 }, (_, i) => i);
    const variants = [1, 2, 3, 301, 599].map((at) => base.map((v, i) => (i === at ? v + 0.5 : v)));
    const normals = Array(600).fill(0);
    const groups = new DrawGroups();
    const ids = [base, ...variants].map((p, slot) => groups.join(slot, geo(p, normals), 1));
    assert.equal(new Set(ids).size, ids.length);
    const hashes = () => ids.map((id) => groups.at(id)!.hashes);
    assert.deepEqual(hashes(), ids.map(() => null), 'joining reads a sample: no full hash while the arrays can be compared');
    groups.releaseCpu();
    assert.equal(new Set(hashes().map(String)).size, ids.length, 'the release leaves each group its own full hashes');
    [base, ...variants].forEach((p, i) => assert.equal(groups.join(100 + i, geo(p, normals), 1), ids[i], 'rejoins its own group'));
    groups.releaseCpu();
    const unseen = groups.join(200, geo(base.map((v, i) => (i === 7 ? v + 0.5 : v)), normals), 1);
    assert.ok(!ids.includes(unseen), 'released geometry it does not match');
  });
  it('compares full arrays a bounded number of times when the sample cannot tell many geometries apart', () => {
    const N = 200, normals = Array(600).fill(0);
    const only599 = (value: number) => Array.from({ length: 600 }, (_, i) => (i === 599 ? value : i)); // the sample does not read word 599
    let reads = 0;
    const counted = (value: number) => {
      const g = geo(only599(value), normals), { buffer } = g.positions;
      Object.defineProperty(g.positions, 'buffer', { get() { reads++; return buffer; } });
      return g;
    };
    const groups = new DrawGroups();
    const ids = Array.from({ length: N }, (_, slot) => groups.join(slot, counted(-slot), 1));
    assert.equal(new Set(ids).size, N, 'each keeps a group of its own');
    assert.ok(reads < 10 * N, `${reads} reads of the positions for ${N} geometries`);
    ids.forEach((id, slot) => assert.equal(groups.join(N + slot, geo(only599(-slot), normals), 1), id, 'equal geometry still shares a group'));
  });
  it('visits a bounded number of candidates per join in a crowded sample-hash bucket, before and after releaseCpu (#15098)', () => {
    const normals = Array(600).fill(0);
    const only599 = (value: number) => Array.from({ length: 600 }, (_, i) => (i === 599 ? value : i));
    const watchVisits = (groups: DrawGroups, id: number, onVisit: () => void) => {
      const entry = groups.at(id)!;
      let val = entry.indexCount;
      Object.defineProperty(entry, 'indexCount', {
        get() { onVisit(); return val; },
        set(next: number) { val = next; },
        enumerable: true,
        configurable: true,
      });
    };

    // 1. Crowded bucket with live CPU arrays, then releaseCpu(), then re-joins and new geometries.
    const run = (n: number) => {
      const groups = new DrawGroups();
      let createVisits = 0;
      let matchLiveVisits = 0;
      let matchReleasedVisits = 0;
      let newAfterReleaseVisits = 0;
      let phase: 'create' | 'matchLive' | 'matchReleased' | 'newAfterRelease' = 'create';
      const bump = () => {
        if (phase === 'create') createVisits++;
        else if (phase === 'matchLive') matchLiveVisits++;
        else if (phase === 'matchReleased') matchReleasedVisits++;
        else newAfterReleaseVisits++;
      };

      const ids: number[] = [];
      for (let slot = 0; slot < n; slot++) {
        const id = groups.join(slot, geo(only599(-slot - 1), normals), 1);
        ids.push(id);
        watchVisits(groups, id, bump);
      }
      assert.equal(new Set(ids).size, n, 'each distinct geometry keeps its own group');

      phase = 'matchLive';
      for (let slot = 0; slot < n; slot++) {
        assert.equal(groups.join(n + slot, geo(only599(-slot - 1), normals), 1), ids[slot], 'live re-join hits its own group');
      }

      groups.releaseCpu();
      assert.ok(ids.every((id) => groups.at(id)!.members.every((m) => m.positions.length === 0)), 'releaseCpu dropped all arrays');

      phase = 'matchReleased';
      for (let slot = 0; slot < n; slot++) {
        assert.equal(groups.join(2 * n + slot, geo(only599(-slot - 1), normals), 1), ids[slot], 'released group is found by full hash');
      }

      phase = 'newAfterRelease';
      const extra: number[] = [];
      for (let slot = 0; slot < n; slot++) {
        const id = groups.join(3 * n + slot, geo(only599(slot + 1000), normals), 1);
        extra.push(id);
        watchVisits(groups, id, bump);
      }
      assert.equal(new Set([...ids, ...extra]).size, 2 * n, 'new geometries after releaseCpu do not collide with released groups');
      return { createVisits, matchLiveVisits, matchReleasedVisits, newAfterReleaseVisits };
    };

    const small = run(64);
    const large = run(256);
    // Uncrowded prefix (<= 8 groups) does at most 8*9/2 = 36 visits; once crowded, distinct joins visit O(1) groups (0 unless a 32-bit full-hash collision occurs).
    assert.ok(large.createVisits <= 64, `expected O(1) distinct joins once crowded, got ${large.createVisits} visits for 256 groups`);
    assert.ok(large.matchLiveVisits <= 256 * 2, `expected <= 2 visits/match live, got ${large.matchLiveVisits} for 256 joins`);
    assert.ok(large.matchReleasedVisits <= 256 * 2, `expected <= 2 visits/match after releaseCpu, got ${large.matchReleasedVisits} for 256 joins`);
    assert.ok(large.newAfterReleaseVisits <= 32, `expected O(1) distinct joins after releaseCpu, got ${large.newAfterReleaseVisits} for 256 joins`);
    const totalSmall = small.createVisits + small.matchLiveVisits + small.matchReleasedVisits + small.newAfterReleaseVisits;
    const totalLarge = large.createVisits + large.matchLiveVisits + large.matchReleasedVisits + large.newAfterReleaseVisits;
    assert.ok(totalLarge / Math.max(1, totalSmall) < 5, `expected linear growth (~4x), got ${(totalLarge / Math.max(1, totalSmall)).toFixed(2)}x (${totalSmall} -> ${totalLarge})`);

    // 2. Bucket becomes crowded AFTER releaseCpu() already dropped earlier groups' CPU arrays.
    const groups = new DrawGroups();
    const earlyIds = Array.from({ length: 5 }, (_, slot) => groups.join(slot, geo(only599(-slot - 1), normals), 1));
    groups.releaseCpu();
    let visits = 0;
    earlyIds.forEach((id) => watchVisits(groups, id, () => { visits++; }));
    for (let slot = 5; slot < 64; slot++) {
      const id = groups.join(slot, geo(only599(-slot - 1), normals), 1);
      watchVisits(groups, id, () => { visits++; });
    }
    visits = 0;
    earlyIds.forEach((id, slot) => {
      assert.equal(groups.join(100 + slot, geo(only599(-slot - 1), normals), 1), id, 'pre-release group stays discoverable after bucket crowds');
    });
    assert.ok(visits <= earlyIds.length * 2, `expected bounded visits finding pre-release groups in crowded bucket, got ${visits}`);

    // 3. Live match in a crowded bucket still verifies full arrays, and an emptied group is not rejoined.
    const liveGroup = groups.join(200, geo(only599(7777), normals), 1);
    const liveMember = groups.at(liveGroup)!.members[0]!;
    const { buffer } = liveMember.positions;
    let fullCompareReads = 0;
    Object.defineProperty(liveMember.positions, 'buffer', { get() { fullCompareReads++; return buffer; } });
    assert.equal(groups.join(201, geo(only599(7777), normals), 1), liveGroup, 'matching live template joins crowded group');
    assert.ok(fullCompareReads >= 1, 'live match in a crowded bucket still performs the full-array comparison');
    assert.equal(groups.leave(liveGroup, 200), false);
    assert.equal(groups.leave(liveGroup, 201), true);
    const recreated = groups.join(202, geo(only599(7777), normals), 1);
    assert.notEqual(recreated, liveGroup, 'emptied group in a crowded bucket is not rejoined');

    // 4. clear() drops the full-hash index so a rebuilt crowded bucket (> 8 groups) does not see stale pre-clear group IDs.
    groups.clear();
    const rebuiltValues = [7777, ...Array.from({ length: 12 }, (_, slot) => -slot - 1)];
    const rebuiltIds = rebuiltValues.map((v, slot) => groups.join(slot, geo(only599(v), normals), 1));
    assert.equal(new Set(rebuiltIds).size, rebuiltValues.length, 'rebuilt crowded bucket keeps distinct groups');
    rebuiltValues.forEach((v, slot) => {
      assert.equal(groups.join(100 + slot, geo(only599(v), normals), 1), rebuiltIds[slot], 'rebuilt crowded bucket rejoins its new group');
    });
  });
  it('keeps entry 0 for the record colour and reuses entries', () => {
    const palette = new ColourPalette();
    const red = new Float32Array([1, 0, 0, 1]);
    assert.equal(palette.indexOf(red), 1);
    assert.equal(palette.indexOf(new Float32Array([1, 0, 0, 1])), 1);
    assert.equal(palette.indexOf(new Float32Array([0, 1, 0, 1])), 2);
    assert.equal(palette.colours.length, 12);
  });
});

/** Pool state words as last uploaded (the fake device keeps a mirror of the state buffer). */
function stateDevice(limits?: { maxBufferSize: number; maxStorageBufferBindingSize: number }): { device: GPUDevice; state: () => Uint32Array; meta: () => Uint32Array } {
  // Each state buffer has its own zeroed storage, like a real replacement buffer: only its own uploads fill it.
  let latest: { mirror: Uint32Array } | null = null;
  let meta = new Uint32Array(0); // the last group-base + palette upload
  const device = {
    limits,
    createBuffer: (d: GPUBufferDescriptor) => {
      const b = { size: d.size, usage: d.usage, label: d.label, destroy() {}, mirror: new Uint32Array(d.label === 'gpu-instance-pool-state' ? d.size / 4 : 0) };
      if (d.label === 'gpu-instance-pool-state') latest = b;
      return b;
    },
    createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}),
    createShaderModule: () => ({}), createComputePipeline: () => ({}), createBindGroup: () => ({}), pushErrorScope() {}, popErrorScope: async () => null,
    createCommandEncoder: () => ({ copyBufferToBuffer() {}, finish: () => ({}) }),
    queue: { submit() {}, writeBuffer: (b: { label?: string; mirror: Uint32Array }, off: number, data: Uint32Array, lo = 0, n?: number) => {
      if (b.label === 'gpu-instance-pool-state') b.mirror.set(data.subarray(lo, lo + (n ?? data.length - lo)), off / 4);
      if (b.label === 'gpu-instance-pool-meta' && off === 0) meta = data.slice(lo, lo + (n ?? data.length - lo));
    } },
  } as unknown as GPUDevice;
  return { device, state: () => latest?.mirror ?? new Uint32Array(0), meta: () => meta };
}

describe('GPU instance pool state', () => {
  const geometry = { vertexBuffer: {} as GPUBuffer, indexBuffer: {} as GPUBuffer, indexCount: 3, positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) };

  it('keeps a tombstone the CPU record holds (device-recovery rebuild)', () => {
    const { device, state } = stateDevice();
    const pool = new GpuInstancePool(device);
    const records = new ArrayBuffer(2 * INSTANCE_STRIDE_BYTES);
    new DataView(records).setUint32(INSTANCE_STRIDE_BYTES + INSTANCE_FLAGS_OFFSET, INSTANCE_FLAG_HIDDEN, true);
    pool.addTemplate(0, pool.allocate(2), geometry, records, new Float64Array(6), new Float32Array(2));
    pool.flush();
    assert.deepEqual([state()[0]! & POOL_STATE_HIDDEN, state()[1]! & POOL_STATE_HIDDEN], [0, POOL_STATE_HIDDEN]);
  });

  it('brings an occurrence back once a move returns its anchor to the envelope', () => {
    const { device, state } = stateDevice();
    const pool = new GpuInstancePool(device);
    const records = new ArrayBuffer(INSTANCE_STRIDE_BYTES);
    pool.addTemplate(0, pool.allocate(1), geometry, records, new Float64Array([2e9, 0, 0]), new Float32Array(1));
    pool.flush();
    assert.equal(state()[0]! & POOL_STATE_DEAD, POOL_STATE_DEAD);
    pool.refreshTemplate(0, records, new Float64Array([10, 0, 0]), [0]);
    pool.flush();
    assert.equal(state()[0]! & POOL_STATE_DEAD, 0);
  });

  it('drops the pool when the switch turns off', () => {
    const scene = new SceneInstancePool(); scene.setEnabled(true, false, 0);
    scene.ensure(fakeDevice().device);
    assert.equal(scene.setEnabled(false, false), true);
    assert.equal(scene.pool, null);
  });
});

describe('GPU instance palette and groups (normals, compaction)', () => {
  it('separates templates that differ only in normals', () => {
    const groups = new DrawGroups();
    const p = [0, 0, 0, 1, 0, 0, 0, 1, 0];
    const mk = (n: number[]) => ({ vertexBuffer: {} as GPUBuffer, indexBuffer: {} as GPUBuffer, indexCount: 3, positions: new Float32Array(p), normals: new Float32Array(n), indices: new Uint32Array([0, 1, 2]) });
    assert.notEqual(groups.join(0, mk(Array(9).fill(0)), 1), groups.join(1, mk([0, 0, 1, 0, 0, 1, 0, 0, 1]), 1));
  });

  it('compacts to the colours still in use, renumbered densely', () => {
    const palette = new ColourPalette();
    const idx = [0.1, 0.2, 0.3].map((r) => palette.indexOf(new Float32Array([r, 0, 0, 1])));
    for (const i of idx) palette.retain(i);
    palette.release(idx[0]!); palette.release(idx[2]!);
    const remap = palette.compact();
    assert.equal(remap[2], 1);
    assert.equal(palette.colours.length, 8);
    assert.equal(palette.indexOf(new Float32Array([Math.fround(0.2), 0, 0, 1])), 1);
  });
});

describe('GPU instance pool review wave 2', () => {
  const geometry = { vertexBuffer: {} as GPUBuffer, indexBuffer: {} as GPUBuffer, indexCount: 3, positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) };
  const occ = (templateIndex: number, i: number, poolIndex?: number): InstancedOccurrence => ({ templateIndex, byteOffset: i * INSTANCE_STRIDE_BYTES, originalColor: [1, 1, 1, 1], poolIndex });

  it('reuses a removed template\'s range, with fresh state, and re-applies hide to it', () => {
    const { device, state } = stateDevice();
    const scene = new SceneInstancePool(); scene.setEnabled(true, false, 0);
    const pool = scene.ensure(device)!;
    const a = pool.allocate(4);
    pool.addTemplate(0, a, geometry, new ArrayBuffer(4 * INSTANCE_STRIDE_BYTES), new Float64Array(12), new Float32Array(4));
    pool.removeTemplate(0);
    const b = pool.allocate(4);
    assert.equal(b, a, 'the dead range is reused');
    assert.equal(pool.occurrenceCount, 4, 'no growth');
    pool.addTemplate(1, b, geometry, new ArrayBuffer(4 * INSTANCE_STRIDE_BYTES), new Float64Array(12), new Float32Array(4));
    const occurrences = new Map([[7, [occ(1, 2, b + 2)]]]);
    scene.applyVisibility(occurrences, new Set([7]), null);
    pool.flush();
    assert.equal(state()[b]! & POOL_STATE_DEAD, 0);
    assert.equal(state()[b + 2]! & POOL_STATE_USER_HIDDEN, POOL_STATE_USER_HIDDEN);
  });

  it('refuses occurrences past the device buffer limits instead of binding an oversized buffer', () => {
    const { device } = stateDevice({ maxBufferSize: 100 * INSTANCE_STRIDE_BYTES, maxStorageBufferBindingSize: 100 * INSTANCE_STRIDE_BYTES });
    const pool = new GpuInstancePool(device);
    assert.equal(pool.allocate(60), 0);
    assert.equal(pool.allocate(60), -1);
    assert.equal(pool.allocate(40), 60);
  });

  it('marks the hovered model-scoped occurrences, and clears them when hover moves', () => {
    const { device, state } = stateDevice();
    const scene = new SceneInstancePool(); scene.setEnabled(true, false, 0);
    const pool = scene.ensure(device)!;
    pool.addTemplate(0, pool.allocate(3), geometry, new ArrayBuffer(3 * INSTANCE_STRIDE_BYTES), new Float64Array(9), new Float32Array(3));
    const locs = [occ(0, 0, 0), occ(0, 1, 1)];
    scene.setHover(locs, (loc) => loc.poolIndex === 1); // only model-matching occurrence
    pool.flush();
    assert.deepEqual([state()[0]! & POOL_STATE_HOVER, state()[1]! & POOL_STATE_HOVER], [0, POOL_STATE_HOVER]);
    scene.setHover(undefined, () => true);
    pool.flush();
    assert.equal(state()[1]! & POOL_STATE_HOVER, 0);
  });

  it('compacts a full palette only once an entry loses its last user', () => {
    const { device } = stateDevice();
    const pool = new GpuInstancePool(device);
    const n = 0xffff + 2;
    pool.addTemplate(0, pool.allocate(n), geometry, new ArrayBuffer(n * INSTANCE_STRIDE_BYTES), new Float64Array(n * 3), new Float32Array(n));
    const white = [1, 1, 1, 1] as const;
    const colour = (k: number) => new Float32Array([k / n, 0.5, 0.25, 1]);
    for (let i = 0; i < 0xffff; i++) pool.writeLane(i, INSTANCE_COLOR_OFFSET, colour(i), white);
    let compactions = 0;
    const palette = (pool as unknown as { palette: ColourPalette }).palette;
    const original = palette.compact.bind(palette);
    palette.compact = () => { compactions++; return original(); };
    const warn = console.warn; console.warn = () => {};
    try {
      pool.writeLane(0xffff, INSTANCE_COLOR_OFFSET, colour(0xffff), white); // full of live colours: no compaction
      pool.writeLane(0xffff + 1, INSTANCE_COLOR_OFFSET, colour(0xffff + 1), white);
      assert.equal(compactions, 0);
      pool.writeLane(5, INSTANCE_COLOR_OFFSET, new Float32Array(white), white); // occurrence 5 back to its own colour: its entry is free
      pool.writeLane(0xffff, INSTANCE_COLOR_OFFSET, colour(0xffff), white);
      assert.equal(compactions, 1);
    } finally { console.warn = warn; }
  });

  it('Scene refuses the switch while instanced entities exist, even with no live GPU template (#11373, recovery)', () => {
    const scene = new Scene();
    const occurrences = (scene as unknown as { instancedEntityMap: Map<number, InstancedOccurrence[]> }).instancedEntityMap;
    occurrences.set(1, [occ(0, 0)]); // device recovery dropped the GPU templates, the entities remain
    const warn = console.warn; console.warn = () => {};
    try { assert.equal(scene.setGpuInstancing(true), false); } finally { console.warn = warn; }
    occurrences.clear();
    assert.equal(scene.setGpuInstancing(true), true);
  });

  it('a failed recovery switches the pool off with it, so restored templates and later uploads stay on the per-template path (#11373)', () => {
    const scene = new Scene();
    const pools = (scene as unknown as { instancePool: SceneInstancePool }).instancePool;
    const { device } = fakeDevice();
    assert.equal(scene.setGpuInstancing(true, 0), true);
    assert.ok(pools.ensure(device), 'a pool exists before the failed recovery');
    scene.dropGpuInstancePool(); // the catch in restoreSceneGpuResourcesAfterRecovery / the streaming rollback
    assert.equal(scene.getGpuInstancePool(), null);
    assert.equal(pools.enabled, false, 'switched off: a retry restores templates with full per-template records');
    assert.equal(pools.ensure(device), null, 'a later instanced upload starts no pool that would skip them');
  });

  it('a failed recovery rollback also drops the pool rebuilt from the restored templates (#11373)', () => {
    let dropped = 0;
    const host = { batchedMeshes: [], texturedMeshes: [], instancedTemplates: [], sharedTextures: new Map(), dropGpuInstancePool: () => { dropped++; } };
    restoredGpuRollback(host as unknown as Parameters<typeof restoredGpuRollback>[0])();
    assert.equal(dropped, 1);
  });
});

describe('GPU instance pool free ranges', () => {
  it('merges adjacent released ranges so a larger template fits', () => {
    const free = new FreeRanges();
    free.release(8, 4); free.release(0, 4); free.release(4, 4);
    assert.equal(free.take(12), 0);
    assert.equal(free.take(1), -1);
  });
});

describe('GPU instance pool growth (#11373)', () => {
  it('copies the source tables, keeps state and rebinds every view to the new buffers', () => {
    const { device, state } = stateDevice();
    const copies: { from?: string; to?: string; bytes: number }[] = [];
    const bindGroups: { entries: { resource: { buffer: { label?: string } } }[] }[] = [];
    const d = device as unknown as Record<string, unknown>;
    const created: { label?: string }[] = [];
    const createBuffer = d.createBuffer as (desc: GPUBufferDescriptor) => { label?: string };
    d.createBuffer = (desc: GPUBufferDescriptor) => { const b = createBuffer(desc); created.push(b); return b; };
    d.createCommandEncoder = () => ({ copyBufferToBuffer: (a: { label?: string }, _o: number, b: { label?: string }, _p: number, bytes: number) => { copies.push({ from: a.label, to: b.label, bytes }); }, finish: () => ({}) });
    d.createBindGroup = (desc: { entries: { resource: { buffer: { label?: string } } }[] }) => { bindGroups.push(desc); return {}; };
    const geometry = { vertexBuffer: {} as GPUBuffer, indexBuffer: {} as GPUBuffer, indexCount: 3, positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) };
    const pool = new GpuInstancePool(device);
    const records = new ArrayBuffer(2 * INSTANCE_STRIDE_BYTES);
    new DataView(records).setUint32(INSTANCE_STRIDE_BYTES + INSTANCE_FLAGS_OFFSET, INSTANCE_FLAG_HIDDEN, true);
    pool.addTemplate(0, pool.allocate(2), geometry, records, new Float64Array(6), new Float32Array(2));
    pool.flush();
    const before = bindGroups.length;
    const big = 70_000; // past the first capacity step
    pool.addTemplate(1, pool.allocate(big), geometry, new ArrayBuffer(big * INSTANCE_STRIDE_BYTES), new Float64Array(big * 3), new Float32Array(big));
    pool.flush();
    assert.deepEqual(copies.map((c) => [c.from, c.to, c.bytes]), [['gpu-instance-pool-records', 'gpu-instance-pool-records', 2 * INSTANCE_STRIDE_BYTES], ['gpu-instance-pool-cull', 'gpu-instance-pool-cull', 2 * 32]]);
    assert.equal(created.filter((b) => b.label === 'gpu-instance-pool-records').length, 2, 'the copy goes into a newly created buffer');
    assert.equal(bindGroups.length - before, 3, 'one new bind group per cull view');
    for (const g of bindGroups.slice(before)) assert.equal(g.entries[6]!.resource.buffer.label, 'gpu-instance-pool-out-records');
    assert.equal(state()[1]! & POOL_STATE_HIDDEN, POOL_STATE_HIDDEN, 'state survives the growth');
  });
});

describe('GPU instance palette compaction keeps temporarily-dead occurrences (#11373)', () => {
  it('remaps the palette index of an occurrence that left the envelope, so it returns in its colour', () => {
    const { device, state, meta } = stateDevice();
    const pool = new GpuInstancePool(device);
    const geometry = { vertexBuffer: {} as GPUBuffer, indexBuffer: {} as GPUBuffer, indexCount: 3, positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) };
    const n = 0xffff + 2;
    const records = new ArrayBuffer(n * INSTANCE_STRIDE_BYTES);
    pool.addTemplate(0, pool.allocate(n), geometry, records, new Float64Array(n * 3), new Float32Array(n));
    const white = [1, 1, 1, 1] as const;
    const colour = (k: number) => new Float32Array([k / n, 0.25, 0.5, 1]);
    for (let i = 0; i < 0xffff; i++) pool.writeLane(i, INSTANCE_COLOR_OFFSET, colour(i), white); // entries 1..65535
    const anchors = new Float64Array(n * 3); anchors[1 * 3] = 2e9; // occurrence 1 (entry 2) leaves the envelope: DEAD for now
    pool.refreshTemplate(0, records, anchors, [1]);
    pool.writeLane(0, INSTANCE_COLOR_OFFSET, new Float32Array(white), white); // entry 1 loses its last user
    const warn = console.warn; console.warn = () => {};
    try { pool.writeLane(0xffff, INSTANCE_COLOR_OFFSET, colour(0xffff), white); } finally { console.warn = warn; } // compaction
    pool.refreshTemplate(0, records, new Float64Array(n * 3), [1]); // back in the envelope
    pool.flush();
    assert.equal(state()[1]! & POOL_STATE_DEAD, 0);
    assert.equal(state()[1]! >>> 16, 1, 'entry 2 moved to 1 and the occurrence followed it');
    const paletteAt = 4; // one draw group: its base word, padded to 4, then rgba per entry
    const rgba = new Float32Array(meta().buffer, (paletteAt + 1 * 4) * 4, 4);
    assert.deepEqual([...rgba], [...colour(1)], 'entry 1 holds occurrence 1\'s colour, not the one it replaced');
  });
});

describe('DrawGroups.leave O(1) swap-remove', () => {
  const mkGeo = (tag: number) => ({
    vertexBuffer: { tag, kind: 'v' } as unknown as GPUBuffer,
    indexBuffer: { tag, kind: 'i' } as unknown as GPUBuffer,
    indexCount: 3,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  });

  const countMemberReadsOnFullDrain = (n: number): { reads: number; preservedArray: boolean } => {
    const groups = new DrawGroups();
    const base = mkGeo(0);
    const g = groups.join(0, base, 2);
    for (let slot = 1; slot < n; slot++) assert.equal(groups.join(slot, mkGeo(slot), 2), g);
    const group = groups.at(g)!;
    const rawMembers = group.members;
    let reads = 0;
    const proxied = new Proxy(rawMembers, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^(?:0|[1-9]\d*)$/.test(prop)) reads++;
        return Reflect.get(target, prop, receiver);
      },
    });
    group.members = proxied;
    for (let slot = 0; slot < n; slot++) {
      const empty = groups.leave(g, slot);
      assert.equal(empty, slot === n - 1);
      if (!empty) {
        assert.equal(rawMembers[0]!.vertexBuffer, base.vertexBuffer, 'shared vertex buffer stays intact after swap-remove');
        assert.equal(rawMembers[0]!.indexBuffer, base.indexBuffer, 'shared index buffer stays intact after swap-remove');
      }
    }
    return { reads, preservedArray: groups.at(g)!.members === proxied };
  };

  it('scales linearly across full group drains instead of scanning members quadratically', () => {
    const small = countMemberReadsOnFullDrain(64);
    const large = countMemberReadsOnFullDrain(256);
    assert.equal(small.preservedArray, true, 'leave mutates members in place without filter reallocation');
    assert.equal(large.preservedArray, true);
    assert.ok(large.reads <= 256 * 4, `expected O(1) reads per leave, got ${large.reads} for 256 members`);
    assert.ok(large.reads / Math.max(1, small.reads) < 5, `expected linear scaling (~4x), got ${(large.reads / Math.max(1, small.reads)).toFixed(2)}x`);
  });

  it('tracks moved slots across interleaved joins, middle/front/back leaves, cpu release, duplicates, and clear', () => {
    const groups = new DrawGroups();
    const shared = mkGeo(1);
    const g = groups.join(10, shared, 3);
    assert.equal(groups.join(20, mkGeo(2), 5), g);
    assert.equal(groups.join(30, mkGeo(3), 7), g);
    assert.equal(groups.join(40, mkGeo(4), 11), g);

    // Out-of-range group and unknown slots are safe no-ops.
    assert.equal(groups.leave(999, 10), true);
    assert.equal(groups.leave(g, 999), false);

    // Remove front (swaps 40 into index 0), then remove the moved slot 40, then middle 20.
    assert.equal(groups.leave(g, 10), false);
    assert.equal(groups.leave(g, 10), false, 'double-leave is idempotent');
    assert.equal(groups.at(g)!.members[0]!.vertexBuffer, shared.vertexBuffer);
    assert.equal(groups.leave(g, 40), false);
    groups.releaseCpu();
    assert.equal(groups.join(50, mkGeo(5), 13), g, 'new template still joins after releaseCpu and swap-remove');
    assert.equal(groups.leave(g, 20), false);
    groups.layout(5);
    assert.equal(groups.at(g)!.capacity, 7 + 13);

    // Duplicate-slot fallback preserves full removal semantics, then returns to indexed mode.
    assert.equal(groups.join(50, mkGeo(6), 17), g);
    groups.layout(5);
    assert.equal(groups.at(g)!.capacity, 7 + 13 + 17);
    assert.equal(groups.leave(g, 50), false);
    groups.layout(5);
    assert.equal(groups.at(g)!.capacity, 7);
    const afterDedup = groups.at(g)!.members;
    assert.equal(groups.leave(g, 30), true);
    assert.equal(groups.at(g)!.members, afterDedup, 'group returns to in-place O(1) swap-remove after duplicates clear');
    groups.layout(5);
    assert.equal(groups.at(g)!.capacity, 0);

    // Clearing while a live duplicate-slot group at id 0 exists resets duplicate-tracking and index state.
    groups.clear();
    const gDup = groups.join(0, mkGeo(7), 2);
    assert.equal(gDup, 0);
    assert.equal(groups.join(0, mkGeo(8), 3), gDup);
    groups.clear();
    assert.equal(groups.length, 0);
    const gNew = groups.join(0, mkGeo(9), 4);
    assert.equal(gNew, 0);
    assert.equal(groups.join(1, mkGeo(10), 5), gNew);
    const freshMembers = groups.at(gNew)!.members;
    assert.equal(groups.leave(gNew, 0), false);
    assert.equal(groups.at(gNew)!.members, freshMembers, 'clear() resets duplicate-slot fallback for reused group id 0');
    assert.equal(groups.leave(gNew, 1), true);
  });
});
