/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * X-Ray on GPU-instanced occurrences (#2606).
 *
 * The instanced pass used to receive only the hide and isolate sets, so
 * ghosting stopped at the flat geometry: on a model whose facade is instanced —
 * the #2558 tower is exactly that — the user asked to fade the building and got
 * a solid facade standing in front of a ghosted interior. The Cesium world view
 * had already started fading them (#2591), which is how the gap surfaced.
 *
 * These assert on the bytes written to the instance colour lane, since that is
 * where the fade actually lives. No GPU is needed: the scene only asks the
 * device for sized buffers and writes into them.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { Scene } from './scene.js';
import { planInstancedGhosting } from './instanced-ghost-plan.js';
import { INSTANCE_COLOR_OFFSET, INSTANCE_STRIDE_BYTES } from './instanced-render.js';
import { DEFAULT_GHOST_ALPHA } from './overlay-routing.js';
import type { DecodedInstancedShard } from '@ifc-lite/geometry';
import type { RenderPipeline } from './pipeline.js';

(globalThis as Record<string, unknown>).GPUBufferUsage = {
  MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16,
  VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512,
};

/** Records every colour write so the fade can be read back. */
function fakeDevice() {
  const writes: Array<{ offset: number; data: number[] }> = [];
  const device = {
    limits: { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
    createBuffer: (desc: { size: number }) => {
      const backing = new ArrayBuffer(desc.size);
      return {
        size: desc.size,
        getMappedRange: () => backing,
        unmap() {},
        destroy() {},
      };
    },
    queue: {
      writeBuffer: (_buf: unknown, offset: number, data: ArrayBufferView) => {
        writes.push({ offset, data: Array.from(new Float32Array((data as Float32Array).buffer)) });
      },
    },
  };
  return { device: device as unknown as GPUDevice, writes };
}

function rowMajorTranslation(x: number): Float32Array {
  return new Float32Array([1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}

/** One opaque unit-triangle occurrence per entity id. */
function shard(entityIds: number[]): DecodedInstancedShard {
  const templates = [];
  const instances = [];
  for (let t = 0; t < entityIds.length; t++) {
    templates.push({
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
      origin: [0, 0, 0] as [number, number, number],
    });
    instances.push({
      templateIndex: t,
      entityId: entityIds[t],
      color: [0.4, 0.5, 0.6, 1] as [number, number, number, number],
      transform: rowMajorTranslation(t),
    });
  }
  return { templates, instances, carriesItemIds: false };
}

/** The instance colour lane is f32, so 0.12 reads back as 0.11999999…. Compare
 *  at the precision the GPU actually stores. */
const F32 = (n: number) => Math.fround(n);
const GHOST = F32(DEFAULT_GHOST_ALPHA);

/** The alphas written since the marker, in write order. */
function alphasSince(writes: Array<{ data: number[] }>, from: number): number[] {
  return writes.slice(from).filter((w) => w.data.length === 4).map((w) => w.data[3]);
}

function sceneWith(ids: number[]) {
  const { device, writes } = fakeDevice();
  const scene = new Scene();
  scene.addInstancedShard(device, shard(ids), 0);
  return { scene, device, writes };
}

/** One template so that a write's byte offset identifies the occurrence. */
function repeatedShard(count: number): DecodedInstancedShard {
  const base = shard([1]);
  const instance = base.instances[0]!;
  return { ...base, instances: Array.from({ length: count }, (_, i) => ({ ...instance, entityId: i + 1 })) };
}

describe('instanced X-Ray on camera frames (#2606)', () => {
  it('skips the 100k-id plan and its per-id map entries for unchanged exemptions', () => {
    const { device } = fakeDevice();
    // Count writes without retaining an extra copy of the upload and 99,998 colours.
    let writes = 0;
    device.queue.writeBuffer = () => { writes++; };
    const scene = new Scene();
    scene.addInstancedShard(device, repeatedShard(100_000), 0);
    const entities = scene.instancedEntityMap;
    const keys = entities.keys.bind(entities);
    const has = entities.has.bind(entities);
    let walks = 0, probes = 0;
    entities.keys = () => { walks++; return keys(); };
    entities.has = (id) => { probes++; return has(id); };
    const mark = writes;
    scene.setInstancedGhosting(new Set([1, 2]), new Set([2]), 0.25);
    assert.equal(walks, 1);
    assert.equal(writes - mark, 99_998);
    assert.equal(scene.instancedGhosted.size, 99_998);

    const afterFade = writes;
    walks = probes = 0;
    // Fresh sets, different order, overlapping selection and an id from a flat batch.
    scene.setInstancedGhosting(new Set([2, 1, 200_000]), new Set([2]), 0.25, new Map());
    assert.equal(walks, 0);
    assert.equal(probes, 3);
    assert.equal(writes, afterFade);
    assert.equal(scene.hasTransparentInstances(), true);
    scene.clear();
  });

  it('matches the full planner in map order and colour writes across edits and overrides', () => {
    const { device, writes } = fakeDevice();
    const scene = new Scene();
    scene.addInstancedShard(device, repeatedShard(6), 0);
    const except = new Set([1, 2]);
    const selected = new Set([2, 3]);
    const overrides = new Map<number, number>();
    let current = new Map<number, number>();
    let dirty = true;
    function frame(ghostExceptIds: Set<number> | null = except, ghostAlpha = 0.25) {
      const plan = planInstancedGhosting({
        ghostExceptIds, selectedIds: selected, overrides, ghostAlpha, dirty, current,
        instancedIds: scene.instancedEntityMap,
      });
      const mark = writes.length;
      scene.setInstancedGhosting(ghostExceptIds, selected, ghostAlpha, overrides);
      const expected = [...plan.toRestore, ...plan.toFade].map(id => ({
        offset: (id - 1) * INSTANCE_STRIDE_BYTES + INSTANCE_COLOR_OFFSET,
        data: [0.4, 0.5, 0.6, plan.next.get(id) ?? 1].map(F32),
      }));
      assert.deepEqual(writes.slice(mark), expected);
      if (plan.changed) current = plan.next;
      dirty = false;
      assert.deepEqual([...scene.instancedGhosted], [...current]);
      assert.equal(scene.hasTransparentInstances(), current.size !== 0);
    }
    frame();
    scene.setInstancedVisibility(new Set([4]), new Set([1, 3, 4]));
    frame();
    except.delete(1); except.add(5); // same size, different solid id
    frame();
    selected.delete(3); selected.add(4);
    frame();
    selected.clear(); // no newly exempt id, only the count catches this
    frame();
    overrides.set(3, 0.5);
    frame();
    overrides.clear();
    frame();
    frame(except, 0.75);
    frame(except, 0.99);
    frame(new Set());
    frame(null);
    frame(new Set());
    scene.clear();
  });

  it('rejects stale membership after removal even when the faded count still fits', () => {
    const { scene, device, writes } = sceneWith([1, 2]);
    scene.addInstancedShard(device, shard([3]), 1);
    scene.setInstancedGhosting(new Set([1]), null, 0.25);
    scene.removeInstancedTemplatesForModel(1);
    const mark = writes.length;
    // Formerly {2,3}, now {1,2}. Neither set intersects the empty exemption.
    scene.setInstancedGhosting(new Set(), null, 0.25);
    assert.deepEqual([...scene.instancedGhosted.keys()], [1, 2]);
    assert.deepEqual(alphasSince(writes, mark), [0.25]);
    scene.clear();
    const cleared = writes.length;
    scene.setInstancedGhosting(new Set(), null, 0.25);
    assert.equal(writes.length, cleared);
    assert.equal(scene.hasTransparentInstances(), false);
    scene.addInstancedShard(device, shard([1, 2]), 0);
    const reloaded = writes.length;
    scene.setInstancedGhosting(new Set(), null, 0.25);
    assert.deepEqual(alphasSince(writes, reloaded), [0.25, 0.25]);
    scene.clear();
  });
});

describe('setInstancedGhosting (#2606)', () => {
  it('fades occurrences outside the except-set to the ghost alpha', () => {
    const { scene, writes } = sceneWith([1, 2]);
    const mark = writes.length;

    scene.setInstancedGhosting(new Set([1]), null, DEFAULT_GHOST_ALPHA);

    // Only entity 2 is outside the set, so exactly one fade is written.
    assert.deepEqual(alphasSince(writes, mark), [GHOST]);
  });

  it('leaves the excepted set solid', () => {
    const { scene, writes } = sceneWith([1, 2]);
    const mark = writes.length;

    scene.setInstancedGhosting(new Set([1, 2]), null, DEFAULT_GHOST_ALPHA);

    assert.deepEqual(alphasSince(writes, mark), [], 'nothing to fade, nothing written');
  });

  it('exempts the selection, as the flat path does', () => {
    const { scene, writes } = sceneWith([1, 2]);
    const mark = writes.length;

    scene.setInstancedGhosting(new Set([1]), new Set([2]), DEFAULT_GHOST_ALPHA);

    assert.deepEqual(alphasSince(writes, mark), [], 'the selected occurrence stays solid');
  });

  it('restores the original alpha when X-Ray is cleared', () => {
    const { scene, writes } = sceneWith([1, 2]);
    scene.setInstancedGhosting(new Set([1]), null, DEFAULT_GHOST_ALPHA);
    const mark = writes.length;

    scene.setInstancedGhosting(null, null, DEFAULT_GHOST_ALPHA);

    assert.deepEqual(alphasSince(writes, mark), [1], 'back to the occurrence colour');
  });

  it('reports translucent instances, so the transparent sub-pass runs', () => {
    const { scene } = sceneWith([1, 2]);
    assert.equal(scene.hasTransparentInstances(), false);

    scene.setInstancedGhosting(new Set([1]), null, DEFAULT_GHOST_ALPHA);
    assert.equal(scene.hasTransparentInstances(), true, 'a fade nobody draws is not a fade');

    scene.setInstancedGhosting(null, null, DEFAULT_GHOST_ALPHA);
    assert.equal(scene.hasTransparentInstances(), false);
  });

  it('writes nothing when the ghost set has not changed', () => {
    const { scene, writes } = sceneWith([1, 2]);
    scene.setInstancedGhosting(new Set([1]), null, DEFAULT_GHOST_ALPHA);
    const mark = writes.length;

    scene.setInstancedGhosting(new Set([1]), null, DEFAULT_GHOST_ALPHA);

    assert.deepEqual(alphasSince(writes, mark), [], 'a per-frame call must be a no-op');
  });

  it('ghosts everything for an empty except-set, which is not the same as null', () => {
    const { scene, writes } = sceneWith([1, 2]);
    const mark = writes.length;

    scene.setInstancedGhosting(new Set(), null, DEFAULT_GHOST_ALPHA);

    assert.deepEqual(alphasSince(writes, mark), [GHOST, GHOST]);
  });

  it('keeps an occurrence with a deliberate colour override solid, as the flat path does (#13209)', () => {
    const { scene, writes } = sceneWith([1, 2, 3]);
    scene.setInstancedColorOverrides(new Map([[2, [1, 0, 0, 1] as const]]));
    const mark = writes.length;

    scene.setInstancedGhosting(new Set([1]), null, DEFAULT_GHOST_ALPHA);

    assert.deepEqual(alphasSince(writes, mark), [GHOST], 'only entity 3 fades; entity 2 keeps its solid override');
  });

  it('decides from its own copy of the colour overrides, as the flat path does (#13209)', () => {
    // A caller can mutate a tint tuple after handing it over (#5490). The flat
    // path keeps a copy, so the instanced ghost decision has to read one too.
    const { scene, device, writes } = sceneWith([1, 2]);
    const tint: [number, number, number, number] = [1, 0, 0, 1];
    scene.setColorOverrides(new Map([[2, tint]]), device, {} as RenderPipeline);
    tint[3] = 0.15; // would turn it ghost-tier, and fade it, if the caller's tuple were read
    const mark = writes.length;

    scene.setInstancedGhosting(new Set([1]), null, DEFAULT_GHOST_ALPHA);

    assert.deepEqual(alphasSince(writes, mark), []);
  });

  it('fades an occurrence once its deliberate override is dropped (#13209)', () => {
    const { scene, writes } = sceneWith([1, 2]);
    scene.setInstancedColorOverrides(new Map([[2, [1, 0, 0, 1] as const]]));
    scene.setInstancedGhosting(new Set([1]), null, DEFAULT_GHOST_ALPHA);

    scene.setInstancedColorOverrides(null);
    const mark = writes.length;
    scene.setInstancedGhosting(new Set([1]), null, DEFAULT_GHOST_ALPHA);

    const last = writes.slice(mark).filter((w) => w.data.length === 4).at(-1);
    assert.deepEqual(last?.data, [F32(0.4), F32(0.5), F32(0.6), GHOST], 'its own colour at the ghost alpha');
  });

  it('fades an occurrence whose colour override is ghost-tier, in its own colour', () => {
    const { scene, writes } = sceneWith([1, 2]);
    scene.setInstancedColorOverrides(new Map([[2, [0.6, 0.6, 0.6, 0.15] as const]]));
    const mark = writes.length;

    scene.setInstancedGhosting(new Set([1]), null, DEFAULT_GHOST_ALPHA);

    const faded = writes.slice(mark).filter((w) => w.data.length === 4).at(-1);
    assert.deepEqual(faded?.data, [F32(0.4), F32(0.5), F32(0.6), GHOST]);
  });

  it('un-fades an occurrence when a deliberate override lands while ghosted (#13209)', () => {
    const { scene, writes } = sceneWith([1, 2]);
    scene.setInstancedGhosting(new Set([1]), null, DEFAULT_GHOST_ALPHA);

    scene.setInstancedColorOverrides(new Map([[2, [1, 0, 0, 1] as const]]));
    const mark = writes.length;
    scene.setInstancedGhosting(new Set([1]), null, DEFAULT_GHOST_ALPHA); // next frame

    const last = writes.slice(mark).filter((w) => w.data.length === 4).at(-1);
    assert.deepEqual(last?.data, [1, 0, 0, 1]);
    assert.equal(scene.hasTransparentInstances(), false);
  });

  it('keeps the fade when an override is DROPPED while ghosted', () => {
    // The composition seam's other direction, and the one that reintroduced the
    // bug: dropping an override restores full alpha, and the ghost set has not
    // changed — so without a dirty flag the per-frame call early-returns and the
    // occurrence sits solid inside an otherwise ghosted model, forever. A
    // ghost-tier override, since a deliberate one is not ghosted at all (#13209).
    const { scene, writes } = sceneWith([1, 2]);
    scene.setInstancedColorOverrides(new Map([[2, [0.6, 0.6, 0.6, 0.15] as const]]));
    scene.setInstancedGhosting(new Set([1]), null, DEFAULT_GHOST_ALPHA);

    scene.setInstancedColorOverrides(null);
    const mark = writes.length;
    scene.setInstancedGhosting(new Set([1]), null, DEFAULT_GHOST_ALPHA); // next frame

    assert.deepEqual(alphasSince(writes, mark), [GHOST], 'the fade must be re-applied');
  });

  it('fades occurrences that stream in while X-Ray is already on', () => {
    // A shard arriving mid-session adds occurrences at their uploaded solid
    // colour under an id the ghost set already contains — invisible to a
    // membership diff.
    // Deliberately an id ALREADY in the ghost set: a new id would change
    // membership and be caught by the diff, so it would not test this at all.
    const { scene, device, writes } = sceneWith([1, 2]);
    scene.setInstancedGhosting(new Set([1]), null, DEFAULT_GHOST_ALPHA);

    scene.addInstancedShard(device, shard([2]), 0);
    const mark = writes.length;
    scene.setInstancedGhosting(new Set([1]), null, DEFAULT_GHOST_ALPHA); // next frame

    // Two writes: the fade is re-applied to BOTH occurrences of id 2 — the one
    // that was already there and the one that just streamed in.
    assert.deepEqual(alphasSince(writes, mark), [GHOST, GHOST], 'the new occurrence must fade too');
  });

  it('re-applies when the ghost alpha changes but the set does not', () => {
    const { scene, writes } = sceneWith([1, 2]);
    scene.setInstancedGhosting(new Set([1]), null, DEFAULT_GHOST_ALPHA);
    const mark = writes.length;

    scene.setInstancedGhosting(new Set([1]), null, 0.5);

    assert.deepEqual(alphasSince(writes, mark), [F32(0.5)]);
  });

  it('restores to the override, not the original colour, when X-Ray clears', () => {
    const { scene, writes } = sceneWith([1, 2]);
    scene.setInstancedColorOverrides(new Map([[2, [1, 0, 0, 1] as const]]));
    // A user fade is what still fades a deliberate override under X-Ray (#13209).
    scene.setInstancedGhosting(new Set([1]), null, DEFAULT_GHOST_ALPHA, new Map([[2, 0.5]]));
    const mark = writes.length;

    scene.setInstancedGhosting(null, null, DEFAULT_GHOST_ALPHA, null);

    const restored = writes.slice(mark).filter((w) => w.data.length === 4).at(-1);
    assert.deepEqual(restored?.data, [1, 0, 0, 1], 'the lens tint must not be lost');
  });
});

describe('setInstancedGhosting with per-element alphas (#13179)', () => {
  it('fades an overridden occurrence to its own alpha, with no X-Ray, and reports it translucent', () => {
    const { scene, writes } = sceneWith([1, 2]);
    const mark = writes.length;

    scene.setInstancedGhosting(null, null, DEFAULT_GHOST_ALPHA, new Map([[2, 0.3]]));

    assert.deepEqual(alphasSince(writes, mark), [F32(0.3)]);
    assert.equal(scene.hasTransparentInstances(), true);
  });

  it('restores the occurrence when its override is dropped', () => {
    const { scene, writes } = sceneWith([1, 2]);
    scene.setInstancedGhosting(null, null, DEFAULT_GHOST_ALPHA, new Map([[2, 0.3]]));
    const mark = writes.length;

    scene.setInstancedGhosting(null, null, DEFAULT_GHOST_ALPHA, new Map());

    assert.deepEqual(alphasSince(writes, mark), [1]);
    assert.equal(scene.hasTransparentInstances(), false);
  });

  it('keeps a lens tint and takes the override alpha', () => {
    const { scene, writes } = sceneWith([1, 2]);
    scene.setInstancedColorOverrides(new Map([[2, [1, 0, 0, 1] as const]]));
    const mark = writes.length;

    scene.setInstancedGhosting(null, null, DEFAULT_GHOST_ALPHA, new Map([[2, 0.5]]));

    assert.deepEqual(writes.slice(mark).filter((w) => w.data.length === 4).at(-1)?.data, [1, 0, 0, 0.5]);
  });

  it('drops a ghost-tier lens colour for the original one, as the flat path does (#13179)', () => {
    const { scene, writes } = sceneWith([1, 2]);
    scene.setInstancedGhosting(null, null, DEFAULT_GHOST_ALPHA, new Map([[2, 0.5]]));
    const mark = writes.length;

    scene.setInstancedColorOverrides(new Map([[2, [0.6, 0.6, 0.6, 0.15] as const]]));

    const last = writes.slice(mark).filter((w) => w.data.length === 4).at(-1)?.data;
    assert.deepEqual(last, [F32(0.4), F32(0.5), F32(0.6), 0.5], 'the original colour at the fade, not the ghost-tier grey');
  });
});
