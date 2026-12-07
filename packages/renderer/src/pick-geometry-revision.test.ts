/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `Renderer.getPickGeometryRevision()` (#8998): the viewer's Measure Point
 * "Live" reading compares it to tell whether a pick at a resting cursor could
 * now hit something else. It must change on every change to what a CPU pick
 * walks (an edit or its undo, a moved element, geometry streaming in, a
 * model placed or unloaded), and must not change on work that leaves the
 * pickable geometry alone: a selection's highlight meshes, an idle frame's
 * batch check.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { Renderer } from './index.js';
import { capturePointRteSnapshot, isPointRteSnapshotCurrent } from './pick-rte-snapshot.js';
import type { Scene } from './scene.js';
import type { RenderPipeline } from './pipeline.js';

(globalThis as Record<string, unknown>).GPUBufferUsage ??= {
  COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128,
};

function triangle(expressId: number, x = 0): MeshData {
  return { expressId, modelIndex: 0, origin: [x, 0, 0], color: [1, 1, 1, 1],
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]) };
}

/** A renderer over a GPU stand-in that accepts every upload. */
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
  scene.appendToBatches([triangle(7), triangle(8, 5)], device, pipeline);
  /** Run `change`, and say whether the revision moved. */
  const bumps = (change: () => unknown): boolean => {
    const before = renderer.getPickGeometryRevision();
    change();
    return renderer.getPickGeometryRevision() !== before;
  };
  return { renderer, scene, device, pipeline, bumps };
}

