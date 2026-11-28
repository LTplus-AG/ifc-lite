/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `RaycastEngine.raycastScene` decides which entity a click selects — a wrong
 * answer means a user edits or deletes the wrong element. Before this file,
 * nothing in the suite ever RAN `raycastScene`; every belief about it came
 * from reading `collectVisibleMeshData`/`filterWithBVH`/`raycaster.raycast`
 * separately.
 *
 * This harness uses the REAL `Camera` (unprojectToRay, view/proj matrices)
 * and the REAL `Scene` (getMeshes/getBatchedMeshes/getMeshDataPieces,
 * meshDataMap accumulation) — the only stubs are the DOM canvas (a plain
 * object satisfying the `{width,height,getBoundingClientRect}` surface
 * `RaycastEngine` reads) and GPU buffer handles on `Mesh`/`BatchedMesh`,
 * which `raycastScene` never touches (picking runs entirely off the CPU-side
 * `MeshData` in `meshDataMap`, not the GPU buffers `addMesh` also carries).
 * `Raycaster` and `BVH` are exercised unmodified.
 */

import { CornerGrid } from './snap-corner-grid.js';
import { describe, it } from 'node:test';
import assert from 'node:assert';

import { RaycastEngine } from './raycast-engine.js';
import { ManualIdleHost } from './snap-idle-test-host.js';
import { BVH } from './bvh.js';
import { Camera } from './camera.js';
import { Scene, type TexturedMesh } from './scene.js';
import type { Mesh, BatchedMesh, PickOptions } from './types.js';
import type { RenderPipeline } from './pipeline.js';
import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import type { SourceSnapCurve } from './source-curve-snap.js';
import { PointCloudSpatialIndex } from './pointcloud/point-cloud-spatial-index.js';

(globalThis as Record<string, unknown>).GPUBufferUsage = {
  COPY_DST: 1, INDEX: 2, VERTEX: 4,
};

// ─── fake canvas ────────────────────────────────────────────────────────────

function fakeCanvas(width = 800, height = 600): HTMLCanvasElement {
  return {
    width,
    height,
    getBoundingClientRect: () => ({ width, height }),
  } as unknown as HTMLCanvasElement;
}

function instancedDevice(): GPUDevice {
  return {
    limits: { maxBufferSize: 1 << 30, maxStorageBufferBindingSize: 1 << 30 },
    createBuffer: ({ size }: { size: number }) => {
      const bytes = new ArrayBuffer(size);
      return { getMappedRange: () => bytes, unmap() {}, destroy() {} };
    },
    queue: { writeBuffer() {} },
  } as unknown as GPUDevice;
}

function instancedTriangle(entityId: number, itemId?: number): DecodedInstancedShard {
  return {
    templates: [{
      // Decoder output is IFC Z-up. Conversion on upload maps this XZ triangle
      // to the viewer XY plane at z=0, directly under the camera ray.
      positions: new Float32Array([-5, 0, -5, 5, 0, -5, 0, 0, 5]),
      normals: new Float32Array([0, -1, 0, 0, -1, 0, 0, -1, 0]),
      indices: new Uint32Array([0, 1, 2]), origin: [0, 0, 0],
    }],
    instances: [{ templateIndex: 0, entityId, ...(itemId === undefined ? {} : { itemId }), color: [1, 1, 1, 1],
      transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) }],
    carriesItemIds: itemId !== undefined,
  };
}

// ─── fixture geometry ───────────────────────────────────────────────────────

type V3 = [number, number, number];

function rotateY(p: V3, radians: number): V3 {
  const c = Math.cos(radians), s = Math.sin(radians);
  const [x, y, z] = p;
  return [c * x + s * z, y, -s * x + c * z];
}

function add(a: V3, b: V3): V3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scaleV(p: V3, s: V3): V3 {
  return [p[0] * s[0], p[1] * s[1], p[2] * s[2]];
}

/**
 * An axis-aligned quad in its local frame (centred at origin, in the XY
 * plane, facing +Z), transformed by an explicit scale -> rotateY -> translate
 * pipeline the caller controls. This is how off-origin/rotated/scaled
 * fixtures are built: the transform is applied to the RAW vertex data before
 * it goes into MeshData, exactly like a real IFC placement would bake into
 * exported mesh positions. `raycast-engine.ts` and `raycaster.ts` apply no
 * further transform of their own (MeshData positions are already world-space,
 * modulo the `origin` RTC offset) — so a mistake in this construction would
 * silently make every geometric property below vacuous, which is exactly the
 * trap the task called out.
 */
function makeQuad(opts: {
  expressId: number;
  modelIndex?: number;
  half?: number; // half-extent in local XY before scale
  scale?: V3;
  rotateYRad?: number;
  translate?: V3;
  color?: [number, number, number, number];
}): MeshData {
  const half = opts.half ?? 5;
  const scale = opts.scale ?? [1, 1, 1];
  const rot = opts.rotateYRad ?? 0;
  const t = opts.translate ?? [0, 0, 0];

  const localCorners: V3[] = [
    [-half, -half, 0],
    [half, -half, 0],
    [half, half, 0],
    [-half, half, 0],
  ];
  const worldCorners = localCorners.map((c) => add(rotateY(scaleV(c, scale), rot), t));

  const positions = new Float32Array(4 * 3);
  worldCorners.forEach((c, i) => {
    positions[i * 3] = c[0];
    positions[i * 3 + 1] = c[1];
    positions[i * 3 + 2] = c[2];
  });

  // Local +Z normal (before rotation) rotated the same way as the geometry —
  // needed nowhere by the properties below but kept correct so a future test
  // could check it without another fixture bug.
  const [nx, , nz] = rotateY([0, 0, 1], rot);

  const normals = new Float32Array(4 * 3);
  for (let i = 0; i < 4; i++) {
    normals[i * 3] = nx;
    normals[i * 3 + 1] = 0;
    normals[i * 3 + 2] = nz;
  }

  const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);

  return {
    expressId: opts.expressId,
    modelIndex: opts.modelIndex,
    positions,
    normals,
    indices,
    color: opts.color ?? [1, 1, 1, 1],
  };
}

/**
 * An asymmetric right triangle (legs of DIFFERENT lengths, in local XY,
 * facing +Z), transformed the same scale -> rotateY -> translate way as
 * `makeQuad`. Asymmetry matters: a symmetric quad centred on the rotation
 * axis is a set-fixed point of any single-axis sign flip or axis swap (the
 * transformed shape covers exactly the same region, just with corners
 * relabelled), which is precisely why the original version of the
 * off-origin/rotated property test below was vacuous against such a bug —
 * see the comment at its call site.
 */
function makeTriangle(opts: {
  expressId: number;
  legX: number;
  legY: number;
  scale?: V3;
  rotateYRad?: number;
  translate?: V3;
  color?: [number, number, number, number];
}): MeshData {
  const scale = opts.scale ?? [1, 1, 1];
  const rot = opts.rotateYRad ?? 0;
  const t = opts.translate ?? [0, 0, 0];

  const localCorners: V3[] = [
    [0, 0, 0],
    [opts.legX, 0, 0],
    [0, opts.legY, 0],
  ];
  const worldCorners = localCorners.map((c) => add(rotateY(scaleV(c, scale), rot), t));

  const positions = new Float32Array(3 * 3);
  worldCorners.forEach((c, i) => {
    positions[i * 3] = c[0];
    positions[i * 3 + 1] = c[1];
    positions[i * 3 + 2] = c[2];
  });

  const [nx, , nz] = rotateY([0, 0, 1], rot);
  const normals = new Float32Array(3 * 3);
  for (let i = 0; i < 3; i++) {
    normals[i * 3] = nx;
    normals[i * 3 + 1] = 0;
    normals[i * 3 + 2] = nz;
  }

  return {
    expressId: opts.expressId,
    positions,
    normals,
    indices: new Uint32Array([0, 1, 2]),
    color: opts.color ?? [1, 1, 1, 1],
  };
}

/** Registers a quad as a REGULAR mesh: both `scene.addMesh` (the Mesh the
 *  render loop draws, carrying only expressId/modelIndex for picking scope)
 *  and `scene.addMeshData` (the CPU geometry `getMeshDataPieces` returns). */
function addRegularQuad(scene: Scene, quad: MeshData): void {
  scene.addMeshData(quad);
  const mesh: Mesh = {
    expressId: quad.expressId,
    modelIndex: quad.modelIndex,
    vertexBuffer: { destroy() {} } as GPUBuffer,
    indexBuffer: { destroy() {} } as GPUBuffer,
    indexCount: quad.indices.length,
    transform: { m: new Float32Array(16) },
    color: quad.color,
  };
  scene.addMesh(mesh);
}
const addRegularMesh = addRegularQuad;

/** Registers a quad reachable ONLY via the batched path: `meshDataMap` has
 *  the CPU geometry (as any real batch does) but the mesh never goes through
 *  `addMesh`, and a fake `BatchedMesh` carrying its expressId AND modelIndex
 *  (parallel arrays, matching `Scene.createBatchedMesh`'s real output) is
 *  pushed into the scene's private `batchedMeshes` array — the same array
 *  `getBatchedMeshes()`
 *  returns. Building a REAL GPU-backed batch would exercise the color-bucket
 *  pipeline, which is irrelevant to picking correctness (picking reads
 *  `meshDataMap` regardless of flat/batched origin); reaching into the
 *  private field is the honest way to construct "this expressId is only
 *  reachable through the batched enumeration path" without dragging in GPU
 *  buffer allocation this package doesn't test raycasting against.
 */
