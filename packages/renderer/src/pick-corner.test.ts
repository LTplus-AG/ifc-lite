/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tests for `Renderer.pickCorner(x, y)` (#16138):
 * strict visible sharp corner picking, independent lazy pipeline (Point 7 & 11),
 * complete CPU coverage rejection for GPU-tessellated/released/cold/snapshot
 * pieces (Point 2), distance-independent rounding-error occlusion at 3,000 m
 * (Point 3), off-canvas exclusion (Point 4), dynamic instanced template lookup
 * on unhide and shard append (Point 5), 25-degree rule + smooth cylinder rim
 * handling (Point 6), AbortError on state change (cold and warm), and
 * concurrent same-view coalescing.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import { Renderer, RaycastEngine } from './index.js';
import type { RenderPipeline } from './pipeline.js';
import type { Scene } from './scene.js';
import type { IdleHost, IdleSlice } from './snap-idle-host.js';
import type { BatchedMesh } from './types.js';

(globalThis as Record<string, unknown>).GPUBufferUsage ??= {
  MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16,
  VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512,
};

type V3 = [number, number, number];

function boxMesh(
  expressId: number,
  min: V3,
  max: V3,
  color: [number, number, number, number] = [0.7, 0.7, 0.7, 1],
  origin?: V3,
): MeshData {
  const positions = new Float32Array(24);
  for (let i = 0; i < 8; i++) {
    positions[i * 3] = i & 1 ? max[0] : min[0];
    positions[i * 3 + 1] = i & 2 ? max[1] : min[1];
    positions[i * 3 + 2] = i & 4 ? max[2] : min[2];
  }
  const indices = new Uint32Array([
    0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4,
    2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5,
  ]);
  return { expressId, modelIndex: 0, positions, normals: new Float32Array(24), indices, color, ...(origin ? { origin } : {}) };
}

function cylinderMesh(
  expressId: number,
  segments: number,
  radius: number,
  height: number,
  smoothSideNormals: boolean,
): MeshData {
  const pos: number[] = [];
  const norm: number[] = [];
  const idx: number[] = [];
  const pushV = (x: number, y: number, z: number, nx: number, ny: number, nz: number): number => {
    const id = pos.length / 3;
    pos.push(x, y, z);
    norm.push(nx, ny, nz);
    return id;
  };
  const topCenter = pushV(0, height, 0, 0, 1, 0);
  const botCenter = pushV(0, 0, 0, 0, -1, 0);
  const topCap: number[] = [];
  const botCap: number[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const cx = Math.cos(a) * radius, cz = Math.sin(a) * radius;
    topCap.push(pushV(cx, height, cz, 0, 1, 0));
    botCap.push(pushV(cx, 0, cz, 0, -1, 0));
  }
  for (let i = 0; i < segments; i++) {
    const next = (i + 1) % segments;
    idx.push(topCenter, topCap[next]!, topCap[i]!);
    idx.push(botCenter, botCap[i]!, botCap[next]!);
  }
  for (let i = 0; i < segments; i++) {
    const next = (i + 1) % segments;
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = (next / segments) * Math.PI * 2;
    const mid = ((i + 0.5) / segments) * Math.PI * 2;
    const x0 = Math.cos(a0) * radius, z0 = Math.sin(a0) * radius;
    const x1 = Math.cos(a1) * radius, z1 = Math.sin(a1) * radius;
    const nx0 = smoothSideNormals ? Math.cos(a0) : Math.cos(mid);
    const nz0 = smoothSideNormals ? Math.sin(a0) : Math.sin(mid);
    const nx1 = smoothSideNormals ? Math.cos(a1) : Math.cos(mid);
    const nz1 = smoothSideNormals ? Math.sin(a1) : Math.sin(mid);
    const t0 = pushV(x0, height, z0, nx0, 0, nz0);
    const t1 = pushV(x1, height, z1, nx1, 0, nz1);
    const b0 = pushV(x0, 0, z0, nx0, 0, nz0);
    const b1 = pushV(x1, 0, z1, nx1, 0, nz1);
    idx.push(t0, t1, b0, t1, b1, b0);
  }
  return {
    expressId,
    modelIndex: 0,
    positions: new Float32Array(pos),
    normals: new Float32Array(norm),
    indices: new Uint32Array(idx),
    color: [0.6, 0.6, 0.7, 1],
  };
}

/** Gable roof with 2% slope on each side (2.29 deg ridge angle) closed by flat gable walls. */
function twoPercentRoofMesh(expressId: number): MeshData {
  // Ridge along z in [0, 4] at x = 0, y = 2.02; eaves at x = ±1, y = 2.00; base at y = 0.
  const pts: V3[] = [
    [-1, 2.0, 0], [0, 2.02, 0], [1, 2.0, 0], [-1, 0, 0], [1, 0, 0],
    [-1, 2.0, 4], [0, 2.02, 4], [1, 2.0, 4], [-1, 0, 4], [1, 0, 4],
  ];
  const positions = new Float32Array(pts.flat());
  const indices = new Uint32Array([
    // Roof slopes
    0, 1, 5, 1, 6, 5,
    1, 2, 6, 2, 7, 6,
    // Front gable (z = 0)
    3, 0, 1, 3, 1, 4, 4, 1, 2,
    // Back gable (z = 4)
    8, 6, 5, 8, 9, 6, 9, 7, 6,
    // Side walls + bottom
    3, 5, 0, 3, 8, 5,
    4, 2, 7, 4, 7, 9,
    3, 4, 8, 4, 9, 8,
  ]);
  return { expressId, modelIndex: 0, positions, normals: new Float32Array(positions.length), indices, color: [0.7, 0.5, 0.5, 1] };
}

function instancedBoxShard(entityId: number, tx: number, ty = 0, tz = 0): DecodedInstancedShard {
  const box = boxMesh(entityId, [0, 0, 0], [2, 2, 2]);
  return {
    templates: [{ positions: box.positions, normals: box.normals, indices: box.indices, origin: [0, 0, 0] }],
    instances: [{
      templateIndex: 0,
      entityId,
      color: [0.4, 0.6, 0.8, 1],
      transform: new Float32Array([1, 0, 0, tx, 0, 1, 0, ty, 0, 0, 1, tz, 0, 0, 0, 1]),
    }],
    carriesItemIds: false,
  };
}

function createHarness(width = 800, height = 600) {
  let rectW = width, rectH = height;
  const canvas = {
    width,
    height,
    getBoundingClientRect: () => ({ width: rectW, height: rectH }),
  } as unknown as HTMLCanvasElement;
  const renderer = new Renderer(canvas);
  const device = {
    limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28, minUniformBufferOffsetAlignment: 256 },
    createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, destroy() {} }),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    queue: { writeBuffer() {}, submit() {} },
  } as unknown as GPUDevice;
  const pipeline = {
    getUniformBufferSize: () => 256,
    getBindGroupLayout: () => ({}),
    setEntityColorTableBuffer() {},
  } as unknown as RenderPipeline;

  const internal = renderer as unknown as {
    device: { isInitialized(): boolean; getDevice(): GPUDevice };
    pipeline: RenderPipeline | null;
    scene: Scene;
    ready: boolean;
    _markerVisibility: { changed(version: number, h: ReadonlySet<number> | null | undefined, i: ReadonlySet<number> | null | undefined, transient: boolean): boolean };
    _visibilityEpochs: { update(h: ReadonlySet<number> | null | undefined, i: ReadonlySet<number> | null | undefined): number };
    _pickClipRevision: { revision: number };
    _activePickSection: { normal: V3; distance: number; flipped: boolean } | null;
  };
  internal.device = { isInitialized: () => true, getDevice: () => device };
  internal.pipeline = pipeline;
  internal.ready = true;

  renderer.getCamera().setAspect(width / height);
  renderer.getCamera().setPosition(0, 0, 12);
  renderer.getCamera().setTarget(0, 0, 0);

  return {
    renderer,
    scene: internal.scene,
    device,
    pipeline,
    internal,
    setCanvasCssSize: (w: number, h: number) => { rectW = w; rectH = h; },
    setVisibility: (hidden?: ReadonlySet<number>, isolated?: ReadonlySet<number> | null) => {
      const v = internal._visibilityEpochs.update(hidden ?? null, isolated ?? null);
      internal._markerVisibility.changed(v, hidden ?? null, isolated ?? null, false);
    },
  };
}