describe('Renderer.getPickGeometryRevision (#8998)', () => {
  it('changes on every change to what a pick can hit', () => {
    const changes: Array<[string, (s: ReturnType<typeof setup>) => unknown]> = [
      ['an edit or its undo re-meshes an element', ({ scene, device, pipeline }) => {
        scene.removeMeshesForEntities([7]);
        scene.appendToBatches([triangle(7, 2)], device, pipeline, false);
      }],
      ['an edit removes an element', ({ scene }) => scene.removeMeshesForEntities([7])],
      ['a command moves an element', ({ scene }) => scene.translateMeshesForEntities(new Map([[7, [1, 0, 0]]]))],
      ['a command rotates an element', ({ scene }) => scene.rotateMeshesForEntities(new Map([[7, { angle: 0.5, pivot: [0, 0, 0] }]]))],
      ['geometry streams in', ({ scene, device, pipeline }) => scene.appendToBatches([triangle(9, 9)], device, pipeline, true)],
      ['a model is placed', ({ renderer }) => renderer.setModelTranslation(0, [3, 0, 0])],
      ['the scene is cleared', ({ scene }) => scene.clear()],
      ['the device is lost', ({ scene }) => (scene as unknown as Scene).discardGpuResourcesForRecovery()],
      ['the device comes back', ({ scene, device, pipeline }) => (scene as unknown as Scene).restoreGpuResourcesAfterRecovery(device, pipeline)],
    ];
    for (const [name, change] of changes) {
      const s = setup();
      assert.equal(s.bumps(() => change(s)), true, `the revision missed: ${name}`);
    }
  });

  it('a streamed batch counts once the flush uploads it, not while it waits in the queue', () => {
    const { scene, device, pipeline, bumps } = setup();
    assert.equal(bumps(() => scene.queueMeshes([triangle(9, 9)])), false, 'a queued mesh is not pickable yet');
    assert.equal(bumps(() => scene.flushPending(device, pipeline)), true, 'the flush that makes it pickable missed');
  });

  it('meshes past the streaming fragment budget count when finalize first batches them', () => {
    const { scene, device, pipeline, bumps } = setup();
    scene.limitStreamingFragments(0); // a cache hit: the rest join their buckets and wait for finalize
    scene.appendToBatches([triangle(9, 9)], device, pipeline, true);
    assert.equal(bumps(() => scene.finalizeStreaming(device, pipeline)), true, 'finalize made them pickable without a bump');
  });

  it('keeps still for work that leaves the pickable geometry alone', () => {
    const { renderer, scene, device, pipeline, bumps } = setup();
    const still: Array<[string, () => unknown]> = [
      ['a selection hydrates its highlight mesh', () => renderer.createMeshFromData(scene.getMeshDataPieces(7)![0])],
      ['an idle frame finds no batch to rebuild', () => scene.rebuildPendingBatches(device, pipeline)],
      ['an idle frame finds nothing queued', () => scene.flushPending(device, pipeline)],
      ['a zero move', () => scene.translateMeshesForEntities(new Map([[7, [0, 0, 0]]]))],
      ['a move of an id the scene does not hold', () => scene.translateMeshesForEntities(new Map([[99, [1, 0, 0]]]))],
      ['the placement it already has', () => renderer.setModelTranslation(0, [0, 0, 0])],
      ['a pick', () => renderer.raycastScene(128, 128)],
      ['a recolour', () => { scene.updateMeshColors(new Map([[7, [1, 0, 0, 1]]]), device, pipeline); scene.rebuildPendingBatches(device, pipeline); }],
    ];
    for (const [name, change] of still) assert.equal(bumps(change), false, `the revision churned on: ${name}`);
  });

  it('unchanged setModelTranslation does not invalidate an in-flight RTE pick snapshot (#12878)', () => {
    const { renderer } = setup();
    const camera = renderer.getCamera();
    camera.setAspect(4 / 3);
    camera.setPosition(10, 12, 15);
    camera.setTarget(0, 0, 0);
    const snapshot = capturePointRteSnapshot(camera);
    assert.ok(snapshot);

    renderer.setModelTranslation(0, [0, 0, 0]);
    assert.equal(isPointRteSnapshotCurrent(camera, snapshot), true,
      're-sending an unchanged placement must not invalidate an in-flight pick snapshot');

    renderer.setModelTranslation(0, [5, 0, 0]);
    assert.equal(isPointRteSnapshotCurrent(camera, snapshot), false,
      'a real model translation still refreshes bounds and invalidates the pick snapshot');
  });

  it('overlay bounds sync preserves enclosed camera bounds and RTE snapshot, unions snapshot growth, tracks aliased growth, and replaces the placeholder cube (#12878)', () => {
    const attachOverlayStub = (renderer: Renderer) => {
      const internals = renderer as unknown as { overlays: { section2DOverlayRenderer: { setLineOverlay(): void } } };
      internals.overlays.section2DOverlayRenderer = { setLineOverlay() {} };
    };
    const initCamera = (renderer: Renderer) => {
      const camera = renderer.getCamera();
      camera.setAspect(4 / 3);
      camera.setPosition(10, 12, 15);
      camera.setTarget(0, 0, 0);
      return camera;
    };

    // 1) Snapshot-seeded camera bounds:
    //    - In perspective mode (where sceneBounds never enters the projection matrix), both enclosed
    //      and extending overlays keep the in-flight RTE pick snapshot valid while unioning bounds.
    //    - In orthographic mode, enclosed overlays keep the RTE pick snapshot valid, while an
    //      extending overlay refreshes ortho near/far and invalidates the snapshot.
    for (const mode of ['perspective', 'orthographic'] as const) {
      const { renderer } = setup();
      const camera = initCamera(renderer);
      camera.setProjectionMode(mode);
      attachOverlayStub(renderer);
      const modelBox = { min: { x: -10, y: -10, z: -10 }, max: { x: 10, y: 10, z: 10 } };
      camera.setSceneBounds(modelBox);
      const snapshot = capturePointRteSnapshot(camera)!;

      renderer.setLineOverlay('annotation', new Float32Array([0, 0, 0, 1, 1, 1]));
      assert.equal(isPointRteSnapshotCurrent(camera, snapshot), true,
        `an annotation overlay inside snapshot-seeded bounds (${mode}) must not invalidate an in-flight pick snapshot`);
      assert.deepEqual(camera.getSceneBounds(), { min: { x: -10, y: -10, z: -10 }, max: { x: 10, y: 10, z: 10 } },
        `overlay upload (${mode}) must not shrink snapshot-seeded camera sceneBounds`);

      renderer.setLineOverlay('annotation', new Float32Array([0, 0, 0, 25, 5, 5]));
      assert.equal(isPointRteSnapshotCurrent(camera, snapshot), mode === 'perspective',
        mode === 'perspective'
          ? 'extending annotation overlay in perspective leaves the frustum unchanged and preserves an in-flight pick snapshot'
          : 'extending annotation overlay in orthographic refreshes ortho near/far and invalidates the pick snapshot');
      assert.deepEqual(camera.getSceneBounds(), {
        min: { x: -10, y: -10, z: -10 },
        max: { x: 25, y: 10, z: 10 },
      }, `expanding overlay (${mode}) must union with snapshot-seeded camera bounds rather than shrinking them`);
    }

    // 2) Live aliased box (`camera.getSceneBounds() === renderer.getModelBounds()`): enclosed overlay stays quiet,
    //    while an overlay that expands the shared box in-place still refreshes orthographic camera matrices.
    {
      const { renderer } = setup();
      const camera = initCamera(renderer);
      camera.setProjectionMode('orthographic');
      attachOverlayStub(renderer);
      const liveBox = { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } };
      renderer.setModelBounds(liveBox);
      camera.setSceneBounds(liveBox);
      const snapshot = capturePointRteSnapshot(camera)!;

      renderer.setLineOverlay('annotation', new Float32Array([1, 1, 1, 2, 2, 2]));
      assert.equal(isPointRteSnapshotCurrent(camera, snapshot), true,
        'enclosed overlay over an aliased live modelBounds box must not invalidate an in-flight pick snapshot');

      renderer.setLineOverlay('annotation', new Float32Array([0, 0, 0, 50, 2, 2]));
      assert.equal(isPointRteSnapshotCurrent(camera, snapshot), false,
        'in-place expansion of an aliased live modelBounds box in ortho must still refresh camera bounds');
      assert.equal(camera.getSceneBounds()?.max.x, 50);
    }

    // 3) Annotation-only model with placeholder [-100, 100] cube: overlay replaces the placeholder on the camera too.
    {
      const { renderer } = setup();
      const camera = initCamera(renderer);
      attachOverlayStub(renderer);
      const placeholder = { min: { x: -100, y: -100, z: -100 }, max: { x: 100, y: 100, z: 100 } };
      renderer.setModelBounds(placeholder);
      camera.setSceneBounds(placeholder);

      renderer.setLineOverlay('annotation', new Float32Array([0, 0, 0, 2, 2, 2]));
      assert.deepEqual(camera.getSceneBounds(), {
        min: { x: 0, y: 0, z: 0 },
        max: { x: 2, y: 2, z: 2 },
      }, 'annotation-only upload must still replace the [-100, 100] placeholder cube on the camera');
    }
  });

  it('unchanged setModelRotation and instanced setModelTranslation preserve an in-flight RTE pick snapshot (#12878)', () => {
    const { renderer, scene, device } = setup();
    scene.addInstancedShard(device, {
      carriesItemIds: false,
      templates: [{
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
        origin: [0, 0, 0],
      }],
      instances: [{
        templateIndex: 0,
        entityId: 42,
        transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
        color: [1, 1, 1, 1],
      }],
    }, 0);
    const camera = renderer.getCamera();
    camera.setAspect(4 / 3);
    camera.setPosition(10, 12, 15);
    camera.setTarget(0, 0, 0);
    const snapshot = capturePointRteSnapshot(camera)!;

    renderer.setModelTranslation(0, [0, 0, 0]);
    assert.equal(isPointRteSnapshotCurrent(camera, snapshot), true,
      'unchanged translation on a GPU-instanced model must not invalidate an in-flight pick snapshot');
    assert.equal(renderer.setModelRotation(0, 0, [0, 0, 0]), false);
    assert.equal(isPointRteSnapshotCurrent(camera, snapshot), true,
      'unchanged GPU-instanced rotation must not invalidate an in-flight pick snapshot');

    assert.equal(renderer.setModelRotation(0, Math.PI / 4, [0, 0, 0]), true);
    assert.equal(isPointRteSnapshotCurrent(camera, snapshot), false,
      'a real GPU-instanced rotation still refreshes bounds and invalidates the pick snapshot');
  });

  it('Camera.setSceneBounds rejects non-finite/inverted bounds and overlay sync heals a poisoned NaN box (#12878)', () => {
    const { renderer } = setup();
    const camera = renderer.getCamera();
    camera.setAspect(4 / 3);
    camera.setPosition(10, 12, 15);
    camera.setTarget(0, 0, 0);
    const internals = renderer as unknown as { overlays: { section2DOverlayRenderer: { setLineOverlay(): void } } };
    internals.overlays.section2DOverlayRenderer = { setLineOverlay() {} };

    const valid = { min: { x: -10, y: -10, z: -10 }, max: { x: 10, y: 10, z: 10 } };
    camera.setSceneBounds(valid);
    const snapshot = capturePointRteSnapshot(camera)!;

    for (const bad of [
      { min: { x: Number.NaN, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
      { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: Number.POSITIVE_INFINITY, z: 1 } },
      { min: { x: Number.NEGATIVE_INFINITY, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
      { min: { x: 5, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
    ]) {
      camera.setSceneBounds(bad);
      assert.deepEqual(camera.getSceneBounds(), { min: { x: -10, y: -10, z: -10 }, max: { x: 10, y: 10, z: 10 } },
        'non-finite or inverted bounds must not poison camera.sceneBounds');
      assert.equal(isPointRteSnapshotCurrent(camera, snapshot), true,
        'rejected malformed sceneBounds must not invalidate an in-flight pick snapshot');
    }

    // Even if an existing sceneBounds box was mutated to NaN in place, a finite overlay upload replaces it instead of perpetuating NaN.
    const poisoned = { min: { x: -10, y: -10, z: -10 }, max: { x: 10, y: 10, z: 10 } };
    camera.setSceneBounds(poisoned);
    poisoned.min.x = Number.NaN;
    renderer.setLineOverlay('annotation', new Float32Array([0, 0, 0, 2, 2, 2]));
    assert.deepEqual(camera.getSceneBounds(), {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 2, y: 2, z: 2 },
    }, 'finite overlay upload must self-heal a poisoned NaN camera sceneBounds instead of unioning NaN');

    // Incoming non-finite modelBounds must never poison a valid finite camera sceneBounds.
    const good = { min: { x: -5, y: -5, z: -5 }, max: { x: 5, y: 5, z: 5 } };
    camera.setSceneBounds(good);
    renderer.setModelBounds({ min: { x: Number.NaN, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } });
    renderer.setLineOverlay('annotation', new Float32Array([Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN]));
    assert.deepEqual(camera.getSceneBounds(), { min: { x: -5, y: -5, z: -5 }, max: { x: 5, y: 5, z: 5 } },
      'non-finite overlay/model bounds must not overwrite valid camera sceneBounds');

    // Passing null still clears sceneBounds.
    camera.setSceneBounds(null);
    assert.equal(camera.getSceneBounds(), null);
  });
});