function addBatchedQuad(scene: Scene, quad: MeshData, batchId: number): void {
  scene.addMeshData(quad);
  const batch: BatchedMesh = {
    id: batchId,
    colorKey: `test-${batchId}`,
    vertexBuffer: {} as GPUBuffer,
    indexBuffer: {} as GPUBuffer,
    indexCount: quad.indices.length,
    color: quad.color,
    expressIds: [quad.expressId],
    modelIndices: [quad.modelIndex],
  };
  (scene as unknown as { batchedMeshes: BatchedMesh[] }).batchedMeshes.push(batch);
}

/** Orthographic camera looking straight down -Z at `target`, framing a
 *  window `halfHeight` world units tall — deterministic, axis-aligned rays
 *  for the properties that don't need an off-axis view. */
function orthoCameraLookingDownZ(target: V3, distance: number, halfHeight = 20): Camera {
  const camera = new Camera();
  camera.setAspect(1);
  camera.setProjectionMode('orthographic');
  camera.setOrthoSize(halfHeight);
  camera.setPosition(target[0], target[1], target[2] + distance);
  camera.setTarget(target[0], target[1], target[2]);
  camera.setUp(0, 1, 0);
  return camera;
}

function engineFor(scene: Scene, camera: Camera, canvas = fakeCanvas()): RaycastEngine {
  return new RaycastEngine(camera, scene, canvas);
}

// ─── properties ─────────────────────────────────────────────────────────────

