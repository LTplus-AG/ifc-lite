/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15027: an element owning both plain (flat) and repeated (instanced) shapes
 * must expose the union of both in `Scene.getEntityBoundingBox` and
 * `boundingBoxes` regardless of upload order, before and after
 * `releaseGeometryData()` / `finishEphemeralStreaming()`, without recomputing
 * the union on repeated reads.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import type { RenderPipeline } from './pipeline.js';
import type { InstancedOccurrence } from './scene-instance-types.js';
import { Scene } from './scene.js';
import { filterVisibleSelectionBoxes } from './scene-snapshot-batches.js';

(globalThis as Record<string, unknown>).GPUBufferUsage = {
  MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16,
  VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512,
};

const ENTITY_ID = 5;
const BOX_INDICES = new Uint32Array([
  0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6,
  0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2,
  2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0,
]);
const boxPositions = (x: number) => new Float32Array([
  x, 0, 0, x + 1, 0, 0, x + 1, 1, 0, x, 1, 0,
  x, 0, 1, x + 1, 0, 1, x + 1, 1, 1, x, 1, 1,
]);
const boxNormals = () => new Float32Array(24).fill(Math.SQRT1_2);

// Orthographic viewProj (column-major): x in [-5, 25] -> [-1, 1], y in [-5, 5] -> [-1, 1], z in [-10, 10] -> [0, 1].
// On a 300x100 viewport, x=[-0.5..0.5] projects to px [45..55] and x=[20..21] projects to px [250..260].
const VIEW_PROJ = new Float32Array([
  1 / 15, 0, 0, 0,
  0, 0.2, 0, 0,
  0, 0, 0.05, 0,
  -2 / 3, 0, 0.5, 1,
]);

function fakeGpu(): { device: GPUDevice; pipeline: RenderPipeline } {
  const device = {
    limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 },
    createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, destroy() {} }),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({ copyBufferToBuffer() {}, finish: () => ({}) }),
    queue: { writeBuffer() {}, submit() {} },
  } as unknown as GPUDevice;
  const pipeline = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) } as unknown as RenderPipeline;
  return { device, pipeline };
}

function plainMesh(expressId: number, x: number): MeshData {
  return {
    expressId,
    ifcType: 'IfcWall',
    modelIndex: 0,
    color: [1, 0, 0, 1],
    positions: boxPositions(x),
    normals: boxNormals(),
    indices: BOX_INDICES.slice(),
  };
}