function createManualIdleHost(): { host: IdleHost; flushAll(): void } {
  const queue = new Map<number, (slice: IdleSlice) => void>();
  let nextId = 1;
  const host: IdleHost = {
    request(cb) {
      const id = nextId++;
      queue.set(id, cb);
      return id;
    },
    cancel(h) { queue.delete(h as number); },
  };
  return {
    host,
    flushAll() {
      let guard = 0;
      while (queue.size > 0 && guard++ < 200) {
        const entries = Array.from(queue.entries());
        queue.clear();
        for (const [, cb] of entries) {
          cb({ timeRemaining: () => 50, didTimeout: false });
        }
      }
    },
  };
}

describe('Renderer.pickCorner (#16138)', () => {
  it('picks a visible sharp corner within 10 CSS px and returns null in empty space', async () => {
    const h = createHarness();
    h.renderer.loadGeometry([boxMesh(10, [-2, -2, 0], [2, 2, 2])]);
    const screen = h.renderer.getCamera().projectToScreen({ x: 2, y: 2, z: 2 }, 800, 600)!;

    const hit = await h.renderer.pickCorner(screen.x + 3, screen.y - 2);
    assert.ok(hit !== null);
    assert.equal(hit.expressId, 10);
    assert.ok(Math.hypot(hit.position.x - 2, hit.position.y - 2, hit.position.z - 2) < 1e-4);
    assert.ok(hit.distancePx <= 10);

    const miss = await h.renderer.pickCorner(10, 10);
    assert.equal(miss, null);
  });

  it('rejects with Error (never null or candidate) when pieces lack CPU triangles in memory (Point 2)', async () => {
    // 2a. GPU-tessellated occluder in front of a visible box corner.
    const hGpu = createHarness();
    hGpu.renderer.loadGeometry([boxMesh(1, [-2, -2, 0], [2, 2, 2])]);
    hGpu.scene.addGpuTessellatedBatch({
      expressIds: [99],
      modelIndices: [0],
      indexCount: 6,
      color: [0.5, 0.5, 0.5, 1],
      bounds: { min: [-3, -3, 3], max: [3, 3, 4] },
    } as unknown as BatchedMesh);
    const corner = hGpu.renderer.getCamera().projectToScreen({ x: 2, y: 2, z: 2 }, 800, 600)!;
    await assert.rejects(() => hGpu.renderer.pickCorner(corner.x, corner.y), /GPU-tessellated/);

    // 2b. Released flat geometry without readback, and with point-scoped readback (1.5 px < 10 px circle).
    const hRel = createHarness();
    const box = boxMesh(1, [-2, -2, 0], [2, 2, 2]);
    hRel.renderer.loadGeometry([box]);
    hRel.scene.releaseGeometryData();
    await assert.rejects(() => hRel.renderer.pickCorner(corner.x, corner.y), /CPU triangles/);

    hRel.renderer.setReadbackRaycastMeshes([box], { x: corner.x, y: corner.y });
    await assert.rejects(() => hRel.renderer.pickCorner(corner.x, corner.y), /CPU triangles/);

    // Full-scene readback (no `at`) restores complete CPU coverage.
    hRel.renderer.setReadbackRaycastMeshes([box]);
    const recovered = await hRel.renderer.pickCorner(corner.x, corner.y);
    assert.ok(recovered !== null && recovered.expressId === 1);

    // 2c. Released instanced geometry in the search area.
    const hInst = createHarness();
    hInst.scene.addInstancedShard(hInst.device, instancedBoxShard(50, -1, -1, 0), 0);
    hInst.scene.releaseInstancedCpuGeometry();
    const instCorner = hInst.renderer.getCamera().projectToScreen({ x: 1, y: 1, z: 2 }, 800, 600)!;
    await assert.rejects(() => hInst.renderer.pickCorner(instCorner.x, instCorner.y), /instanced/);

    // 2d. Cold bucket in the search area.
    const hCold = createHarness();
    hCold.renderer.loadGeometry([boxMesh(1, [-2, -2, 0], [2, 2, 2])]);
    const bucketKey = Array.from(hCold.scene.buckets.keys())[0]!;
    hCold.scene.coldBuckets.add(bucketKey);
    await assert.rejects(() => hCold.renderer.pickCorner(corner.x, corner.y), /cold-evicted/);
  });

  it('uses rounding-error occlusion tolerance independent of camera distance at 3,000 m (Point 3)', async () => {
    const h = createHarness(800, 600);
    const cam = h.renderer.getCamera();
    cam.setProjectionMode('orthographic');
    cam.setOrthoSize(5);
    cam.setPosition(0, 0, 3000);
    cam.setTarget(0, 0, 0);

    const box = boxMesh(10, [-4, -2, 0], [0, 2, 2]);
    // 2 mm thin panel 1 mm in front of the box's z=2 face, covering the corner at (0, 2, 2).
    const thinPanel = boxMesh(20, [-1, 1, 2.001], [1, 3, 2.002]);
    h.renderer.loadGeometry([box, thinPanel]);

    const cornerScreen = cam.projectToScreen({ x: 0, y: 2, z: 2 }, 800, 600)!;
    const occluded = await h.renderer.pickCorner(cornerScreen.x, cornerScreen.y);
    assert.ok(occluded === null || occluded.expressId !== 10, '1 mm gap at 3,000 m must occlude the corner behind the 2 mm panel');

    // Without the panel, the same corner at 3,000 m is visible and picked.
    const hClear = createHarness(800, 600);
    const cam2 = hClear.renderer.getCamera();
    cam2.setProjectionMode('orthographic');
    cam2.setOrthoSize(5);
    cam2.setPosition(0, 0, 3000);
    cam2.setTarget(0, 0, 0);
    hClear.renderer.loadGeometry([box]);
    const clearHit = await hClear.renderer.pickCorner(cornerScreen.x, cornerScreen.y);
    assert.ok(clearHit !== null && clearHit.expressId === 10);
  });

  it('never picks corners projecting outside the canvas (Point 4)', async () => {
    const h = createHarness(800, 600);
    const cam = h.renderer.getCamera();
    cam.setProjectionMode('orthographic');
    cam.setOrthoSize(5);
    cam.setPosition(0, 0, 20);
    cam.setTarget(0, 0, 0);
    // At aspect = 800/600 = 4/3, orthoHalfW = 20/3 = 6.6667; x = 6.7333 projects to ~804 px.
    const offX = (804 / 800 * 2 - 1) * (5 * 800 / 600);
    h.renderer.loadGeometry([boxMesh(1, [offX, -1, 0], [offX + 2, 1, 2])]);
    const projected = cam.projectToScreen({ x: offX, y: 1, z: 2 }, 800, 600)!;
    assert.ok(projected.x > 800 && projected.x < 808);

    const hit = await h.renderer.pickCorner(798, projected.y);
    assert.equal(hit, null);
  });

  it('looks up newly built instance templates after unhiding and after appending a shard (Point 5)', async () => {
    const h = createHarness();
    h.scene.addInstancedShard(h.device, instancedBoxShard(100, -4, -1, 0), 0);
    h.scene.addInstancedShard(h.device, instancedBoxShard(200, 2, -1, 0), 0);
    // Hide entity 200 during the first pick so its template is not built yet.
    h.setVisibility(new Set([200]), null);
    const c1 = h.renderer.getCamera().projectToScreen({ x: -2, y: 1, z: 2 }, 800, 600)!;
    const hit1 = await h.renderer.pickCorner(c1.x, c1.y);
    assert.ok(hit1 !== null && hit1.expressId === 100);

    // Unhide entity 200 — pickCorner must discover its newly built template.
    h.setVisibility(new Set(), null);
    const c2 = h.renderer.getCamera().projectToScreen({ x: 4, y: 1, z: 2 }, 800, 600)!;
    const hit2 = await h.renderer.pickCorner(c2.x, c2.y);
    assert.ok(hit2 !== null && hit2.expressId === 200);

    // Append a brand-new shard after picking — pickCorner must discover its template too.
    h.scene.addInstancedShard(h.device, instancedBoxShard(300, -1, 2, 0), 0);
    const c3 = h.renderer.getCamera().projectToScreen({ x: 1, y: 4, z: 2 }, 800, 600)!;
    const hit3 = await h.renderer.pickCorner(c3.x, c3.y);
    assert.ok(hit3 !== null && hit3.expressId === 300);
  });

  it('applies the 25-degree rule and excludes smooth-shaded cylinder rims (Point 6)', async () => {
    // 6a. Smooth-shaded 12- and 14-segment cylinders: rim is NOT a corner.
    for (const segs of [12, 14]) {
      const h = createHarness();
      h.renderer.getCamera().setPosition(0, 6, 10);
      h.renderer.getCamera().setTarget(0, 1, 0);
      h.renderer.loadGeometry([cylinderMesh(1, segs, 2, 2, true)]);
      const rim = h.renderer.getCamera().projectToScreen({ x: 2, y: 2, z: 0 }, 800, 600)!;
      assert.equal(await h.renderer.pickCorner(rim.x, rim.y), null, `smooth ${segs}-seg cylinder rim must not count`);
    }

    // 6b. Flat-shaded 14-segment prism (25.7 deg > 25 deg): counts as corners.
    {
      const h = createHarness();
      h.renderer.getCamera().setPosition(0, 6, 10);
      h.renderer.getCamera().setTarget(0, 1, 0);
      h.renderer.loadGeometry([cylinderMesh(2, 14, 2, 2, false)]);
      const rim = h.renderer.getCamera().projectToScreen({ x: 2, y: 2, z: 0 }, 800, 600)!;
      const hit = await h.renderer.pickCorner(rim.x, rim.y);
      assert.ok(hit !== null && hit.expressId === 2, 'flat 14-sided prism rim must count');
    }

    // 6c. Flat-shaded 15-segment prism (24 deg < 25 deg): does NOT count.
    {
      const h = createHarness();
      h.renderer.getCamera().setPosition(0, 6, 10);
      h.renderer.getCamera().setTarget(0, 1, 0);
      h.renderer.loadGeometry([cylinderMesh(3, 15, 2, 2, false)]);
      const rim = h.renderer.getCamera().projectToScreen({ x: 2, y: 2, z: 0 }, 800, 600)!;
      assert.equal(await h.renderer.pickCorner(rim.x, rim.y), null, 'flat 15-sided prism rim must not count');
    }

    // 6d. 2% roof ridge (2.29 deg): ridge vertex does NOT count.
    {
      const h = createHarness();
      h.renderer.getCamera().setPosition(0, 3, -8);
      h.renderer.getCamera().setTarget(0, 2, 0);
      h.renderer.loadGeometry([twoPercentRoofMesh(4)]);
      const ridge = h.renderer.getCamera().projectToScreen({ x: 0, y: 2.02, z: 0 }, 800, 600)!;
      assert.equal(await h.renderer.pickCorner(ridge.x, ridge.y), null, '2% roof ridge must not count');
    }
  });

  it('rejects with AbortError when state changes during wait (cold and warm) and coalesces concurrent same-view picks', async () => {
    const h = createHarness();
    h.renderer.loadGeometry([boxMesh(10, [-2, -2, 0], [2, 2, 2])]);
    const cA = h.renderer.getCamera().projectToScreen({ x: 2, y: 2, z: 2 }, 800, 600)!;
    const cB = h.renderer.getCamera().projectToScreen({ x: -2, y: -2, z: 2 }, 800, 600)!;

    // Concurrent same-view picks coalesce without cancelling each other.
    const [rA, rB] = await Promise.all([
      h.renderer.pickCorner(cA.x, cA.y),
      h.renderer.pickCorner(cB.x, cB.y),
    ]);
    assert.ok(rA !== null && Math.abs(rA.position.x - 2) < 1e-4);
    assert.ok(rB !== null && Math.abs(rB.position.x + 2) < 1e-4);

    // Warm index still aborts if camera moves right after calling pickCorner.
    const warmPending = h.renderer.pickCorner(cA.x, cA.y);
    h.renderer.getCamera().setPosition(25, 25, 25);
    await assert.rejects(() => warmPending, (e: unknown) => e instanceof Error && e.name === 'AbortError');

    // Cold build aborts on canvas resize, section change, visibility change, and geometry change.
    const hAbort = createHarness();
    hAbort.renderer.loadGeometry([boxMesh(10, [-2, -2, 0], [2, 2, 2])]);
    const pResize = hAbort.renderer.pickCorner(400, 300);
    hAbort.setCanvasCssSize(640, 480);
    await assert.rejects(() => pResize, (e: unknown) => e instanceof Error && e.name === 'AbortError');

    const pVis = hAbort.renderer.pickCorner(400, 300);
    hAbort.setVisibility(new Set([10]), null);
    await assert.rejects(() => pVis, (e: unknown) => e instanceof Error && e.name === 'AbortError');

    const pSec = hAbort.renderer.pickCorner(400, 300);
    hAbort.internal._activePickSection = { normal: [0, 0, 1], distance: 1, flipped: false };
    hAbort.internal._pickClipRevision.revision++;
    await assert.rejects(() => pSec, (e: unknown) => e instanceof Error && e.name === 'AbortError');

    const pGeom = hAbort.renderer.pickCorner(400, 300);
    hAbort.renderer.loadGeometry([boxMesh(11, [3, -2, 0], [5, 2, 2])]);
    await assert.rejects(() => pGeom, (e: unknown) => e instanceof Error && e.name === 'AbortError');
  });

  it('keeps magnetic instanced snapping independent and leaves RaycastEngine with zero new members or upfront work (Points 7 & 11)', async () => {
    // Point 11: no new callable member on exported RaycastEngine.
    const protoNames = Object.getOwnPropertyNames(RaycastEngine.prototype);
    assert.ok(!protoNames.some((n) => n.toLowerCase().includes('corner')), `RaycastEngine.prototype must not gain corner-pick methods: ${protoNames.join(', ')}`);

    // Zero upfront work before first pickCorner: only RaycastEngine's own eviction listener is registered.
    const h = createHarness();
    const listenersBefore = (h.scene as unknown as { hostEvictionListeners: Set<unknown> }).hostEvictionListeners.size;
    h.scene.addInstancedShard(h.device, instancedBoxShard(77, -1, -1, 0), 0);
    assert.equal((h.scene as unknown as { hostEvictionListeners: Set<unknown> }).hostEvictionListeners.size, listenersBefore);

    // Point 7: ordinary instanced magnetic snapping works identically before and after pickCorner.
    const manual = createManualIdleHost();
    const target = h.renderer.getCamera().projectToScreen({ x: 1, y: 1, z: 2 }, 800, 600)!;
    const snapOpts = { snapOptions: { screenCornerSnap: { idleHost: manual.host, settleMs: 0, cornerRadiusPx: 10 } } };
    const noLock = { edge: null, meshExpressId: null, lockStrength: 0 };
    h.renderer.raycastSceneMagnetic(target.x, target.y, noLock, snapOpts);
    manual.flushAll();
    const magBefore = h.renderer.raycastSceneMagnetic(target.x, target.y, noLock, snapOpts);
    assert.ok(magBefore.snapTarget !== null && magBefore.snapTarget.expressId === 77);

    const strictHit = await h.renderer.pickCorner(target.x, target.y);
    assert.ok(strictHit !== null && strictHit.expressId === 77);

    const magAfter = h.renderer.raycastSceneMagnetic(target.x, target.y, noLock, snapOpts);
    assert.ok(magAfter.snapTarget !== null && magAfter.snapTarget.expressId === 77);
  });
});