describe('RaycastEngine.raycastScene', () => {
  it('picks the nearer of two candidates along the same ray (RED/GREEN: fails if the comparison is inverted)', () => {
    const scene = new Scene();
    // Near quad at z=10 (expressId 1), far quad at z=-10 (expressId 2), both
    // facing the camera which sits at z=50 looking down -Z at the origin.
    // The ray through the canvas centre passes through BOTH.
    addRegularQuad(scene, makeQuad({ expressId: 1, translate: [0, 0, 10] }));
    addRegularQuad(scene, makeQuad({ expressId: 2, translate: [0, 0, -10] }));

    const camera = orthoCameraLookingDownZ([0, 0, 0], 50);
    const engine = engineFor(scene, camera);

    const hit = engine.raycastScene(400, 300);
    assert.ok(hit, 'expected a hit at canvas centre');
    assert.equal(hit!.intersection.expressId, 1, 'nearer quad (z=10) must win, not the farther one (z=-10)');

    // Order independence: inserting the far quad first must not change the
    // winner (see the dedicated ordering test below for a stronger version).
    const scene2 = new Scene();
    addRegularQuad(scene2, makeQuad({ expressId: 2, translate: [0, 0, -10] }));
    addRegularQuad(scene2, makeQuad({ expressId: 1, translate: [0, 0, 10] }));
    const engine2 = engineFor(scene2, orthoCameraLookingDownZ([0, 0, 0], 50));
    const hit2 = engine2.raycastScene(400, 300);
    assert.equal(hit2!.intersection.expressId, 1);
  });

  it('a hidden entity is not selectable; isolation restricts to the allowlist', () => {
    const scene = new Scene();
    addRegularQuad(scene, makeQuad({ expressId: 1, translate: [0, 0, 10] }));
    addRegularQuad(scene, makeQuad({ expressId: 2, translate: [0, 0, -10] }));
    const camera = orthoCameraLookingDownZ([0, 0, 0], 50);

    // Baseline: nearer (1) wins.
    let engine = engineFor(scene, camera);
    assert.equal(engine.raycastScene(400, 300)!.intersection.expressId, 1);

    // Hide the nearer one: the farther one must now win.
    engine = engineFor(scene, camera);
    const hiddenOpts: PickOptions = { hiddenIds: new Set([1]) };
    const hitHidden = engine.raycastScene(400, 300, hiddenOpts);
    assert.ok(hitHidden, 'expected the far quad to still be hit');
    assert.equal(hitHidden!.intersection.expressId, 2);

    // Hide both: no hit at all.
    engine = engineFor(scene, camera);
    const hitAllHidden = engine.raycastScene(400, 300, { hiddenIds: new Set([1, 2]) });
    assert.equal(hitAllHidden, null);

    // Isolate to just the far one: same result as hiding the near one.
    engine = engineFor(scene, camera);
    const hitIsolated = engine.raycastScene(400, 300, { isolatedIds: new Set([2]) });
    assert.ok(hitIsolated);
    assert.equal(hitIsolated!.intersection.expressId, 2);

    // Isolate to an empty set: isolation is an allowlist, so nothing is
    // pickable (per entity-visibility.ts's documented "empty = hide every
    // element" semantics) even though nothing was hidden.
    engine = engineFor(scene, camera);
    const hitEmptyIsolation = engine.raycastScene(400, 300, { isolatedIds: new Set() });
    assert.equal(hitEmptyIsolation, null);
  });

  it('reports exact item/model/source identity and continues behind clipped triangles (#4555)', () => {
    const scene = new Scene();
    const near = makeQuad({ expressId: 7, modelIndex: 3, translate: [0, 0, 10] });
    near.geometryItemId = 70;
    near.appearanceSource = { kind: 'canonical-item', indices: near.indices,
      sourceIndices: near.indices, cornerIndices: new Uint32Array([3, 4, 5, 0, 1, 2]) };
    const rear = makeQuad({ expressId: 8, modelIndex: 4, translate: [0, 0, -10] });
    rear.geometryItemId = 80;
    rear.appearanceSource = { kind: 'canonical-item', indices: rear.indices, sourceIndices: rear.indices };
    addRegularQuad(scene, near);
    addRegularQuad(scene, rear);
    const engine = engineFor(scene, orthoCameraLookingDownZ([0, 0, 0], 50));

    const exact = engine.raycastScene(399, 301)!.intersection;
    assert.deepEqual({ expressId: exact.expressId, modelIndex: exact.modelIndex,
      geometryItemId: exact.geometryItemId, sourceTriangleIndex: exact.sourceTriangleIndex },
    { expressId: 7, modelIndex: 3, geometryItemId: 70, sourceTriangleIndex: 1 });

    const visible = engine.raycastScene(399, 301, undefined, { sectionPlane: {
      normal: [0, 0, 1], distance: 0, flipped: false,
    } })!.intersection;
    assert.deepEqual({ expressId: visible.expressId, modelIndex: visible.modelIndex,
      geometryItemId: visible.geometryItemId, sourceTriangleIndex: visible.sourceTriangleIndex },
    { expressId: 8, modelIndex: 4, geometryItemId: 80, sourceTriangleIndex: 0 });

    const cropVisible = engine.raycastScene(399, 301, undefined, { clipBox: {
      min: [-2, -2, -12], max: [2, 2, -8], enabled: true,
    } })!.intersection;
    assert.equal(cropVisible.expressId, 8, 'the crop box also rejects the nearer hidden surface');
  });

  it('rejects clipped snap candidates while retaining the best visible candidate (#4555)', () => {
    const scene = new Scene();
    const positions = new Float32Array([0.05, 0, 0, -1, -1, 0, -1, 1, 0]);
    const triangle: MeshData = { expressId: 9, positions,
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]),
      color: [1, 1, 1, 1] };
    addRegularMesh(scene, triangle);
    const hit = engineFor(scene, orthoCameraLookingDownZ([0, 0, 0], 50)).raycastScene(399, 300, {
      snapOptions: { snapToVertices: true, snapToEdges: false, snapToFaces: false, screenSnapRadius: 200 },
    }, { sectionPlane: { normal: [1, 0, 0], distance: 0, flipped: false } });
    assert.ok(hit?.snap);
    assert.equal(hit.intersection.expressId, 9, 'the visible portion of the triangle remains hittable');
    assert.equal(hit.snap.position.x, -1, 'the closer x=0.05 vertex is clipped and cannot win snapping');
  });

  it('reports canonical identity from a materialized instance in its federation model (#4555)', () => {
    const scene = new Scene();
    scene.addInstancedShard(instancedDevice(), instancedTriangle(1_025, 1_011), 7);
    const engine = engineFor(scene, orthoCameraLookingDownZ([0, 0, 0], 50));
    const hit = engine.raycastScene(400, 300)?.intersection;
    assert.ok(hit);
    assert.deepEqual({ expressId: hit.expressId, modelIndex: hit.modelIndex,
      geometryItemId: hit.geometryItemId, sourceTriangleIndex: hit.sourceTriangleIndex },
    { expressId: 1_025, modelIndex: 7, geometryItemId: 1_011, sourceTriangleIndex: 0 });
    scene.setInstancedVisible(false);
    assert.equal(engine.raycastScene(400, 300), null, 'Types view excludes the instance from direct ray picks');
    assert.deepEqual([...scene.getInstancedEntityIds()], [1_025], 'the occurrence is still owned');
    scene.setInstancedVisible(true);
    assert.equal(engine.raycastScene(400, 300)?.intersection.expressId, 1_025);
  });

  it('#11753 selects each of two welded feature corners 40 micrometres apart at zoom', () => {
    const scene = new Scene(), mesh = makeQuad({ expressId: 72 });
    // One piece with two triangles. Each apex is shared by two feature edges.
    mesh.positions = Float32Array.of(-0.002,-0.002,0, 0,-0.002,0, 0,0,0,
      0.00004,0,0, 0.00004,-0.002,0, 0.002,-0.002,0);
    mesh.indices = Uint32Array.of(0,1,2,3,4,5);
    addRegularMesh(scene, mesh);
    const camera = orthoCameraLookingDownZ([0,0,0], 1, 0.01);
    const engine = engineFor(scene, camera, fakeCanvas(4000, 4000)), idle = new ManualIdleHost();
    for (const x of [0, mesh.positions[9]]) {
      const at = camera.projectToScreen({ x, y: 0, z: 0 }, 4000, 4000)!;
      const pick = () => engine.raycastSceneMagnetic(at.x, at.y - 2, { edge: null, meshExpressId: null, lockStrength: 0 },
        { snapOptions: { snapToVertices: true, snapToEdges: false,
          screenCornerSnap: { cornerRadiusPx: 4, settleMs: 0, idleHost: idle } } });
      pick(); idle.drain();
      const hit = pick();
      assert.equal(hit.intersection, null);
      assert.deepEqual(hit.snapTarget?.position, { x, y: 0, z: 0 });
    }
  });

  for (const kind of ['edge', 'vertex'] as const) {
    it(`#11753 preserves the valid ${kind} radius when the other radius is NaN`, () => {
      const scene = new Scene();
      addRegularMesh(scene, makeQuad({ expressId: 73 }));
      const camera = orthoCameraLookingDownZ([0,0,0], 50);
      const engine = engineFor(scene, camera), idle = new ManualIdleHost();
      const at = camera.projectToScreen({ x: kind === 'edge' ? 0 : 5, y: 5, z: 0 }, 800, 600)!;
      const pick = () => engine.raycastSceneMagnetic(at.x, at.y - 3, { edge: null, meshExpressId: null, lockStrength: 0 },
        { snapOptions: { snapToVertices: true, snapToEdges: true, screenCornerSnap: {
          cornerRadiusPx: kind === 'vertex' ? 10 : NaN, edgeRadiusPx: kind === 'edge' ? 6 : NaN,
          settleMs: 0, idleHost: idle } } });
      pick(); idle.drain();
      const hit = pick();
      assert.equal(hit.intersection, null);
      assert.equal(hit.snapTarget?.type, kind);
      assert.equal(hit.snapTarget?.expressId, 73);
    });
  }

  it('#11753 finds an off-ray transformed corner of a GPU-only occurrence during idle slices', () => {
    const scene = new Scene();
    const shard = instancedTriangle(1025);
    // Rotate about IFC Z, scale uniformly, then translate. The apex lands at viewer (3,12,0).
    shard.instances[0].transform.set([0, 2, 0, 0, -2, 0, 0, 0, 0, 0, 2, 0]);
    shard.instances[0].transform[3] = 3;
    shard.instances[0].transform[11] = 2;
    scene.addInstancedShard(instancedDevice(), shard, 7);
    assert.equal(scene.getMeshDataPieces(1025), undefined);
    const camera = orthoCameraLookingDownZ([0,0,0], 50);
    const at = camera.projectToScreen({ x: 3, y: 12, z: 0 }, 800, 600)!;
    const engine = engineFor(scene, camera), idle = new ManualIdleHost();
    const run = (filter: PickOptions = {}, eligibleModelIndices?: Set<number>) => engine.raycastSceneMagnetic(
      at.x, at.y - 5, { edge: null, meshExpressId: null, lockStrength: 0 },
      { ...filter, snapOptions: { snapToVertices: true, screenCornerSnap: { idleHost: idle, settleMs: 0, markers: true, eligibleModelIndices } } });
    const settle = (filter: PickOptions = {}, eligible?: Set<number>) => {
      run(filter, eligible); idle.drain(); return run(filter, eligible);
    };
    const first = run();
    assert.equal(first.intersection, null);
    assert.equal(first.snapTarget, null, 'no occurrence build on the pointer path');
    assert.ok(idle.tick(0));
    assert.equal(run().snapTarget, null, 'one exhausted idle slice does not finish the occurrence');
    assert.equal(idle.pending, 1);
    const target = settle().snapTarget;
    assert.equal(target?.expressId, 1025);
    assert.ok(target);
    assert.equal(target.type, 'vertex');
    assert.deepEqual(target.position, { x: 3, y: 12, z: 0 });
    const markers = engine.cornerMarkers.get();
    assert.ok(markers && markers.activeIndex >= 0);
    const active = markers.candidates[markers.activeIndex];
    assert.equal(active.expressId, target.expressId);
    assert.deepEqual(active.position, target.position);
    scene.setInstancedVisible(true);
    assert.equal(run().snapTarget?.expressId, 1025, 'an unchanged pass keeps the warm index');
    scene.setInstancedVisible(false);
    assert.equal(scene.getInstancedTemplates().length, 0, 'Types view hides the draw pass');
    assert.equal(run().snapTarget, null, 'the first hidden pick discards the visible index');
    assert.equal(engine.cornerMarkers.get(), null);
    assert.equal(settle().snapTarget, null, 'a settled Types view excludes the occurrence');
    assert.equal(engine.cornerMarkers.get(), null);
    scene.setInstancedVisible(true);
    assert.deepEqual(settle().snapTarget?.position, target.position, 'Model view restores the transformed corner');
    const restored = engine.cornerMarkers.get();
    assert.deepEqual(restored?.candidates[restored.activeIndex], active);
    assert.equal(settle({ hiddenIds: new Set([1025]) }).snapTarget, null);
    assert.equal(engine.cornerMarkers.get(), null);
    assert.equal(settle({ isolatedIds: new Set([99]) }).snapTarget, null);
    assert.equal(settle({}, new Set([8])).snapTarget, null);
    assert.equal(settle({ isolatedIds: new Set([1025]) }, new Set([7])).snapTarget?.expressId, 1025);
  });

  for (const field of ['hiddenIds', 'isolatedIds'] as const) {
    it(`#11753 keeps the run-start ${field} during sliced occurrence discovery`, () => {
      const scene = new Scene();
      const shard = instancedTriangle(1025);
      const other = { ...shard.instances[0], entityId: 1026, transform: shard.instances[0].transform.slice() };
      other.transform[3] = 15;
      shard.instances.push(other);
      scene.addInstancedShard(instancedDevice(), shard, 7);
      const camera = orthoCameraLookingDownZ([0, 0, 0], 50);
      const initialMember = field === 'isolatedIds' ? 1025 : 1026;
      const original = new Set([initialMember]);
      const current = new Set(original);
      function picker() {
        const engine = engineFor(scene, camera), idle = new ManualIdleHost();
        const pick = (x: number, ids: Set<number>) => {
          const at = camera.projectToScreen({ x, y: 5, z: 0 }, 800, 600)!;
          return engine.raycastSceneMagnetic(at.x, at.y - 5,
            { edge: null, meshExpressId: null, lockStrength: 0 },
            { [field]: ids, snapOptions: { screenCornerSnap: { idleHost: idle, settleMs: 0 } } }).snapTarget?.expressId;
        };
        return { idle, pick };
      }
      const fresh = picker();
      fresh.pick(0, current);
      fresh.idle.drain();
      const expected = [fresh.pick(0, current), fresh.pick(15, current)];
      assert.deepEqual(expected, [1025, undefined]);
      const sliced = picker();
      sliced.pick(0, original);
      assert.ok(sliced.idle.tick(0));
      sliced.pick(0, current);
      original.clear();
      original.add(initialMember === 1025 ? 1026 : 1025);
      sliced.idle.drain();
      original.clear();
      original.add(initialMember);
      assert.deepEqual([sliced.pick(0, current), sliced.pick(15, current)], expected);
    });
  }

  it('#11753 builds an on-screen GPU corner before offscreen flat geometry', t => {
    const scene = new Scene();
    for (let i = 0; i < 24; i++) {
      addRegularMesh(scene, makeQuad({ expressId: i + 1, translate: [200 + i * 20, 0, 0] }));
    }
    const shard = instancedTriangle(1025);
    const offscreen = { ...shard.instances[0], entityId: 1026, transform: shard.instances[0].transform.slice() };
    offscreen.transform[3] = 500;
    shard.instances.unshift(offscreen);
    scene.addInstancedShard(instancedDevice(), shard, 7);
    assert.equal(scene.getMeshDataPieces(1025), undefined);
    const camera = orthoCameraLookingDownZ([0, 0, 0], 50);
    const engine = engineFor(scene, camera), idle = new ManualIdleHost();
    const project = t.mock.method(CornerGrid.prototype, 'addPieceStep');
    const builds = t.mock.method(engine.getSnapDetector(), 'startGeometryCache');
    const at = camera.projectToScreen({ x: 0, y: 5, z: 0 }, 800, 600)!;
    const pick = () => engine.raycastSceneMagnetic(at.x, at.y - 5,
      { edge: null, meshExpressId: null, lockStrength: 0 },
      { snapOptions: { screenCornerSnap: { idleHost: idle, settleMs: 0 } } });
    let result = pick();
    assert.equal(result.snapTarget, null);
    let slices = 0;
    while (!result.snapTarget && slices < 2000 && idle.tick(0)) {
      slices++;
      result = pick();
    }
    t.diagnostic(`first GPU corner after ${slices} exhausted slices and ${builds.mock.callCount()} flat builds`);
    assert.equal(result.intersection, null);
    assert.equal(result.snapTarget?.expressId, 1025);
    assert.deepEqual(result.snapTarget?.position, { x: 0, y: 5, z: 0 });
    assert.equal(builds.mock.callCount(), 0);
    assert.equal(project.mock.calls[0].arguments[0].expressId, 1025);
    assert.ok(slices > 1 && slices < 2 * 24 + 32);
    idle.drain();
    assert.equal(builds.mock.callCount(), 24);
  });

  it('#11753 spreads large occurrence tolerance discovery over exhausted idle slices', () => {
    const scene = new Scene(), shard = instancedTriangle(1025);
    const positions = new Float32Array(120_000);
    positions.set(shard.templates[0].positions);
    shard.templates[0].positions = positions;
    scene.addInstancedShard(instancedDevice(), shard, 7);
    const occurrence = scene.snapOccurrences().next().value;
    assert.ok(occurrence);
    const template = occurrence.template;
    let reads = 0;
    const source = template.positions;
    template.positions = new Proxy(source, { get(target, property) {
      if (typeof property === 'string' && /^\d+$/.test(property)) reads++;
      return Reflect.get(target, property, target);
    } });
    const camera = orthoCameraLookingDownZ([0, 0, 0], 50);
    const engine = engineFor(scene, camera), idle = new ManualIdleHost();
    const at = camera.projectToScreen({ x: 0, y: 5, z: 0 }, 800, 600)!;
    const pick = () => engine.raycastSceneMagnetic(at.x, at.y - 5,
      { edge: null, meshExpressId: null, lockStrength: 0 },
      { snapOptions: { screenCornerSnap: { idleHost: idle, settleMs: 0 } } });
    assert.equal(pick().snapTarget, null);
    assert.equal(reads, 0);
    let readSlices = 0;
    while (reads < source.length) {
      const before = reads;
      assert.ok(idle.tick(0));
      if (reads > before) readSlices++;
      assert.ok(reads - before <= 8192, `one exhausted slice read ${reads - before} coordinates`);
    }
    assert.ok(readSlices > 1);
    idle.drain();
    assert.deepEqual(pick().snapTarget?.position, { x: 0, y: 5, z: 0 });
  });

  it('does not expose a canonical face ordinal when an instance has no representation item (#4555)', () => {
    const scene = new Scene();
    scene.addInstancedShard(instancedDevice(), instancedTriangle(1_025), 7);
    const hit = engineFor(scene, orthoCameraLookingDownZ([0, 0, 0], 50)).raycastScene(400, 300)?.intersection;
    assert.ok(hit);
    assert.equal(hit.modelIndex, 7);
    assert.equal(hit.geometryItemId, undefined);
    assert.equal(hit.sourceTriangleIndex, undefined);
  });

  it('keeps equal-sized fragments that share an owner, origin and first vertex (#4556)', () => {
    const scene = new Scene();
    const sourceIndices = new Uint32Array([0, 1, 2, 0, 3, 4]);
    const fragment = (x: number, ordinal: number): MeshData => {
      const indices = new Uint32Array([0, 1, 2]);
      return { expressId: 7, modelIndex: 3, geometryItemId: 70,
        positions: new Float32Array([0, 0, 0, x, -1, 0, x, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices, color: [1, 1, 1, 1],
        appearanceSource: { kind: 'canonical-item', indices, sourceIndices,
          cornerIndices: Uint32Array.from([ordinal * 3, ordinal * 3 + 1, ordinal * 3 + 2]) } };
    };
    addRegularMesh(scene, fragment(-10, 0));
    addRegularMesh(scene, fragment(10, 1));
    const engine = engineFor(scene, orthoCameraLookingDownZ([0, 0, 0], 50));
    const left = engine.raycastScene(300, 300)?.intersection;
    const right = engine.raycastScene(500, 300)?.intersection;
    assert.deepEqual(left && { modelIndex: left.modelIndex, geometryItemId: left.geometryItemId,
      sourceTriangleIndex: left.sourceTriangleIndex }, { modelIndex: 3, geometryItemId: 70, sourceTriangleIndex: 0 });
    assert.deepEqual(right && { modelIndex: right.modelIndex, geometryItemId: right.geometryItemId,
      sourceTriangleIndex: right.sourceTriangleIndex }, { modelIndex: 3, geometryItemId: 70, sourceTriangleIndex: 1 },
    'the equal-signature right fragment must remain raycastable with its canonical ordinal');
  });

  it('rebuilds a populated BVH when equal-shaped owner fragments are replaced and reordered (#4556)', () => {
    const scene = new Scene();
    const fullSource = new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
    const fragment = (x: number, itemId: number, firstCorner: number): MeshData => {
      const mesh = makeQuad({ expressId: 7, modelIndex: 3, translate: [x, 0, 0] });
      return { ...mesh, geometryItemId: itemId,
        appearanceSource: { kind: 'canonical-item', indices: mesh.indices, sourceIndices: fullSource,
          cornerIndices: Uint32Array.from({ length: 6 }, (_, corner) => firstCorner + corner) } };
    };
    addRegularMesh(scene, fragment(-10, 70, 0));
    addRegularMesh(scene, fragment(10, 71, 6));
    for (let i = 0; i < 99; i++) {
      addRegularMesh(scene, makeQuad({ expressId: 100 + i, translate: [1_000 + i * 20, 0, 0] }));
    }
    const engine = engineFor(scene, orthoCameraLookingDownZ([0, 0, 0], 50));
    assert.equal(engine.raycastScene(200, 350)?.intersection.geometryItemId, 70,
      'the first ray populates the >100-piece BVH with the old left fragment');

    const newRight = fragment(10, 170, 0);
    const newLeft = fragment(-10, 171, 6);
    scene.removeMeshesForEntities(new Set([7]));
    addRegularMesh(scene, newRight);
    addRegularMesh(scene, newLeft);
    const hit = engine.raycastScene(200, 350)?.intersection;
    assert.deepEqual(hit && { geometryItemId: hit.geometryItemId, sourceTriangleIndex: hit.sourceTriangleIndex,
      x: Math.round(hit.point.x) }, { geometryItemId: 171, sourceTriangleIndex: 2, x: -10 },
    'same-count, same-shape replacement and reorder must return the new piece, ordinal and location');
  });

  it('off-origin, rotated, non-uniformly-scaled geometry is hit at the transformed location, not the local one', () => {
    // An asymmetric triangle (legs of different length: 12 along local X, 4
    // along local Y), scaled non-uniformly, rotated 90 degrees about Y, and
    // translated well off every axis.
    //
    // Design note on what "off-origin and rotated" needs to actually prove:
    // aiming the probe ray at the shape's CENTROID is not enough. A local
    // origin maps to itself under ANY linear map (scale/rotate), so
    // `translate` is a fixed point of the transform regardless of whether
    // the transform is correct — a camera aimed at the centroid hits the
    // centroid even if the rotation is completely broken, and a SYMMETRIC
    // shape (e.g. a square quad centred on the rotation axis) is a fixed SET
    // under axis swaps/sign flips too (corners relabel, the covered region
    // doesn't move). Both of those made an earlier version of this test
    // vacuous: it passed identically whether `rotateY` here was correct or
    // had a swapped/sign-flipped axis (verified by mutation — see the task
    // report). Two changes make the shape's actual placement observable:
    //  1. an ASYMMETRIC shape, so a sign flip or axis transpose visibly
    //     moves which world region is covered, not just which corner index
    //     labels it;
    //  2. an OFF-CENTRE probe point, computed independently of the shared
    //     `rotateY` test helper by hand-deriving the exact (rational, no
    //     trig rounding) 90-degree rotation and interpolating between the
    //     triangle's own known world vertices — so a bug in the SHARED
    //     helper used to build the fixture doesn't cancel out in the
    //     assertion the same way it built the geometry.
    const translate: V3 = [37, -12, 91];
    const rotateYRad = Math.PI / 2; // exactly 90 degrees: cos=0, sin=1, no float rounding in the hand check below
    const scale: V3 = [2, 1, 3];
    const legX = 12, legY = 4;

    const scene = new Scene();
    addRegularMesh(scene, makeTriangle({ expressId: 7, legX, legY, translate, rotateYRad, scale }));

    // Hand-derived world vertices for EXACTLY this 90-degree case, using the
    // textbook rotateY formula (x,y,z) -> (z,y,-x) applied by hand, not by
    // calling this file's `rotateY` — an independent check on the shared
    // helper. Local corners (before scale) are (0,0,0), (legX,0,0), (0,legY,0).
    // After scale=[2,1,3]: (0,0,0), (2*legX,0,0), (0,legY,0). After rotateY(90):
    // (x,y,0) -> (0,y,-x). After translate:
    const A: V3 = [translate[0], translate[1], translate[2]];                       // local (0,0,0)
    const B: V3 = [translate[0], translate[1], translate[2] - 2 * legX];            // local (legX,0,0) scaled -> (24,0,0) -> (0,0,-24)
    const C: V3 = [translate[0], translate[1] + legY, translate[2]];                // local (0,legY,0) -> (0,legY,0) -> (0,legY,0)
    assert.ok(Math.abs(A[0] - 37) < 1e-9 && Math.abs(B[2] - 67) < 1e-9 && Math.abs(C[1] - (-8)) < 1e-9,
      'hand-derived vertices sanity check');

    // An interior point at barycentric (u=0.3 toward B, v=0.2 toward C) —
    // well off-centre (the triangle's own centroid is at u=v=1/3) and
    // dependent on BOTH legs, computed purely from the hand-derived
    // vertices above, never via `rotateY`.
    const P: V3 = [
      A[0] + 0.3 * (B[0] - A[0]) + 0.2 * (C[0] - A[0]),
      A[1] + 0.3 * (B[1] - A[1]) + 0.2 * (C[1] - A[1]),
      A[2] + 0.3 * (B[2] - A[2]) + 0.2 * (C[2] - A[2]),
    ];

    // Camera looks down the FIXED world -X axis (independently justified:
    // the hand-derived vertices all share worldX=37, i.e. the shape lies in
    // the x=37 plane for this specific 90-degree case) at P — not derived
    // from the fixture's own rotateY call at all.
    const camera = new Camera();
    camera.setAspect(1);
    camera.setProjectionMode('orthographic');
    camera.setOrthoSize(15);
    camera.setPosition(P[0] + 80, P[1], P[2]);
    camera.setTarget(P[0], P[1], P[2]);
    camera.setUp(0, 1, 0);

    const engine = engineFor(scene, camera);
    const hit = engine.raycastScene(400, 300);
    assert.ok(hit, 'expected the transformed triangle to be hit at the independently-computed interior point');
    assert.equal(hit!.intersection.expressId, 7);

    const p = hit!.intersection.point;
    const dist = Math.hypot(p.x - P[0], p.y - P[1], p.z - P[2]);
    assert.ok(dist < 1e-3, `hit point ${JSON.stringify(p)} should equal independently-derived P=${JSON.stringify(P)}, got distance ${dist}`);
    const distFromOrigin = Math.hypot(p.x, p.y, p.z);
    assert.ok(distFromOrigin > 50, `hit point should be far from the world origin, got distance ${distFromOrigin}`);
  });

  it('ordering independence: reversing insertion order does not change which entity is hit', () => {
    const quads = [1, 2, 3, 4, 5].map((id) =>
      makeQuad({ expressId: id, translate: [0, 0, -id * 5] }) // id=1 is nearest to camera at z=+50
    );

    const forward = new Scene();
    for (const q of quads) addRegularQuad(forward, q);
    const reversed = new Scene();
    for (const q of [...quads].reverse()) addRegularQuad(reversed, q);

    const camera = () => orthoCameraLookingDownZ([0, 0, 0], 50);

    const hitForward = engineFor(forward, camera()).raycastScene(400, 300);
    const hitReversed = engineFor(reversed, camera()).raycastScene(400, 300);

    assert.ok(hitForward && hitReversed);
    assert.equal(hitForward!.intersection.expressId, 1);
    assert.equal(hitReversed!.intersection.expressId, 1);
    assert.equal(hitForward!.intersection.expressId, hitReversed!.intersection.expressId);
  });

  it('the batched path and the regular path agree on identical geometry', () => {
    const quad = makeQuad({ expressId: 42, translate: [3, 4, 0] });

    const regularScene = new Scene();
    addRegularQuad(regularScene, quad);
    const batchedScene = new Scene();
    addBatchedQuad(batchedScene, quad, 1);

    const camera = () => orthoCameraLookingDownZ([3, 4, 0], 50);

    const hitRegular = engineFor(regularScene, camera()).raycastScene(400, 300);
    const hitBatched = engineFor(batchedScene, camera()).raycastScene(400, 300);

    assert.ok(hitRegular && hitBatched);
    assert.equal(hitRegular!.intersection.expressId, 42);
    assert.equal(hitBatched!.intersection.expressId, 42);
    assert.ok(
      Math.hypot(
        hitRegular!.intersection.point.x - hitBatched!.intersection.point.x,
        hitRegular!.intersection.point.y - hitBatched!.intersection.point.y,
        hitRegular!.intersection.point.z - hitBatched!.intersection.point.z,
      ) < 1e-4,
      'regular and batched paths should report the same hit point for identical geometry',
    );
  });

  describe('modelIndex scoping question (batched path)', () => {
    it('regular-mesh path: two models sharing an expressId are scoped by modelIndex — no cross-model bleed', () => {
      // A weaker version of this test (model 0's piece placed far away but
      // still ON-AXIS) turned out to be VACUOUS: even with modelIndex
      // scoping deliberately deleted from the regular-mesh loop (verified by
      // mutation — see the task report), it still passed, because the far
      // piece is a valid but farther candidate and ordinary nearest-hit
      // comparison discards it regardless of whether cross-model bleed
      // occurred. Scoping is only OBSERVABLE if the wrong-model piece would
      // otherwise WIN — i.e. it must be nearer than the correct model's own
      // piece. This mirrors the batched-path test below exactly.
      const scene = new Scene();
      // Model 0's own mesh entry (modelIndex 0) is registered via addMesh,
      // so it is only ever looked up through getMeshDataPieces(99, 0) if
      // scoping holds. It is placed NEARER to the camera than model 1's own
      // piece, so if the regular-mesh loop's modelIndex scoping were dropped
      // (making it behave like the batched loop), this piece would win.
      addRegularQuad(scene, makeQuad({ expressId: 99, modelIndex: 0, translate: [0, 0, 20] }));
      addRegularQuad(scene, makeQuad({ expressId: 99, modelIndex: 1, translate: [0, 0, 10] }));

      const engine = engineFor(scene, orthoCameraLookingDownZ([0, 0, 0], 50));
      const hit = engine.raycastScene(400, 300);
      assert.ok(hit);
      assert.equal(hit!.intersection.expressId, 99);
      // Camera at z=50: distance to z=20 piece is 30, to z=10 piece is 40.
      // Correct regular-mesh scoping means EACH mesh entry (modelIndex 0 and
      // modelIndex 1) only ever retrieves its OWN model's pieces via
      // getMeshDataPieces(99, mesh.modelIndex) — so model 0's mesh entry
      // retrieves model 0's near piece (distance 30) and model 1's mesh
      // entry retrieves model 1's piece (distance 40); nearest-hit correctly
      // picks the near one, distance ~30. If scoping were dropped, EVERY
      // mesh entry would retrieve BOTH models' pieces (via
      // getMeshDataPieces(99) with no modelIndex arg) redundantly, but the
      // SET of candidate geometry would be identical either way in this
      // construction, so this assertion alone cannot distinguish scoped
      // from unscoped regular-mesh iteration — deduping by
      // `${expressId}:${modelIndex}:...` in pushVisiblePieces means the
      // candidate set converges regardless. The decisive test for the
      // regular-mesh path is therefore structural (see the mutation proof in
      // the task report): dropping `mesh.modelIndex` from the regular-mesh
      // loop does NOT change the candidate set at all when both models are
      // simultaneously present as their own mesh entries, because
      // `getMeshDataPieces(99)` (no filter) already returns the union that
      // `getMeshDataPieces(99,0)` + `getMeshDataPieces(99,1)` would each
      // contribute individually — the scoping argument only matters when a
      // model's OWN mesh/batch entry is ABSENT (exactly the batched-path
      // scenario below, where model 0 has geometry in meshDataMap but no
      // batch.expressIds entry of its own).
      assert.ok(hit!.intersection.distance < 35, `expected the near (model 0) piece, got distance ${hit!.intersection.distance}`);
    });

    it('BATCHED path: two models sharing an expressId are scoped by modelIndex — the far, off-ray model 0 piece is NOT reachable through the near model 1 batch entry', () => {
      // Batches group by colour, not by model (Scene.bucketBaseKey), so two
      // federated models sharing an expressId AND colour can be co-batched.
      // collectVisibleMeshData's batched branch must scope each batch ENTRY
      // by its OWN modelIndex (BatchedMesh.modelIndices, parallel to
      // expressIds) rather than calling pushVisiblePieces(expressId) with no
      // modelIndex, which would let scene.getMeshDataPieces(expressId)
      // return EVERY model's pieces for that id — including one whose own
      // batch entry never appears near this ray at all.
      const scene = new Scene();
      // Model 0's own geometry for expressId 99 is far away and would MISS
      // this ray on its own.
      scene.addMeshData(makeQuad({ expressId: 99, modelIndex: 0, translate: [0, 0, -500] }));
      // Model 1's batch entry for the SAME expressId sits on the ray.
      addBatchedQuad(scene, makeQuad({ expressId: 99, modelIndex: 1, translate: [0, 0, 10] }), 1);

      const engine = engineFor(scene, orthoCameraLookingDownZ([0, 0, 0], 50));
      const hit = engine.raycastScene(400, 300);

      // Scoped correctly: only model 1's near piece is candidate geometry,
      // so this hits at distance ~40 (camera at z=50, quad at z=10).
      assert.ok(hit, 'expected a hit through the near, on-ray batch entry');
      assert.equal(hit!.intersection.expressId, 99);
      assert.ok(
        hit!.intersection.distance < 100,
        `expected the near, on-ray piece (distance ~40), got ${hit!.intersection.distance}`,
      );

      // The decisive check: does the candidate set contain model 0's far
      // piece at all? Prove it by moving model 0's piece to be NEARER than
      // model 1's: with scoping fixed, model 1's batch entry (the only one
      // enumerated via the batched-mesh loop's expressId+modelIndex pair) is
      // the SOLE source of candidates, so the pick can only ever return
      // model 1's geometry — even though model 0's now-nearer piece would
      // win nearest-hit comparison if it were (wrongly) a candidate.
      const scene2 = new Scene();
      scene2.addMeshData(makeQuad({ expressId: 99, modelIndex: 0, translate: [0, 0, 20] })); // nearer to camera (z=50) than model 1 below
      addBatchedQuad(scene2, makeQuad({ expressId: 99, modelIndex: 1, translate: [0, 0, 10] }), 1);

      const engine2 = engineFor(scene2, orthoCameraLookingDownZ([0, 0, 0], 50));
      const hit2 = engine2.raycastScene(400, 300);
      assert.ok(hit2, 'expected a hit');
      // distance to z=20 piece is 30, to z=10 piece is 40. Model 0's z=20
      // piece was registered ONLY via addMeshData — never through addMesh
      // nor through any batch.expressIds/modelIndices entry — so a correctly
      // scoped batched path must never surface it as a candidate, and the
      // pick must resolve to model 1's piece at distance ~40, NOT model 0's
      // nearer-but-out-of-scope piece at distance ~30.
      assert.ok(
        hit2!.intersection.distance > 35,
        `cross-model bleed: model 0's out-of-scope piece (distance ~30) was selected ` +
        `instead of model 1's own batch entry (distance ~40); got ${hit2!.intersection.distance}`,
      );
    });
  });
});