function repeatedShard(expressId: number, x: number): DecodedInstancedShard {
  return {
    templates: [{ positions: boxPositions(0), normals: boxNormals(), indices: BOX_INDICES, origin: [0, 0, 0] }],
    instances: [{
      templateIndex: 0,
      entityId: expressId,
      color: [0, 1, 0, 1],
      transform: new Float32Array([1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    }],
    carriesItemIds: false,
  };
}

async function buildMixedScene(order: 'plain-first' | 'repeated-first', finalize = true): Promise<Scene> {
  const { device, pipeline } = fakeGpu();
  const scene = new Scene(undefined, () => true);
  scene.setQuantizedBatches(true);
  const addPlain = () => {
    scene.queueMeshes([plainMesh(ENTITY_ID, 20)]);
    scene.flushPending(device, pipeline, 1000);
  };
  const addRepeated = () => {
    scene.addInstancedShard(device, repeatedShard(ENTITY_ID, -0.5), 0);
  };
  if (order === 'plain-first') {
    addPlain();
    addRepeated();
  } else {
    addRepeated();
    addPlain();
  }
  if (finalize) await scene.finalizeStreamingAsync(device, pipeline);
  return scene;
}

function assertUnionAndQueries(scene: Scene, label: string): void {
  const box = scene.getEntityBoundingBox(ENTITY_ID);
  assert.ok(box, `${label}: bounding box present`);
  assert.equal(box.min.x, -0.5, `${label}: min.x includes repeated part`);
  assert.equal(box.max.x, 21, `${label}: max.x includes plain part`);
  assert.equal(box.min.z, -1, `${label}: min.z includes repeated part`);
  assert.equal(box.max.z, 1, `${label}: max.z includes plain part`);

  // Caching check: repeated calls reuse the cached box object without recomputing the union.
  assert.strictEqual(scene.getEntityBoundingBox(ENTITY_ID), box, `${label}: second read hits cached union`);

  // CPU picking hits both the repeated part (x=0) and the plain part (x=20.5).
  assert.equal(scene.raycast({ x: 0, y: 0.5, z: 5 }, { x: 0, y: 0, z: -1 })?.expressId, ENTITY_ID, `${label}: raycast hits repeated part`);
  assert.equal(scene.raycast({ x: 20.5, y: 0.5, z: 5 }, { x: 0, y: 0, z: -1 })?.expressId, ENTITY_ID, `${label}: raycast hits plain part`);

  // Rectangle selection selects the entity when dragging tightly around either part alone.
  assert.deepEqual([...scene.selectRect(40, 0, 60, 100, 300, 100, VIEW_PROJ)], [ENTITY_ID], `${label}: rect around repeated part selects entity`);
  assert.deepEqual([...scene.selectRect(240, 0, 270, 100, 300, 100, VIEW_PROJ)], [ENTITY_ID], `${label}: rect around plain part selects entity`);
}

describe('mixed plain + repeated entity bounding boxes (#15027)', () => {
  for (const order of ['plain-first', 'repeated-first'] as const) {
    it(`unions plain and repeated bounds (${order}), before and after releaseGeometryData`, async () => {
      const scene = await buildMixedScene(order, true);
      assertUnionAndQueries(scene, `${order} before release`);

      // Release without touching getEntityBoundingBox first on a fresh scene so release itself must fold both.
      const fresh = await buildMixedScene(order, true);
      fresh.releaseGeometryData();
      assertUnionAndQueries(fresh, `${order} after release (unwarmed)`);

      scene.releaseGeometryData();
      assertUnionAndQueries(scene, `${order} after release (warmed)`);
    });

    it(`preserves plain and repeated union across finishEphemeralStreaming (${order})`, async () => {
      const scene = await buildMixedScene(order, false);
      scene.finishEphemeralStreaming();
      assertUnionAndQueries(scene, `${order} after finishEphemeralStreaming`);
    });

    it(`preserves plain and repeated union in ephemeralStreamingMode (${order})`, () => {
      const { device, pipeline } = fakeGpu();
      const scene = new Scene(undefined, () => true);
      scene.setEphemeralStreamingMode(true);
      const addPlain = () => {
        scene.queueMeshes([plainMesh(ENTITY_ID, 20)]);
        scene.flushPending(device, pipeline, 1000);
      };
      const addRepeated = () => {
        scene.addInstancedShard(device, repeatedShard(ENTITY_ID, -0.5), 0);
      };
      if (order === 'plain-first') {
        addPlain();
        addRepeated();
      } else {
        addRepeated();
        addPlain();
      }
      scene.finishEphemeralStreaming();
      assertUnionAndQueries(scene, `${order} ephemeralStreamingMode`);
    });
  }

  it('keeps the union of plain and repeated parts after translateMeshesForEntity and rotateMeshesForEntity', async () => {
    const scene = await buildMixedScene('plain-first', true);
    assert.equal(scene.translateMeshesForEntity(ENTITY_ID, [2, 0, 0]), true);
    const moved = scene.getEntityBoundingBox(ENTITY_ID);
    assert.ok(moved);
    assert.equal(moved.min.x, 1.5);
    assert.equal(moved.max.x, 23);
    assert.strictEqual(scene.getEntityBoundingBox(ENTITY_ID), moved);
    assert.equal(scene.raycast({ x: 22.5, y: 0.5, z: 5 }, { x: 0, y: 0, z: -1 })?.expressId, ENTITY_ID);

    assert.equal(scene.rotateMeshesForEntity(ENTITY_ID, Math.PI / 2, [22, 0, 0.5]), true);
    const rotated = scene.getEntityBoundingBox(ENTITY_ID);
    assert.ok(rotated);
    assert.equal(rotated.min.x, 1.5, 'repeated part stays in box after rotating plain part');
    assert.ok(Math.abs(rotated.max.x - 22.5) < 1e-5, 'off-center rotation shrinks max.x from 23 to 22.5');
    assert.strictEqual(scene.getEntityBoundingBox(ENTITY_ID), rotated);
  });

  it('shrinks a mixed entity box to its surviving plain part when removeInstancedTemplatesForModel removes its last occurrence', async () => {
    const assertSurvivingPlainOnly = (scene: Scene, label: string) => {
      assert.equal(scene.removeInstancedTemplatesForModel(0), 1, `${label}: removed template`);
      const after = scene.getEntityBoundingBox(ENTITY_ID);
      assert.ok(after, `${label}: surviving plain part keeps its bounding box`);
      assert.equal(after.min.x, 20, `${label}: removed repeated part no longer widens min.x`);
      assert.equal(after.max.x, 21, `${label}: surviving plain max.x`);
      assert.strictEqual(scene.getEntityBoundingBox(ENTITY_ID), after, `${label}: cached`);
      assert.equal(scene.raycast({ x: 20.5, y: 0.5, z: 5 }, { x: 0, y: 0, z: -1 })?.expressId, ENTITY_ID, `${label}: raycast hits plain part`);
      assert.deepEqual([...scene.selectRect(240, 0, 270, 100, 300, 100, VIEW_PROJ)], [ENTITY_ID], `${label}: rect selects plain part`);
    };

    const resident = await buildMixedScene('plain-first', true);
    const before = resident.getEntityBoundingBox(ENTITY_ID);
    assert.ok(before && before.min.x === -0.5 && before.max.x === 21);
    assertSurvivingPlainOnly(resident, 'resident');

    const released = await buildMixedScene('plain-first', true);
    released.releaseGeometryData();
    assertSurvivingPlainOnly(released, 'after releaseGeometryData');

    const retainedEphemeral = await buildMixedScene('plain-first', false);
    retainedEphemeral.finishEphemeralStreaming();
    assertSurvivingPlainOnly(retainedEphemeral, 'after finishEphemeralStreaming (retained)');

    const { device, pipeline } = fakeGpu();
    const ephemeral = new Scene(undefined, () => true);
    ephemeral.setEphemeralStreamingMode(true);
    ephemeral.queueMeshes([plainMesh(ENTITY_ID, 20)]);
    ephemeral.flushPending(device, pipeline, 1000);
    ephemeral.addInstancedShard(device, repeatedShard(ENTITY_ID, -0.5), 0);
    ephemeral.finishEphemeralStreaming();
    assertSurvivingPlainOnly(ephemeral, 'after finishEphemeralStreaming (ephemeralStreamingMode)');
  });

  it('keeps released plain bounds alongside surviving instances when removeInstancedTemplatesForModel removes one of two instanced models', async () => {
    const { device, pipeline } = fakeGpu();
    const scene = new Scene(undefined, () => true);
    scene.setQuantizedBatches(true);
    scene.queueMeshes([plainMesh(ENTITY_ID, 20)]);
    scene.flushPending(device, pipeline, 1000);
    scene.addInstancedShard(device, repeatedShard(ENTITY_ID, -0.5), 1);
    scene.addInstancedShard(device, repeatedShard(ENTITY_ID, 5), 2);
    await scene.finalizeStreamingAsync(device, pipeline);
    scene.releaseGeometryData();

    assert.equal(scene.removeInstancedTemplatesForModel(1), 1);
    const after = scene.getEntityBoundingBox(ENTITY_ID);
    assert.ok(after, 'surviving plain + model-2 instanced bounds preserved');
    assert.equal(after.min.x, 5, 'model-1 occurrence removed, model-2 occurrence kept');
    assert.equal(after.max.x, 21, 'released plain part kept');
    assert.equal(scene.raycast({ x: 20.5, y: 0.5, z: 5 }, { x: 0, y: 0, z: -1 })?.expressId, ENTITY_ID);
  });

  it('clears unfolded state on setModelTranslation so the moved union is already cached', async () => {
    const scene = await buildMixedScene('plain-first', true);
    // Keep entity unwarmed before moving the model so flatBoundsUnfolded is populated.
    assert.equal(scene.setModelTranslation(0, [10, 0, 0]), true);
    const cached = scene.boundingBoxes.get(ENTITY_ID);
    assert.ok(cached);
    const first = scene.getEntityBoundingBox(ENTITY_ID);
    assert.strictEqual(first, cached, 'model translation already folded flat + instanced bounds into cache');
    assert.equal(first.min.x, 9.5);
    assert.equal(first.max.x, 31);
    assert.strictEqual(scene.getEntityBoundingBox(ENTITY_ID), first);
  });

  it('scopes color-merged entityIds vertices per entity when folding plain bounds into a mixed entity', async () => {
    const OTHER_ID = 99;
    const { device, pipeline } = fakeGpu();
    const scene = new Scene(undefined, () => true);
    scene.setQuantizedBatches(true);
    scene.addInstancedShard(device, repeatedShard(ENTITY_ID, -0.5), 0);

    const aPos = boxPositions(20);
    const bPos = boxPositions(100);
    const positions = new Float32Array(aPos.length + bPos.length);
    positions.set(aPos, 0);
    positions.set(bPos, aPos.length);
    const normals = new Float32Array(positions.length).fill(Math.SQRT1_2);
    const indices = new Uint32Array(BOX_INDICES.length * 2);
    indices.set(BOX_INDICES, 0);
    for (let i = 0; i < BOX_INDICES.length; i++) indices[BOX_INDICES.length + i] = BOX_INDICES[i] + 8;
    const entityIds = new Uint32Array(16);
    entityIds.fill(ENTITY_ID, 0, 8);
    entityIds.fill(OTHER_ID, 8, 16);

    scene.queueMeshes([{
      expressId: ENTITY_ID,
      ifcType: 'IfcWall',
      modelIndex: 0,
      color: [1, 0, 0, 1],
      positions,
      normals,
      indices,
      entityIds,
    }]);
    scene.flushPending(device, pipeline, 1000);
    await scene.finalizeStreamingAsync(device, pipeline);

    const mixed = scene.getEntityBoundingBox(ENTITY_ID);
    assert.ok(mixed);
    assert.equal(mixed.min.x, -0.5, 'includes repeated part');
    assert.equal(mixed.max.x, 21, 'excludes other entity vertices at x=[100..101]');

    const other = scene.getEntityBoundingBox(OTHER_ID);
    assert.ok(other);
    assert.equal(other.min.x, 100, 'other entity starts at its own vertices');
    assert.equal(other.max.x, 101);

    scene.releaseGeometryData();
    assert.equal(scene.removeInstancedTemplatesForModel(0), 1);
    const plainOnly = scene.getEntityBoundingBox(ENTITY_ID);
    assert.ok(plainOnly);
    assert.equal(plainOnly.min.x, 20, 'released plain bounds stay scoped to ENTITY_ID');
    assert.equal(plainOnly.max.x, 21, 'released plain bounds exclude OTHER_ID');
  });

  it('scopes color-merged entityIds vertices in filterVisibleSelectionBoxes when an instanced model is hidden', () => {
    const OTHER_ID = 99;
    const { device } = fakeGpu();
    const scene = new Scene(undefined, () => true);
    scene.addInstancedShard(device, repeatedShard(ENTITY_ID, -0.5), 1);
    const aPos = boxPositions(20);
    const bPos = boxPositions(100);
    const positions = new Float32Array(aPos.length + bPos.length);
    positions.set(aPos, 0);
    positions.set(bPos, aPos.length);
    const normals = new Float32Array(positions.length).fill(Math.SQRT1_2);
    const indices = new Uint32Array(BOX_INDICES.length * 2);
    indices.set(BOX_INDICES, 0);
    for (let i = 0; i < BOX_INDICES.length; i++) indices[BOX_INDICES.length + i] = BOX_INDICES[i] + 8;
    const entityIds = new Uint32Array(16);
    entityIds.fill(ENTITY_ID, 0, 8);
    entityIds.fill(OTHER_ID, 8, 16);
    const shared: MeshData = {
      expressId: ENTITY_ID,
      ifcType: 'IfcWall',
      modelIndex: 0,
      color: [1, 0, 0, 1],
      positions,
      normals,
      indices,
      entityIds,
    };
    const boxes = new Map([[ENTITY_ID, { min: { x: -0.5, y: 0, z: -1 }, max: { x: 21, y: 1, z: 1 } }]]);
    const meshDataMap = new Map([[ENTITY_ID, [shared]], [OTHER_ID, [shared]]]);
    const instancedEntityMap = new Map<number, InstancedOccurrence[]>([
      [ENTITY_ID, [{ templateIndex: 0, byteOffset: 0, originalColor: [0, 1, 0, 1] }]],
    ]);
    const filtered = filterVisibleSelectionBoxes(boxes, new Set([1]), meshDataMap, instancedEntityMap, scene.getInstancedTemplates(), [undefined]);
    const box = filtered.get(ENTITY_ID);
    assert.ok(box, 'visible plain part remains in selection boxes');
    assert.equal(box.min.x, 20, 'hidden instanced model excluded');
    assert.equal(box.max.x, 21, 'other entity vertices at x=[100..101] excluded');
  });
});

function rotatedTriangleShard(expressId: number): DecodedInstancedShard {
  const c = Math.SQRT1_2;
  return {
    templates: [{
      positions: Float32Array.of(0, 0, 0, 2, 0, 0, 0, 1, 0),
      normals: new Float32Array(9),
      indices: Uint32Array.of(0, 1, 2),
      origin: [0, 0, 0],
    }],
    instances: [{
      entityId: expressId,
      templateIndex: 0,
      color: [1, 1, 1, 1],
      transform: Float32Array.of(c, -c, 0, 0, c, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1),
    }],
    carriesItemIds: false,
  };
}

it('keeps tight repeated faces beside released plain geometry after ephemeral completion (#16115)', () => {
  const { device, pipeline } = fakeGpu();
  const scene = new Scene(undefined, () => true);
  scene.setEphemeralStreamingMode(true);
  scene.queueMeshes([plainMesh(ENTITY_ID, 20)]);
  scene.flushPending(device, pipeline, 1000);
  scene.addInstancedShard(device, rotatedTriangleShard(ENTITY_ID));
  scene.finishEphemeralStreaming();
  assert.ok(scene.isGeometryDataReleased());
  const box = scene.getEntityBoundingBox(ENTITY_ID)!;
  assert.equal(box.max.x, 21);
  assert.ok(Math.abs(box.min.z + Math.SQRT2) < .001);
});

it('preserves another model\'s rotated instances when moving a flat-only owner (resident and released, #16115)', () => {
  for (const released of [false, true]) {
    const { device } = fakeGpu();
    const scene = new Scene(undefined, () => true);
    scene.addMeshData({ ...plainMesh(ENTITY_ID, 20), modelIndex: 1 });
    scene.addInstancedShard(device, rotatedTriangleShard(ENTITY_ID), 2);
    if (released) scene.releaseGeometryData();

    assert.equal(scene.setModelTranslation(1, [10, 0, 0]), true);
    const moved = scene.getEntityBoundingBox(ENTITY_ID)!;
    assert.ok(moved, `released=${released}: bounds present after moving flat owner`);
    assert.ok(Math.abs(moved.min.x + Math.SQRT1_2) < 0.001, `released=${released}: min.x preserves model 2 rotated instance`);
    assert.equal(moved.max.x, 31, `released=${released}: max.x reflects model 1 translation`);
    assert.ok(Math.abs(moved.min.z + Math.SQRT2) < 0.001, `released=${released}: min.z stays tight to model 2 rotated instance`);

    assert.equal(scene.setModelTranslation(1, [50, 0, 0]), true);
    const movedAgain = scene.getEntityBoundingBox(ENTITY_ID)!;
    assert.ok(movedAgain);
    assert.ok(Math.abs(movedAgain.min.x + Math.SQRT1_2) < 0.001);
    assert.equal(movedAgain.max.x, 71);
    assert.ok(Math.abs(movedAgain.min.z + Math.SQRT2) < 0.001);
  }
});

it('does not reintroduce a suppressed instance when moving a flat-only or instanced owner (#16115)', () => {
  const { device } = fakeGpu();
  const scene = new Scene(undefined, () => true);
  scene.addMeshData({ ...plainMesh(ENTITY_ID, 20), modelIndex: 1 });
  scene.addInstancedShard(device, rotatedTriangleShard(ENTITY_ID), 2);

  const lease = scene.retainInstancedOccurrence(ENTITY_ID, 2);
  lease.setSuppressed(true);
  const before = scene.getEntityBoundingBox(ENTITY_ID);
  assert.ok(before);
  assert.equal(before.min.x, 20);
  assert.equal(before.max.x, 21);

  assert.equal(scene.setModelTranslation(1, [10, 0, 0]), true);
  const afterFlatMove = scene.getEntityBoundingBox(ENTITY_ID);
  assert.ok(afterFlatMove);
  assert.equal(afterFlatMove.min.x, 30, 'suppressed model-2 occurrence must not extend min.x to ~-0.707');
  assert.equal(afterFlatMove.max.x, 31);

  // Moving the suppressed instance's own model still updates template culling bounds without polluting entity bounds.
  assert.equal(scene.setModelTranslation(2, [100, 0, 0]), true);
  const afterInstMove = scene.getEntityBoundingBox(ENTITY_ID);
  assert.ok(afterInstMove);
  assert.equal(afterInstMove.min.x, 30);
  assert.equal(afterInstMove.max.x, 31);
  const template = scene.getInstancedTemplates()[0];
  assert.ok(template?.bounds, 'template culling bounds remain updated while suppressed');
  assert.ok(template.bounds.min[0] > 98 && template.bounds.max[0] > 101);

  lease.release();
  const restored = scene.getEntityBoundingBox(ENTITY_ID);
  assert.ok(restored);
  assert.equal(restored.min.x, 30);
  assert.ok(Math.abs(restored.max.x - (100 + Math.SQRT2)) < 0.001);
  assert.ok(Math.abs(restored.min.z + Math.SQRT2) < 0.001);
});

it('preserves retained flat bounds when translating an instance after release (#16115)', () => {
  const { device } = fakeGpu();
  const scene = new Scene(undefined, () => true);
  scene.addMeshData(plainMesh(ENTITY_ID, 20));
  scene.addInstancedShard(device, rotatedTriangleShard(ENTITY_ID), 0);
  scene.releaseGeometryData();
  assert.ok(scene.isGeometryDataReleased());

  assert.equal(scene.translateInstancedEntity(ENTITY_ID, [0, 5, 0]), true);
  const moved = scene.getEntityBoundingBox(ENTITY_ID)!;
  assert.ok(moved, 'bounds present after post-release instance translate');
  assert.ok(Math.abs(moved.min.x + Math.SQRT1_2) < 0.001, 'min.x includes rotated instance');
  assert.equal(moved.max.x, 21, 'max.x preserves retained flat bounds');
  assert.equal(moved.min.y, 0, 'min.y preserves retained flat bounds');
  assert.equal(moved.max.y, 5, 'max.y reflects translated instance');
  assert.ok(Math.abs(moved.min.z + Math.SQRT2) < 0.001, 'min.z stays tight to rotated instance');

  assert.equal(scene.translateInstancedEntity(ENTITY_ID, [0, 5, 0]), true);
  const movedAgain = scene.getEntityBoundingBox(ENTITY_ID)!;
  assert.ok(movedAgain);
  assert.equal(movedAgain.max.x, 21);
  assert.equal(movedAgain.min.y, 0);
  assert.equal(movedAgain.max.y, 10);
  assert.ok(Math.abs(movedAgain.min.z + Math.SQRT2) < 0.001);
});

function colorMergedMesh(
  primaryId: number,
  primaryX: number,
  secondaryId: number,
  secondaryX: number,
  modelIndex = 0,
): MeshData {
  const aPos = boxPositions(primaryX);
  const bPos = boxPositions(secondaryX);
  const positions = new Float32Array(aPos.length + bPos.length);
  positions.set(aPos, 0);
  positions.set(bPos, aPos.length);
  const normals = new Float32Array(positions.length).fill(Math.SQRT1_2);
  const indices = new Uint32Array(BOX_INDICES.length * 2);
  indices.set(BOX_INDICES, 0);
  for (let i = 0; i < BOX_INDICES.length; i++) indices[BOX_INDICES.length + i] = BOX_INDICES[i] + 8;
  const entityIds = new Uint32Array(16);
  entityIds.fill(primaryId, 0, 8);
  entityIds.fill(secondaryId, 8, 16);
  return {
    expressId: primaryId,
    ifcType: 'IfcWall',
    modelIndex,
    color: [1, 0, 0, 1],
    positions,
    normals,
    indices,
    entityIds,
  };
}

it('scopes color-merged ephemeral meshes by per-vertex entityIds across completion, translation, unsuppression, and removal (#16115)', () => {
  const PRIMARY_ID = 99;
  const SECONDARY_ID = 42;
  const { device, pipeline } = fakeGpu();
  const scene = new Scene(undefined, () => true);

  // Resident [20, 21] + suppressed rotated instance for 42, kept unwarmed before ephemeral streaming.
  scene.addMeshData({ ...plainMesh(SECONDARY_ID, 20), modelIndex: 0 });
  scene.addInstancedShard(device, rotatedTriangleShard(SECONDARY_ID), 0);
  const lease = scene.retainInstancedOccurrence(SECONDARY_ID, 0);
  lease.setSuppressed(true);

  // Stream a color-merged ephemeral mesh: primary 99 at [0, 1], secondary 42 at [100, 101].
  scene.setEphemeralStreamingMode(true);
  scene.queueMeshes([colorMergedMesh(PRIMARY_ID, 0, SECONDARY_ID, 100, 0)]);
  scene.flushPending(device, pipeline, 1000);
  scene.finishEphemeralStreaming();
  assert.equal(scene.isGeometryDataReleased(), true);

  const after42 = scene.getEntityBoundingBox(SECONDARY_ID);
  assert.ok(after42, 'secondary owner retains union of resident and color-merged ephemeral vertices');
  assert.equal(after42.min.x, 20, 'suppressed instance stays excluded after ephemeral completion');
  assert.equal(after42.max.x, 101, 'secondary owner includes color-merged ephemeral vertices at [100, 101]');
  const cached42 = scene.boundingBoxes.get(SECONDARY_ID);
  assert.ok(cached42);
  assert.equal(cached42.min.x, 20);
  assert.equal(cached42.max.x, 101);

  const after99 = scene.getEntityBoundingBox(PRIMARY_ID);
  assert.ok(after99, 'primary owner retains its own color-merged vertices');
  assert.equal(after99.min.x, 0);
  assert.equal(after99.max.x, 1, 'primary owner excludes secondary vertices at [100, 101]');

  // Translating model 0 moves both 42 and 99 independently without leaking between owners or waking the suppressed instance.
  assert.equal(scene.setModelTranslation(0, [10, 0, 0]), true);
  const moved42 = scene.getEntityBoundingBox(SECONDARY_ID);
  assert.ok(moved42);
  assert.equal(moved42.min.x, 30);
  assert.equal(moved42.max.x, 111);
  const moved99 = scene.getEntityBoundingBox(PRIMARY_ID);
  assert.ok(moved99);
  assert.equal(moved99.min.x, 10);
  assert.equal(moved99.max.x, 11);

  // Unsuppressing restores the translated rotated instance alongside [30, 111] while keeping 99 at [10, 11].
  lease.release();
  const unsuppressed42 = scene.getEntityBoundingBox(SECONDARY_ID);
  assert.ok(unsuppressed42);
  assert.ok(Math.abs(unsuppressed42.min.x - (10 - Math.SQRT1_2)) < 0.001, 'unsuppressed instance min.x restored');
  assert.equal(unsuppressed42.max.x, 111, 'color-merged ephemeral max.x survives unsuppression');
  assert.ok(Math.abs(unsuppressed42.min.z + Math.SQRT2) < 0.001, 'unsuppressed rotated min.z stays tight');
  const afterUnsuppress99 = scene.getEntityBoundingBox(PRIMARY_ID);
  assert.ok(afterUnsuppress99);
  assert.equal(afterUnsuppress99.min.x, 10);
  assert.equal(afterUnsuppress99.max.x, 11);

  // Removing primary owner 99 drops only 99; 42 stays intact across further translation.
  scene.removeMeshesForEntity(PRIMARY_ID);
  assert.equal(scene.getEntityBoundingBox(PRIMARY_ID), null);
  assert.equal(scene.setModelTranslation(0, [25, 0, 0]), true);
  assert.equal(scene.getEntityBoundingBox(PRIMARY_ID), null, 'removed primary owner is not resurrected by translation');
  const final42 = scene.getEntityBoundingBox(SECONDARY_ID);
  assert.ok(final42);
  assert.ok(Math.abs(final42.min.x - (25 - Math.SQRT1_2)) < 0.001);
  assert.equal(final42.max.x, 126);
});

it('tracks cross-model color-merged ephemeral bounds per model and keeps primary owner across secondary removal (#16115)', () => {
  const PRIMARY_ID = 99;
  const SECONDARY_ID = 42;
  const { device, pipeline } = fakeGpu();
  const scene = new Scene(undefined, () => true);

  scene.addMeshData({ ...plainMesh(SECONDARY_ID, 20), modelIndex: 1 });
  scene.addInstancedShard(device, rotatedTriangleShard(SECONDARY_ID), 2);
  const lease = scene.retainInstancedOccurrence(SECONDARY_ID, 2);
  lease.setSuppressed(true);

  scene.setEphemeralStreamingMode(true);
  scene.queueMeshes([colorMergedMesh(PRIMARY_ID, 0, SECONDARY_ID, 100, 3)]);
  scene.flushPending(device, pipeline, 1000);
  scene.finishEphemeralStreaming();

  const after42 = scene.getEntityBoundingBox(SECONDARY_ID);
  assert.ok(after42);
  assert.equal(after42.min.x, 20);
  assert.equal(after42.max.x, 101);
  const after99 = scene.getEntityBoundingBox(PRIMARY_ID);
  assert.ok(after99);
  assert.equal(after99.min.x, 0);
  assert.equal(after99.max.x, 1);

  // Moving only the color-merged ephemeral model shifts 99 and 42's [100, 101] piece while keeping model 1's [20, 21] fixed.
  assert.equal(scene.setModelTranslation(3, [50, 0, 0]), true);
  const moved42 = scene.getEntityBoundingBox(SECONDARY_ID);
  assert.ok(moved42);
  assert.equal(moved42.min.x, 20);
  assert.equal(moved42.max.x, 151);
  const moved99 = scene.getEntityBoundingBox(PRIMARY_ID);
  assert.ok(moved99);
  assert.equal(moved99.min.x, 50);
  assert.equal(moved99.max.x, 51);

  // Moving model 2 and unsuppressing restores the moved rotated instance alongside [20, 151].
  assert.equal(scene.setModelTranslation(2, [-5, 0, 0]), true);
  lease.release();
  const unsuppressed42 = scene.getEntityBoundingBox(SECONDARY_ID);
  assert.ok(unsuppressed42);
  assert.ok(Math.abs(unsuppressed42.min.x - (-5 - Math.SQRT1_2)) < 0.001);
  assert.equal(unsuppressed42.max.x, 151);
  assert.ok(Math.abs(unsuppressed42.min.z + Math.SQRT2) < 0.001);

  // Removing secondary owner 42 leaves primary owner 99 intact across subsequent model translation.
  scene.removeMeshesForEntity(SECONDARY_ID);
  assert.equal(scene.getEntityBoundingBox(SECONDARY_ID), null);
  assert.equal(scene.setModelTranslation(3, [70, 0, 0]), true);
  assert.equal(scene.getEntityBoundingBox(SECONDARY_ID), null);
  const final99 = scene.getEntityBoundingBox(PRIMARY_ID);
  assert.ok(final99);
  assert.equal(final99.min.x, 70);
  assert.equal(final99.max.x, 71);
});