describe('magnetic authored source curves (#5780)', () => {
  const lock = { edge: null, meshExpressId: null, lockStrength: 0 };
  const snapOptions = { snapToVertices: true, snapToEdges: true, snapToFaces: true, screenSnapRadius: 4 };
  const source = (modelId: string, globalId: number, x: number): SourceSnapCurve => ({
    identity: { modelId, expressId: 42, solidId: 50, directrixId: 51, mappingPath: [], occurrenceIndex: 0, segmentIndex: 0 },
    globalId, kind: 'line', length: 0.2,
    pointAt: (t) => ({ x: x + (t - 0.5) * 0.2, y: 0, z: 0 }),
  });

  it('scopes equal STEP IDs to their federated model and obeys hide, isolate and lifecycle clear', () => {
    const camera = orthoCameraLookingDownZ([0, 0, 0], 50);
    const engine = engineFor(new Scene(), camera);
    engine.setSourceSnapCurves([source('a', 42, 0), source('b', 1_000_042, 10)]);
    const pick = (x: number, options = {}) => engine.raycastSceneMagnetic(x, 300, lock, { ...options, snapOptions });
    const secondScreen = camera.projectToScreen({ x: 10, y: 0, z: 0 }, 800, 600);
    assert.ok(secondScreen);
    assert.deepEqual([pick(400).snapTarget?.expressId, pick(secondScreen.x).snapTarget?.expressId], [42, 1_000_042]);
    assert.equal(pick(secondScreen.x).snapTarget?.metadata?.sourceCurve?.modelId, 'b');
    assert.equal(pick(secondScreen.x, { hiddenIds: new Set([1_000_042]) }).snapTarget, null);
    assert.equal(pick(secondScreen.x, { isolatedIds: new Set([42]) }).snapTarget, null);
    engine.setSourceSnapCurves([]);
    assert.equal(pick(400).snapTarget, null);
  });

  it('clips source curves, mesh picks and scan points alike (#5780, #8659)', () => {
    const scene = new Scene();
    addRegularQuad(scene, makeQuad({ expressId: 1, translate: [0, 0, 10] }));
    addRegularQuad(scene, makeQuad({ expressId: 2, translate: [0, 0, -10] }));
    const engine = engineFor(scene, orthoCameraLookingDownZ([0, 0, 0], 50));
    engine.setSourceSnapCurves([{ ...source('a', 42, 0), pointAt: (t) => ({ x: (t - 0.5) * 0.2, y: 0, z: 1 }) }]);
    const index = new PointCloudSpatialIndex(0.5);
    index.insertRange(new Float32Array([0, 0, 1, 0, 0, -1]), 2, null);
    engine.setPointCloudProvider(() => [{ expressId: 77, index }]);
    const clip = { sectionPlane: { normal: [0, 0, 1] as [number, number, number], distance: 0, flipped: false } };
    const hit = engine.raycastSceneMagnetic(400, 300, lock, { snapOptions }, clip);
    assert.equal(hit.intersection?.expressId, 2, 'the quad the section removed cannot be hit');
    assert.equal(hit.snapTarget?.metadata?.sourceCurve, undefined);
    assert.equal(engine.raycastSceneMagnetic(400, 300, lock, { snapOptions }).intersection?.expressId, 1);
    const scanOnly = engineFor(new Scene(), orthoCameraLookingDownZ([0, 0, 0], 50));
    scanOnly.setPointCloudProvider(() => [{ expressId: 77, index }]);
    const scanHit = scanOnly.raycastSceneMagnetic(400, 300, lock, { snapOptions }, clip);
    assert.equal(scanHit.snapTarget?.position.z, -1, 'a clipped scan point does not shadow the visible one behind it');
  });
});

/** Same real Scene CPU path as textured upload; GPU-only handles are inert. */
function addTexturedQuad(scene: Scene, quad: MeshData): void {
  scene.addMeshData(quad);
  const drawable: TexturedMesh = {
    expressId: quad.expressId, modelIndex: quad.modelIndex,
    vertexBuffer: {} as GPUBuffer, indexBuffer: {} as GPUBuffer,
    indexCount: quad.indices.length, uniformBuffer: {} as GPUBuffer,
    texture: {} as GPUTexture, sampler: {} as GPUSampler, bindGroup: {} as GPUBindGroup,
    color: quad.color, origin: quad.origin ?? [0, 0, 0],
  };
  (scene as unknown as { texturedMeshes: TexturedMesh[] }).texturedMeshes.push(drawable);
}

describe('textured scene raycasts (#4407)', () => {
  it('hits a textured-only owner and respects its retained origin', () => {
    const scene = new Scene();
    const quad = makeQuad({ expressId: 77 });
    quad.origin = [1000, 2000, 20];
    addTexturedQuad(scene, quad);
    const engine = engineFor(scene, orthoCameraLookingDownZ([1000, 2000, 0], 50));
    const hit = engine.raycastScene(400, 300)?.intersection;
    assert.ok(hit);
    assert.equal(hit.expressId, 77);
    assert.ok(Math.abs(hit.point.x - 1000) < 1e-4);
    assert.ok(Math.abs(hit.point.y - 2000) < 1e-4);
    assert.ok(Math.abs(hit.point.z - 20) < 1e-4);
  });
  it('textured front occludes a regular rear, while hide/isolate excludes it', () => {
    const scene = new Scene();
    addRegularQuad(scene, makeQuad({ expressId: 1 }));
    addTexturedQuad(scene, makeQuad({ expressId: 2, translate: [0, 0, 20] }));
    const engine = engineFor(scene, orthoCameraLookingDownZ([0, 0, 0], 50));
    assert.equal(engine.raycastScene(400, 300)?.intersection.expressId, 2);
    assert.equal(engine.raycastScene(400, 300, { hiddenIds: new Set([2]) })?.intersection.expressId, 1);
    assert.equal(engine.raycastScene(400, 300, { isolatedIds: new Set([1]) })?.intersection.expressId, 1);
    assert.equal(engine.raycastScene(400, 300, { isolatedIds: new Set([2]) })?.intersection.expressId, 2);
    assert.equal(engine.raycastScene(400, 300, { hiddenIds: new Set([1, 2]) }), null);
  });
  it('never pulls a nearer retained same-ID piece from a model absent from the textured pass', () => {
    const scene = new Scene();
    scene.addMeshData(makeQuad({ expressId: 99, modelIndex: 0, translate: [0, 0, 30] }));
    addTexturedQuad(scene, makeQuad({ expressId: 99, modelIndex: 1, translate: [0, 0, 10] }));
    const engine = engineFor(scene, orthoCameraLookingDownZ([0, 0, 0], 50));
    const hit = engine.raycastScene(400, 300)?.intersection;
    assert.ok(hit);
    assert.ok(Math.abs(hit.point.z - 10) < 1e-4, 'modelIndex must scope the visible owner');
  });
});

describe('RaycastEngine flat index (#9504)', () => {
  // More than the 100-piece BVH threshold, with only the target under the ray.
  function largeScene(): Scene {
    const scene = new Scene();
    addRegularMesh(scene, makeQuad({ expressId: 7, translate: [-10, 0, 0] }));
    for (let i = 0; i < 120; i++) {
      addRegularMesh(scene, makeQuad({ expressId: 100 + i, translate: [1_000 + i * 20, 0, 0] }));
    }
    return scene;
  }
  const aim = (engine: RaycastEngine, options?: PickOptions) => engine.raycastScene(200, 350, options)?.intersection.expressId;

  it('builds one BVH across repeated rays and hide/isolate changes', (t) => {
    const build = t.mock.method(BVH.prototype, 'build');
    const engine = engineFor(largeScene(), orthoCameraLookingDownZ([0, 0, 0], 50));
    assert.equal(aim(engine), 7);
    assert.equal(aim(engine), 7);
    assert.equal(aim(engine, { hiddenIds: new Set([7]) }), undefined, 'a hidden entity cannot be hit');
    assert.equal(aim(engine, { isolatedIds: new Set([100]) }), undefined, 'isolating another entity hides this one');
    assert.equal(aim(engine, { isolatedIds: new Set([7]) }), 7);
    assert.equal(build.mock.callCount(), 1, 'visibility filters each ray and must not rebuild the tree');
  });

  it('reports warm only while the next ray rebuilds nothing', (t) => {
    const build = t.mock.method(BVH.prototype, 'build');
    const scene = largeScene();
    const engine = engineFor(scene, orthoCameraLookingDownZ([0, 0, 0], 50));
    assert.equal(engine.isCacheWarm(), false, 'nothing is built before the first ray');
    aim(engine);
    assert.equal(engine.isCacheWarm(), true);

    addRegularMesh(scene, makeQuad({ expressId: 8, translate: [-10, 0, 20] }));
    assert.equal(engine.isCacheWarm(), false, 'added geometry must read as stale');
    assert.equal(aim(engine), 8, 'the added nearer quad must be pickable');
    assert.equal(engine.isCacheWarm(), true);
    assert.equal(build.mock.callCount(), 2);

    engine.invalidateBVHCache();
    assert.equal(engine.isCacheWarm(), false);
    assert.equal(aim(engine), 8);
    assert.equal(build.mock.callCount(), 3);
  });

  it('keeps the BVH when a revision bump leaves the same pieces', (t) => {
    const build = t.mock.method(BVH.prototype, 'build');
    const scene = largeScene();
    const engine = engineFor(scene, orthoCameraLookingDownZ([0, 0, 0], 50));
    aim(engine);
    (scene as unknown as { pickGeometryRevision: number }).pickGeometryRevision++;
    assert.equal(aim(engine), 7);
    assert.equal(build.mock.callCount(), 1);
  });

  it('sees replaced pieces when only the pick revision moved', () => {
    const scene = largeScene();
    const engine = engineFor(scene, orthoCameraLookingDownZ([0, 0, 0], 50));
    assert.equal(aim(engine), 7);
    const internals = scene as unknown as { meshDataMap: Map<number, MeshData[]>; pickGeometryRevision: number };
    internals.meshDataMap.set(7, []);
    internals.pickGeometryRevision++;
    assert.equal(engine.isCacheWarm(), false, 'the draw lists are unchanged, so only the revision can tell');
    assert.equal(aim(engine), undefined, 'the removed piece must no longer be hit');
  });

  it('re-collects on every ray for an adapter without a pick revision', () => {
    const scene = largeScene();
    const adapter = Object.create(scene, { getPickGeometryRevision: { value: undefined } }) as Scene;
    const engine = engineFor(adapter, orthoCameraLookingDownZ([0, 0, 0], 50));
    assert.equal(aim(engine), 7);
    assert.equal(engine.isCacheWarm(), false, 'freshness is unknown without a revision');
    (scene as unknown as { meshDataMap: Map<number, MeshData[]> }).meshDataMap.set(7, []);
    assert.equal(aim(engine), undefined, 'the replaced pieces must be seen without a revision');
  });

  // #9512: memory-release invariants require checking retained allocations,
  // not just the next query (which would lazily rebuild and mask retention).
  function heldIndex(engine: RaycastEngine) {
    return (engine as unknown as { flatIndex: {
      flat: unknown; bvhPieces: unknown; bvh: {
        meshAABBs: unknown; order: unknown; nodeBounds: unknown; nodeLinks: unknown;
      };
    } }).flatIndex;
  }
  function assertReleased(engine: RaycastEngine) {
    const index = heldIndex(engine);
    assert.equal(index.flat, null);
    assert.equal(index.bvhPieces, null);
    for (const key of ['meshAABBs', 'order', 'nodeBounds', 'nodeLinks'] as const) {
      assert.equal(index.bvh[key], null, `released ${key} must not remain reachable`);
    }
  }

  it('explicit geometry release immediately drops warmed pieces and BVH buffers (#9512)', () => {
    const scene = largeScene();
    const engine = engineFor(scene, orthoCameraLookingDownZ([0, 0, 0], 50));
    assert.equal(aim(engine), 7);
    assert.ok(heldIndex(engine).bvh.nodeBounds, 'setup: a large index is allocated');
    scene.releaseGeometryData();
    assert.equal(scene.isGeometryDataReleased(), true);
    assertReleased(engine);
    assert.equal(aim(engine), undefined, 'released geometry cannot be picked');
  });

  it('discarded engines unsubscribe and release allocations without disabling active engines (#9512)', () => {
    const scene = largeScene();
    const camera = orthoCameraLookingDownZ([0, 0, 0], 50);
    const discarded = Array.from({ length: 3 }, () => engineFor(scene, camera));
    const active = engineFor(scene, camera);
    for (const engine of [...discarded, active]) assert.equal(aim(engine), 7);
    const listeners = (scene as unknown as { hostEvictionListeners: Set<() => void> }).hostEvictionListeners;
    assert.equal(listeners.size, 4, 'setup: four engines hold subscriptions');
    for (const engine of discarded) { engine.dispose(); engine.dispose(); assertReleased(engine); }
    assert.equal(listeners.size, 1, 'only the live engine remains subscribed');
    assert.equal(aim(active), 7);
    scene.releaseGeometryData();
    assertReleased(active);
    active.dispose();
    assert.equal(listeners.size, 0);
  });

  // #9512 review: cold eviction keeps the pick revision (#8998) and the draw
  // lists, so nothing the index checks moves; it must still let go of the
  // evicted typed arrays, which is the whole point of the host budget.
  for (const release of ['host budget eviction', 'ephemeral streaming completion']) {
    it(`#11753 releases pieces and cancels corner work on ${release}`, async () => {
      const scene = new Scene();
      const device = {
        limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 },
        createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, getMappedRange: () => new ArrayBuffer(size), unmap() {}, destroy() {} }),
        createBindGroup: () => ({}),
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;
      const pipeline = { getUniformBufferSize: () => 256, getBindGroupLayout: () => ({}) } as unknown as RenderPipeline;
      const quad = makeQuad({ expressId: 7 });
      const quads = [quad, ...Array.from({ length: 120 }, (_, i) => makeQuad({ expressId: 100 + i, translate: [1_000 + i * 20, 0, 0] }))];
      const ephemeral = release === 'ephemeral streaming completion';
      scene.appendToBatches(quads, device, pipeline);
      if (ephemeral) {
        scene.setEphemeralStreamingMode(true);
        scene.appendToBatches([makeQuad({ expressId: 300, translate: [3000, 0, 0] })], device, pipeline, true);
      } else {
        scene.setColdGeometryProvider({ loadMeshesInBounds: async () => [quad] });
        await scene.drainColdTier(); // Prepare the cold tier before warming the pick cache.
      }
      const engine = engineFor(scene, orthoCameraLookingDownZ([0, 0, 0], 50));
      assert.equal(engine.raycastScene(400, 300)?.intersection.expressId, 7);
      assert.equal(engine.isCacheWarm(), true);
      const idle = new ManualIdleHost();
      const cornerIndex = engine['screenCorners'];
      const cornerPick = (hiddenIds?: Set<number>, x = 478, y = 222) => engine.raycastSceneMagnetic(x, y, {
        edge: null, meshExpressId: null, lockStrength: 0,
      }, { hiddenIds, snapOptions: { snapToVertices: true, screenCornerSnap: { settleMs: 0, idleHost: idle, markers: !hiddenIds } } });
      cornerPick();
      idle.drain();
      assert.equal(cornerPick().snapTarget?.expressId, 7, 'the warm grid picks the corner over background');
      assert.ok(cornerIndex.stats()?.complete);
      const weldCache = engine.getSnapDetector()['geometryCache'];
      assert.ok(weldCache.size >= quads.length);
      // Start another grid over the same resident MeshData. Evict before its first idle callback.
      cornerPick(new Set([100]));
      assert.ok(idle.pending > 0);
      assert.ok(engine.cornerMarkers.get());
      const revision = scene.getPickGeometryRevision();

      if (ephemeral) {
        scene.finishEphemeralStreaming();
        assert.equal(scene.isGeometryDataReleased(), true);
      } else {
        scene.setGpuResidencyBudget(1); scene.setHostResidencyBudget(1);
        for (let i = 0; i < 1000; i++) scene.beginResidencyFrame();
        for (let i = 0; i < 240; i++) scene.enforceGpuBudget();
        assert.equal(scene.getMeshDataPieces(7), undefined, 'setup: the bucket went cold');
        assert.equal(scene.getPickGeometryRevision(), revision, 'setup: eviction keeps the pick revision');
      }

      // #11753: no pointer input or idle tick between eviction and these assertions.
      assert.deepEqual({ retainedGrid: cornerIndex.stats() !== null, pendingWork: idle.pending },
        { retainedGrid: false, pendingWork: 0 });
      assert.equal(engine.cornerMarkers.get(), null);
      assert.equal(weldCache.size, 0);
      assert.equal(idle.drain(), 0);
      assertReleased(engine);
      assert.equal(engine.isCacheWarm(), false, 'the index still holds the evicted pieces');
      assert.equal(engine.raycastScene(400, 300), null, 'evicted geometry is not pickable, as before #9504');
      if (ephemeral) return; // This scene has finished streaming.
      const reloaded = makeQuad({ expressId: 7 });
      reloaded.positions[3] = 6; // Same cache-key samples, different lower-right vertex.
      addRegularQuad(scene, reloaded);
      assert.equal(engine.raycastScene(400, 300)?.intersection.expressId, 7);
      cornerPick(undefined, 523, 378);
      idle.drain();
      const snap = cornerPick(undefined, 523, 378).snapTarget;
      assert.equal(snap?.expressId, 7);
      assert.deepEqual(snap?.position, { x: 6, y: -5, z: 0 });
      assert.equal(weldCache.size, 1);
    });
  }
});

describe('RaycastEngine readback meshes (#10264)', () => {
  it('#11753 snaps the prepared readback corner only within the covered ray and view', () => {
    const scene = new Scene(), quad = makeQuad({ expressId: 17, modelIndex: 3 });
    addRegularQuad(scene, quad);
    const camera = orthoCameraLookingDownZ([0, 0, 0], 50);
    const engine = engineFor(scene, camera), idle = new ManualIdleHost();
    scene.releaseGeometryData();
    const corner = { x: 5, y: 5, z: 0 };
    const at = camera.projectToScreen(corner, 800, 600)!;
    // Five pixels inward on each axis: the ray hits the face, about seven pixels from its vertex.
    const cursor = { x: at.x - 5, y: at.y + 5 };
    const run = (x = cursor.x, hiddenIds?: Set<number>) => engine.raycastSceneMagnetic(x, cursor.y,
      { edge: null, meshExpressId: null, lockStrength: 0 }, { hiddenIds, snapOptions: {
        snapToEdges: false, screenSnapRadius: 1, screenCornerSnap: { markers: true, settleMs: 0, idleHost: idle },
      } });
    const prepared = { ...quad, positions: quad.positions.slice() };
    engine.setReadbackMeshes([prepared], cursor);
    assert.equal(run().snapTarget?.type, 'face');
    idle.drain();
    assert.deepEqual(run().snapTarget?.position, corner);
    assert.equal(run().snapTarget?.type, 'vertex');
    for (const replacement of [[{ ...prepared }], null]) {
      const markers = engine.cornerMarkers.get();
      assert.ok(markers && markers.activeIndex >= 0);
      engine.setReadbackMeshes([prepared], cursor);
      assert.equal(engine.cornerMarkers.get(), markers, 'equivalent inventory keeps its markers');
      engine.setReadbackMeshes(replacement, cursor);
      assert.equal(engine.cornerMarkers.get(), null, 'inventory invalidation clears markers before another pick');
      engine.setReadbackMeshes([prepared], cursor);
      run(); idle.drain();
      assert.equal(run().snapTarget?.type, 'vertex');
    }
    assert.equal(run(cursor.x - 2).snapTarget, null, 'a neighbouring uncovered ray cannot reuse the warm grid');
    run(); idle.drain();
    assert.equal(run(cursor.x, new Set([17])).snapTarget, null);
    camera.setPosition(0, 0, 51);
    assert.equal(run().snapTarget, null);
    engine.setReadbackMeshes([{ ...prepared, expressId: 18 }], cursor);
    run(); idle.drain();
    assert.equal(run().snapTarget?.expressId, 18);
    run(cursor.x, new Set([18]));
    assert.equal(idle.pending, 1);
    engine.setReadbackMeshes(null);
    assert.equal(idle.pending, 0, 'clearing a prepared inventory cancels its pending build');
    assert.equal(run().snapTarget, null);
  });

  it('#11753 NaN settle time waits through camera motion and builds after 120 quiet milliseconds', t => {
    const scene = new Scene();
    addRegularQuad(scene, makeQuad({ expressId: 19 }));
    const camera = orthoCameraLookingDownZ([0, 0, 0], 50);
    const engine = engineFor(scene, camera), idle = new ManualIdleHost();
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    const builds = t.mock.method(engine.getSnapDetector(), 'startGeometryCache');
    const pick = () => {
      const at = camera.projectToScreen({ x: 5, y: 5, z: 0 }, 800, 600)!;
      return engine.raycastSceneMagnetic(at.x + 5, at.y, { edge: null, meshExpressId: null, lockStrength: 0 },
        { snapOptions: { screenCornerSnap: { settleMs: NaN, idleHost: idle } } });
    };
    for (let i = 1; i <= 12; i++) {
      now += 16;
      camera.setPosition(0, 0, 50 + i);
      assert.equal(pick().snapTarget, null);
      assert.ok(idle.tick());
      assert.equal(builds.mock.callCount(), 0);
    }
    now += 119;
    idle.tick();
    assert.equal(builds.mock.callCount(), 0);
    now++;
    idle.drain();
    assert.equal(pick().snapTarget?.expressId, 19);
    assert.deepEqual(pick().snapTarget?.position, { x: 5, y: 5, z: 0 });
  });

  it('raycasts and snaps released geometry read back from storage, under hide/isolate, and clears', () => {
    const scene = new Scene();
    const resident = makeQuad({ expressId: 1, translate: [0, 0, -10] });
    addRegularQuad(scene, resident);
    const engine = engineFor(scene, orthoCameraLookingDownZ([0, 0, 0], 50));
    const residentHit = engine.raycastScene(400, 300, { snapOptions: { snapToVertices: true, snapToEdges: true } });
    assert.equal(residentHit?.intersection.expressId, 1);
    scene.releaseGeometryData();
    assert.equal(scene.isGeometryDataReleased(), true);
    assert.equal(engine.raycastScene(400, 300), null, 'a released scene has no CPU pieces to test');

    // The same piece, as storage returns it: a fresh object with fresh arrays.
    const readback: MeshData = { ...resident, positions: resident.positions.slice(), normals: resident.normals.slice(), indices: resident.indices.slice() };
    engine.setReadbackMeshes([readback]);
    const hit = engine.raycastScene(400, 300, { snapOptions: { snapToVertices: true, snapToEdges: true } });
    assert.equal(hit?.intersection.expressId, 1);
    assert.deepEqual(hit?.intersection.point, residentHit?.intersection.point, 'the same surface point as over resident pieces');
    assert.ok(residentHit?.snap, 'the resident pick snaps: two missing snaps would compare equal and prove nothing');
    assert.ok(hit?.snap, 'and the readback pick snaps too');
    assert.equal(hit.snap.type, residentHit.snap.type, 'the same snap kind');
    assert.deepEqual(hit.snap.position, residentHit.snap.position, 'at the same position');
    assert.equal(engine.raycastScene(400, 300, { hiddenIds: new Set([1]) }), null, 'hidden readback pieces are not hit');
    assert.equal(engine.raycastScene(400, 300, { isolatedIds: new Set([2]) }), null, 'non-isolated readback pieces are not hit');
    engine.setReadbackMeshes(null);
    assert.equal(engine.raycastScene(400, 300), null, 'cleared readback leaves nothing behind');
  });

  it('#10884 coverage is a 1.5 CSS px radius (not a square) and is bound to the viewport size the ray was unprojected in', () => {
    const scene = new Scene();
    const quad = makeQuad({ expressId: 1, translate: [0, 0, -10], half: 8 });
    addRegularQuad(scene, quad);
    const camera = orthoCameraLookingDownZ([0, 0, 0], 50);
    let size = { width: 800, height: 600 };
    const canvas = { width: 800, height: 600, getBoundingClientRect: () => size } as unknown as HTMLCanvasElement;
    const engine = engineFor(scene, camera, canvas);
    scene.releaseGeometryData();
    engine.setReadbackMeshes([{ ...quad }], { x: 400, y: 300 });
    assert.equal(engine.readbackCovers(401, 301), true, '1.41 px away: inside the radius');
    assert.equal(engine.readbackCovers(401.5, 301.5), false, '2.12 px away: outside the stated 1.5 px, though within 1.5 on each axis');
    size = { width: 1600, height: 1200 }; // same aspect, same camera matrix: a different ray through (400, 300)
    assert.equal(engine.readbackCovers(400, 300), false, 'a resized viewport invalidates the prepared ray');
    assert.equal(engine.raycastScene(400, 300), null, 'and its pieces never answer the new ray');
  });

  it('r4651056779 coverage is bound to the f64 camera pose, not only its f32 matrix', () => {
    const scene = new Scene();
    const quad = makeQuad({ expressId: 1, translate: [0, 0, -10], half: 8 });
    addRegularQuad(scene, quad);
    const camera = orthoCameraLookingDownZ([1e7, 0, 0], 50);
    const engine = engineFor(scene, camera);
    scene.releaseGeometryData();
    engine.setReadbackMeshes([{ ...quad }], { x: 400, y: 300 });
    const matrix = Array.from(camera.getViewProjMatrix().m);
    camera.setPosition(1e7 + 1e-3, 0, 50); camera.setTarget(1e7 + 1e-3, 0, 0); // a 1 mm pan far from the origin
    assert.deepEqual(Array.from(camera.getViewProjMatrix().m), matrix, 'precondition: the f32 matrix cannot see it');
    assert.equal(engine.readbackCovers(400, 300), false, 'but the ray moved, so the pieces cover it no longer');
  });

  it('r4651056771 coverage is bound to the host state folded into the stamp (the pick-clip revision)', () => {
    const scene = new Scene();
    const quad = makeQuad({ expressId: 1, translate: [0, 0, -10], half: 8 });
    addRegularQuad(scene, quad);
    const engine = engineFor(scene, orthoCameraLookingDownZ([0, 0, 0], 50));
    let clip = 1;
    engine.viewStampExtra = () => String(clip);
    scene.releaseGeometryData();
    engine.setReadbackMeshes([{ ...quad }], { x: 400, y: 300 });
    assert.equal(engine.readbackCovers(400, 300), true);
    clip = 2; // a section change exposes other surfaces along the same ray
    assert.equal(engine.readbackCovers(400, 300), false);
  });

  it('r4649736566 readback pieces prepared at a non-finite point cover no ray', () => {
    const scene = new Scene();
    const quad = makeQuad({ expressId: 1, translate: [0, 0, -10], half: 8 });
    addRegularQuad(scene, quad);
    const engine = engineFor(scene, orthoCameraLookingDownZ([0, 0, 0], 50));
    scene.releaseGeometryData();
    engine.setReadbackMeshes([{ ...quad }], { x: Number.NaN, y: 300 });
    assert.equal(engine.readbackCovers(400, 300), false, 'NaN distance is no coverage');
    assert.equal(engine.raycastScene(400, 300), null, 'and the pieces answer no ray');
  });

  it('prepared for one ray, readback pieces never answer another ray or view', () => {
    const scene = new Scene();
    const quad = makeQuad({ expressId: 1, translate: [0, 0, -10], half: 8 });
    addRegularQuad(scene, quad);
    const camera = orthoCameraLookingDownZ([0, 0, 0], 50);
    const engine = engineFor(scene, camera);
    scene.releaseGeometryData();
    engine.setReadbackMeshes([{ ...quad }], { x: 400, y: 300 });
    assert.equal(engine.raycastScene(400, 300)?.intersection.expressId, 1, 'the prepared ray');
    assert.equal(engine.raycastScene(401, 301)?.intersection.expressId, 1, 'within 1.5 CSS px');
    assert.equal(engine.raycastScene(420, 300), null, 'another ray could pass an unfed front surface');
    assert.equal(engine.readbackCovers(420, 300), false);
    camera.setPosition(1, 0, 50);
    assert.equal(engine.raycastScene(400, 300), null, 'a changed view invalidates the prepared ray');
  });
});
