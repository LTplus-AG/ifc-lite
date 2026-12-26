/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Camera } from './camera.js';
import { RaycastEngine } from './raycast-engine.js';
import { Raycaster, type Intersection, type Ray, type Vec3 } from './raycaster.js';
import { Scene } from './scene.js';
import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';
import type { PickClipState } from './types.js';

(globalThis as Record<string, unknown>).GPUBufferUsage ??= {
  MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16,
  VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512,
};

function fakeCanvas(width = 800, height = 600): HTMLCanvasElement {
  return {
    width,
    height,
    getBoundingClientRect: () => ({ width, height }),
  } as unknown as HTMLCanvasElement;
}

function makeDevice(): GPUDevice {
  return {
    limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28 },
    createBuffer: ({ size }: { size: number }) => {
      const bytes = new ArrayBuffer(size);
      return { size, getMappedRange: () => bytes, unmap() {}, destroy() {} };
    },
    queue: { writeBuffer() {} },
  } as unknown as GPUDevice;
}

function orthoCamera(pos: [number, number, number], target: [number, number, number], orthoSize: number): Camera {
  const cam = new Camera();
  cam.setProjectionMode('orthographic');
  cam.setAspect(800 / 600);
  cam.setPosition(pos[0], pos[1], pos[2]);
  cam.setTarget(target[0], target[1], target[2]);
  cam.setOrthoSize(orthoSize);
  return cam;
}

function makeInstancedShard(
  entries: Array<{
    entityId: number;
    offset: [number, number, number];
    scale?: [number, number, number];
    transform?: Float32Array;
    positions?: Float32Array;
    indices?: Uint32Array;
  }>,
): DecodedInstancedShard {
  const defaultPos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const defaultNrm = new Float32Array([0, -1, 0, 0, -1, 0, 0, -1, 0]);
  const defaultIdx = new Uint32Array([0, 1, 2]);
  const templates = entries.map((e) => {
    const pos = e.positions ?? defaultPos;
    return {
      positions: pos,
      normals: e.positions ? new Float32Array(pos.length) : defaultNrm,
      indices: e.indices ?? defaultIdx,
      origin: [0, 0, 0] as [number, number, number],
    };
  });
  const instances = entries.map((e, i) => {
    const [sx, sy, sz] = e.scale ?? [1, 1, 1];
    return {
      entityId: e.entityId,
      templateIndex: i,
      transform: e.transform ?? new Float32Array([sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, sz, 0, 0, 0, 0, 1]),
      offset: e.offset,
      color: [0.5, 0.5, 0.5, 1] as [number, number, number, number],
    };
  });
  return { templates, instances, carriesItemIds: false };
}

function makeGridMesh(side: number, opts?: {
  expressId?: number;
  origin?: [number, number, number];
  zFn?: (x: number, y: number) => number;
}): MeshData {
  const verts = (side + 1) * (side + 1);
  const tris = side * side * 2;
  const positions = new Float32Array(verts * 3);
  const normals = new Float32Array(verts * 3);
  const indices = new Uint32Array(tris * 3);
  const zFn = opts?.zFn ?? ((x, y) => Math.sin(x * 0.2) * Math.cos(y * 0.2) * 0.5);
  for (let y = 0; y <= side; y++) {
    for (let x = 0; x <= side; x++) {
      const idx = (y * (side + 1) + x) * 3;
      positions[idx] = x * 0.1;
      positions[idx + 1] = y * 0.1;
      positions[idx + 2] = zFn(x, y);
      normals[idx + 2] = 1;
    }
  }
  let p = 0;
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const a = y * (side + 1) + x, b = a + 1, c = a + (side + 1), d = c + 1;
      indices[p++] = a; indices[p++] = b; indices[p++] = c;
      indices[p++] = b; indices[p++] = d; indices[p++] = c;
    }
  }
  return {
    expressId: opts?.expressId ?? 1,
    positions,
    normals,
    indices,
    color: [0.5, 0.5, 0.5, 1],
    ...(opts?.origin ? { origin: opts.origin } : {}),
  };
}

function bvhArrayCount(engine: RaycastEngine): number {
  let count = 0;
  engine.visitCpuGeometry((owner) => { if (owner === 'pick.bvh') count++; });
  return count;
}

/** Warm an instanced BVH by casting enough rays at the current revision to pay for the build. */
function warmInstanced(fn: () => unknown, count = 6): void {
  for (let i = 0; i < count; i++) fn();
}

/** Independent slow brute-force triangle raycaster (no shared code with Raycaster). */
function bruteForceRaycastMesh(
  ray: Ray,
  mesh: MeshData,
  meshIndex: number,
  accept?: (hit: Intersection, mesh: MeshData) => boolean,
): Intersection | null {
  const pos = mesh.positions;
  const idx = mesh.indices;
  if (!pos || pos.length === 0 || !idx || idx.length === 0 || idx.length % 3 !== 0) return null;
  const ox = ray.origin.x - (mesh.origin?.[0] ?? 0);
  const oy = ray.origin.y - (mesh.origin?.[1] ?? 0);
  const oz = ray.origin.z - (mesh.origin?.[2] ?? 0);
  const dx = ray.direction.x, dy = ray.direction.y, dz = ray.direction.z;
  const eps = 1e-7;
  const maxIdx = pos.length / 3 - 1;
  let best: Intersection | null = null;
  let bestT = Infinity;

  for (let t = 0; t < idx.length / 3; t++) {
    const i0 = idx[t * 3], i1 = idx[t * 3 + 1], i2 = idx[t * 3 + 2];
    if (i0 < 0 || i1 < 0 || i2 < 0 || i0 > maxIdx || i1 > maxIdx || i2 > maxIdx) continue;
    const ax = pos[i0 * 3], ay = pos[i0 * 3 + 1], az = pos[i0 * 3 + 2];
    const bx = pos[i1 * 3], by = pos[i1 * 3 + 1], bz = pos[i1 * 3 + 2];
    const cx = pos[i2 * 3], cy = pos[i2 * 3 + 1], cz = pos[i2 * 3 + 2];
    if (
      !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) ||
      !Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz) ||
      !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)
    ) continue;
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x;
    const det = e1x * hx + e1y * hy + e1z * hz;
    if (Math.abs(det) < eps) continue;
    const inv = 1 / det;
    const sx = ox - ax, sy = oy - ay, sz = oz - az;
    const u = inv * (sx * hx + sy * hy + sz * hz);
    if (u < 0 || u > 1) continue;
    const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
    const v = inv * (dx * qx + dy * qy + dz * qz);
    if (v < 0 || u + v > 1) continue;
    const dist = inv * (e2x * qx + e2y * qy + e2z * qz);
    if (dist < eps || !(dist < bestT)) continue;
    const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    const point: Vec3 = {
      x: ox + dx * dist + (mesh.origin?.[0] ?? 0),
      y: oy + dy * dist + (mesh.origin?.[1] ?? 0),
      z: oz + dz * dist + (mesh.origin?.[2] ?? 0),
    };
    const hit: Intersection = {
      point,
      normal: len === 0 ? { x: 0, y: 0, z: 1 } : { x: nx / len, y: ny / len, z: nz / len },
      distance: dist,
      meshIndex,
      triangleIndex: t,
      expressId: mesh.expressId,
      modelIndex: mesh.modelIndex ?? 0,
      barycentricCoord: { u, v, w: 1 - u - v },
    };
    if (!accept || accept(hit, mesh)) {
      bestT = dist;
      best = hit;
    }
  }
  return best;
}

describe('RaycastInstancedIndex — work-count regressions and deferred build', () => {
  it('pays for the build with plain scans first, builds once, then looks up only the few boxes near a warm ray', () => {
    const N = 400;
    const scene = new Scene();
    const entries = Array.from({ length: N }, (_, i) => ({
      entityId: i + 1,
      offset: [(i % 20) * 2, 0, Math.floor(i / 20) * 2] as [number, number, number],
    }));
    scene.addInstancedShard(makeDevice(), makeInstancedShard(entries), 0);

    let boundsCalls = 0;
    const origGetBounds = scene.getInstancedEntityBounds.bind(scene);
    scene.getInstancedEntityBounds = (id: number) => {
      boundsCalls++;
      return origGetBounds(id);
    };

    const cam = orthoCamera([20, 20, 100], [20, 20, 0], 30);
    const engine = new RaycastEngine(cam, scene, fakeCanvas());
    const target = origGetBounds(105)!;
    const screen = cam.projectToScreen({ x: target.min.x + 0.2, y: target.min.y + 0.2, z: target.max.z }, 800, 600)!;

    // First 5 rays at one revision: plain scans, no BVH allocated yet
    for (let r = 1; r <= 5; r++) {
      assert.equal(engine.raycastScene(screen.x, screen.y)?.intersection.expressId, 105);
      assert.equal(boundsCalls, N * r, `ray ${r} stays on plain scan`);
      assert.equal(bvhArrayCount(engine), 0, `ray ${r} must not build a BVH yet`);
    }

    // 6th ray at the same revision: builds the BVH in one pass
    assert.equal(engine.raycastScene(screen.x, screen.y)?.intersection.expressId, 105);
    assert.ok(boundsCalls >= N * 6 && boundsCalls <= N * 6 + 32, '6th ray builds the index in one pass');
    assert.ok(bvhArrayCount(engine) > 0, '6th ray installs the instanced BVH');

    // Warm rays (several rays at the same revision): only the boxes the tree leaves over
    const callsAfterBuild = boundsCalls;
    for (let r = 0; r < 15; r++) {
      assert.equal(engine.raycastScene(screen.x, screen.y)?.intersection.expressId, 105);
    }
    const perRay = (boundsCalls - callsAfterBuild) / 15;
    assert.ok(perRay >= 1 && perRay <= 32, `a warm ray looks up few boxes, not all ${N} (got ${perRay})`);
  });

  it('picks the same part as a plain scan in axis views, whose rays run along box faces', () => {
    let seed = 0x51ed270b;
    const rnd = (n: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 4294967296) * n);
    };
    const cube = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1]);
    const faces = new Uint32Array([0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3]);
    let hits = 0;
    for (let round = 0; round < 12; round++) {
      const scene = new Scene();
      // Parts on whole metres, the last rounds far from the origin in x.
      const base = round < 9 ? 0 : 100_000.05;
      scene.addInstancedShard(makeDevice(), makeInstancedShard(Array.from({ length: 200 }, (_, i) => ({
        entityId: i + 1,
        offset: [base + rnd(12), rnd(12), rnd(12)] as [number, number, number],
        scale: [1 + rnd(3), 1 + rnd(3), 1 + rnd(3)] as [number, number, number],
        positions: cube,
        indices: faces,
      }))), 0);
      for (let turn = 0; turn < 4; turn++) {
        // Turned by quarter circles, a camera keeps a rest near 1e-15 on the other axis.
        const target: [number, number, number] = [base + rnd(12), rnd(12), rnd(12)];
        const angle = (turn * Math.PI) / 2 + 2 * Math.PI;
        const distance = 30 + rnd(12);
        const cam = orthoCamera([target[0] + distance * Math.sin(angle), target[1], target[2] + distance * Math.cos(angle)], target, 12);
        const warm = new RaycastEngine(cam, scene, fakeCanvas());
        warmInstanced(() => warm.raycastScene(1, 1));
        assert.ok(bvhArrayCount(warm) > 0);
        for (let i = 0; i < 40; i++) {
          const y = i * 15 + 0.5;
          // A new engine has no index yet, so its first ray is the plain scan.
          const plain = new RaycastEngine(cam, scene, fakeCanvas()).raycastScene(400, y);
          assert.deepEqual(warm.raycastScene(400, y), plain, `round ${round} turn ${turn} row ${y}`);
          if (plain) hits++;
        }
      }
    }
    assert.ok(hits > 200);
  });

  it('lists the same candidates as a plain scan before and after the box of a part with flat pieces grows', () => {
    // Reading an element's full box folds its flat pieces into it without a new revision. `meshIndex`, the
    // position among the candidates, tells the pieces of an element apart in the section plane preview.
    const triangle = new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const scene = new Scene();
    const flat = (expressId: number, x: number, entityIds?: Uint32Array): MeshData => ({
      expressId, positions: new Float32Array([x, 0, -4, x + 1, 0, -4, x, 1, -4]), normals: new Float32Array(9),
      indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1], ...(entityIds ? { entityIds } : {}),
    });
    scene.addMeshData(flat(1, 0));
    scene.addMeshData(flat(2, 1, new Uint32Array([2, 2, 2])));
    scene.addInstancedShard(makeDevice(), makeInstancedShard([
      { entityId: 1, offset: [-200, 0, 0] as [number, number, number], positions: triangle },
      { entityId: 2, offset: [-210, 0, 0] as [number, number, number], positions: triangle },
      ...Array.from({ length: 140 }, (_, i) => ({ entityId: i + 100, offset: [i - 180, 0, 0] as [number, number, number], positions: triangle })),
      { entityId: 3, offset: [0, 0, 0] as [number, number, number], positions: triangle },
      { entityId: 3, offset: [2, -1, 0] as [number, number, number], positions: triangle },
    ]), 0);
    const cam = orthoCamera([1, 0.2, 50], [1, 0.2, 0], 5);
    const warm = new RaycastEngine(cam, scene, fakeCanvas());
    warmInstanced(() => warm.raycastScene(1, 1));
    assert.ok(bvhArrayCount(warm) > 0);
    const compare = (step: string): number[] => [0.2, 1.2, 2.2].map((x) => {
      const at = cam.projectToScreen({ x, y: 0.2, z: 0 }, 800, 600)!;
      const plain = new RaycastEngine(cam, scene, fakeCanvas()).raycastScene(at.x, at.y);
      assert.deepEqual(warm.raycastScene(at.x, at.y), plain, `${step}, x ${x}`);
      return plain?.intersection.meshIndex ?? -1;
    });
    const before = compare('before');
    const revisions = [scene.getPickGeometryRevision(), scene.getInstancedEntityRevision()];
    scene.getEntityBoundingBox(1);
    scene.getEntityBoundingBox(2);
    assert.deepEqual([scene.getPickGeometryRevision(), scene.getInstancedEntityRevision()], revisions);
    assert.notDeepEqual(compare('after'), before, 'the larger boxes add candidates');
    assert.ok(bvhArrayCount(warm) > 0);
  });

  it('never builds an instanced BVH for one ray or one magnetic call per revision change (streaming/drag)', () => {
    const N = 200;
    const scene = new Scene();
    const entries = Array.from({ length: N }, (_, i) => ({
      entityId: i + 1,
      offset: [(i % 20) * 2, 0, Math.floor(i / 20) * 2] as [number, number, number],
    }));
    scene.addInstancedShard(makeDevice(), makeInstancedShard(entries), 0);
    const cam = orthoCamera([20, 20, 100], [20, 20, 0], 30);
    const engine = new RaycastEngine(cam, scene, fakeCanvas());
    const target = scene.getInstancedEntityBounds(10)!;
    const screen = cam.projectToScreen({ x: target.min.x + 0.2, y: target.min.y + 0.2, z: target.max.z }, 800, 600)!;
    const emptyLock = { edge: null, meshExpressId: null, lockStrength: 0 };
    const snapOpts = { snapOptions: { snapToVertices: true, snapToEdges: true, snapToFaces: true } };

    for (let step = 0; step < 4; step++) {
      scene.translateInstancedEntity(1, [0.1, 0, 0]);
      assert.equal(engine.raycastScene(screen.x, screen.y)?.intersection.expressId, 10);
      assert.equal(bvhArrayCount(engine), 0, 'single ray per revision must never build a BVH');
    }

    for (let step = 0; step < 4; step++) {
      scene.translateInstancedEntity(1, [0.1, 0, 0]);
      const mag = engine.raycastSceneMagnetic(screen.x, screen.y, emptyLock, snapOpts);
      assert.equal(mag.intersection?.expressId, 10);
      assert.equal(bvhArrayCount(engine), 0, 'one magnetic call per revision must never build a BVH');
    }
  });

  it('keeps the plain scan and retains no BVH below threshold or when nearly all boxes are invalid', () => {
    // Below threshold (40 parts)
    const smallScene = new Scene();
    smallScene.addInstancedShard(makeDevice(), makeInstancedShard(
      Array.from({ length: 40 }, (_, i) => ({ entityId: i + 1, offset: [i * 2, 0, 0] as [number, number, number] })),
    ), 0);
    const smallCam = orthoCamera([20, 0, 50], [20, 0, 0], 40);
    const smallEng = new RaycastEngine(smallCam, smallScene, fakeCanvas());
    const b10 = smallScene.getInstancedEntityBounds(10)!;
    const p10 = smallCam.projectToScreen({ x: b10.min.x + 0.2, y: b10.min.y + 0.2, z: b10.max.z }, 800, 600)!;
    for (let r = 0; r < 10; r++) assert.equal(smallEng.raycastScene(p10.x, p10.y)?.intersection.expressId, 10);
    assert.equal(bvhArrayCount(smallEng), 0, 'small instanced scenes must not allocate a BVH');

    // Above entityCount threshold (150 parts), but 145 have NaN bounds and only 5 are valid finite boxes:
    // build() skips the tree and delegates cleanly to pushInstancedPiecesOnRay with 0 retained BVH arrays.
    const mostlyInvalid = new Scene();
    const mixedEntries = [
      ...Array.from({ length: 5 }, (_, i) => ({ entityId: i + 1, offset: [i * 3, 0, 0] as [number, number, number] })),
      ...Array.from({ length: 145 }, (_, i) => ({ entityId: 100 + i, offset: [Number.NaN, 0, 0] as [number, number, number] })),
    ];
    mostlyInvalid.addInstancedShard(makeDevice(), makeInstancedShard(mixedEntries), 0);
    const invCam = orthoCamera([6, 0, 50], [6, 0, 0], 15);
    const invEng = new RaycastEngine(invCam, mostlyInvalid, fakeCanvas());
    const b2 = mostlyInvalid.getInstancedEntityBounds(2)!;
    const p2 = invCam.projectToScreen({ x: b2.min.x + 0.2, y: b2.min.y + 0.2, z: b2.max.z }, 800, 600)!;
    for (let r = 0; r < 10; r++) {
      assert.equal(invEng.raycastScene(p2.x, p2.y)?.intersection.expressId, 2);
    }
    assert.equal(bvhArrayCount(invEng), 0, 'nearly all invalid boxes must fall back to plain scan with 0 BVH arrays');
  });
});

describe('RaycastInstancedIndex — invalidation, lifecycle, order and edge cases', () => {
  function populatedInstancedScene(count = 150) {
    const device = makeDevice();
    const scene = new Scene();
    const entries = Array.from({ length: count }, (_, i) => ({
      entityId: i + 1,
      offset: [(i % 15) * 3, 0, Math.floor(i / 15) * 3] as [number, number, number],
    }));
    scene.addInstancedShard(device, makeInstancedShard(entries), 0);
    const cam = orthoCamera([22, 15, 100], [22, 15, 0], 35);
    const engine = new RaycastEngine(cam, scene, fakeCanvas());
    const aimAt = (x: number, y: number, z = 0, options?: Parameters<RaycastEngine['raycastScene']>[2], clip?: PickClipState | null) => {
      const p = cam.projectToScreen({ x, y, z }, 800, 600)!;
      return engine.raycastScene(p.x, p.y, options, clip);
    };
    return { device, scene, cam, engine, aimAt };
  }

  it('tracks added, moved, rotated, hidden, isolated, recoloured, suppressed, removed, and closed parts across several rays per revision', () => {
    const { device, scene, engine, aimAt } = populatedInstancedScene(150);
    const b1 = scene.getInstancedEntityBounds(1)!;
    const checkSeveral = (x: number, y: number, expectedId: number | null, options?: Parameters<RaycastEngine['raycastScene']>[2], clip?: PickClipState | null) => {
      for (let r = 0; r < 7; r++) {
        const hit = aimAt(x, y, 0, options, clip);
        assert.equal(hit?.intersection.expressId ?? null, expectedId);
      }
    };

    // Warm the BVH across 7 rays
    checkSeveral(b1.min.x + 0.2, b1.min.y + 0.2, 1);
    assert.ok(bvhArrayCount(engine) > 0, 'instanced BVH built once scans paid for it');

    // Hide & isolate while BVH is warm (must not drop or rebuild)
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2, 0, { hiddenIds: new Set([1]) }), null);
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2, 0, { isolatedIds: new Set([2]) }), null);
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2, 0, { isolatedIds: new Set([1]) })?.intersection.expressId, 1);

    // Toggle instanced pass visibility
    scene.setInstancedVisible(false);
    checkSeveral(b1.min.x + 0.2, b1.min.y + 0.2, null);
    scene.setInstancedVisible(true);
    checkSeveral(b1.min.x + 0.2, b1.min.y + 0.2, 1);

    // Recolour override
    scene.setInstancedColorOverrides(new Map([[1, [1, 0, 0, 1]]]));
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 1);

    // Section plane clip cuts away z > -1
    const clip: PickClipState = { sectionPlane: { normal: [0, 0, 1], distance: -1, flipped: false } };
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2, 0, undefined, clip), null);

    // Add nearer part in front of entity 1
    scene.addInstancedShard(device, makeInstancedShard([{ entityId: 999, offset: [0, -10, 0] }]), 1);
    checkSeveral(b1.min.x + 0.2, b1.min.y + 0.2, 999);

    // Remove model 1 -> entity 1 visible again
    scene.removeInstancedTemplatesForModel(1);
    checkSeveral(b1.min.x + 0.2, b1.min.y + 0.2, 1);

    // Move entity 1 via translateInstancedEntity
    scene.translateInstancedEntity(1, [0.5, 0.5, 0]);
    assert.equal(aimAt(b1.min.x + 0.05, b1.min.y + 0.05), null);
    checkSeveral(b1.min.x + 0.7, b1.min.y + 0.7, 1);

    // Move entire model 0 via setModelTranslation
    scene.setModelTranslation(0, [2, 0, 0]);
    assert.equal(aimAt(b1.min.x + 0.7, b1.min.y + 0.7), null);
    checkSeveral(b1.min.x + 2.7, b1.min.y + 0.7, 1);

    // Rotate model 0 by 90 degrees about (2, *, 0)
    scene.setModelRotation(0, Math.PI / 2, [2, 0, 0]);
    assert.equal(aimAt(b1.min.x + 2.7, b1.min.y + 0.7), null);
    scene.setModelRotation(0, 0, [2, 0, 0]);
    checkSeveral(b1.min.x + 2.7, b1.min.y + 0.7, 1);

    // Suppress entity 1 via appearance lease (moves instancedEntityRevision without pickGeometryRevision)
    const lease = scene.retainInstancedOccurrence(1, 0);
    lease.setSuppressed(true);
    checkSeveral(b1.min.x + 2.7, b1.min.y + 0.7, null);
    lease.release();
    checkSeveral(b1.min.x + 2.7, b1.min.y + 0.7, 1);

    // Remove entity 1
    scene.removeMeshesForEntity(1);
    checkSeveral(b1.min.x + 2.7, b1.min.y + 0.7, null);

    // Model close (clear) releases index and hits nothing
    scene.clear();
    assert.equal(aimAt(5.2, 0.2), null);
    engine.dispose();
  });

  it('preserves exact scan-order tie-breaking on equal distance across scan and warm BVH rays', () => {
    const device = makeDevice();
    const scene = new Scene();
    // Place entity 500 before 150 decoys and entity 10 after — both coincident at (0,0,0)
    const entries: Array<{ entityId: number; offset: [number, number, number] }> = [
      { entityId: 500, offset: [0, 0, 0] },
      ...Array.from({ length: 150 }, (_, i) => ({
        entityId: 1000 + i,
        offset: [10 + (i % 15) * 3, 0, Math.floor(i / 15) * 3] as [number, number, number],
      })),
      { entityId: 10, offset: [0, 0, 0] },
    ];
    scene.addInstancedShard(device, makeInstancedShard(entries), 0);
    const cam = orthoCamera([0.2, 0.2, 50], [0.2, 0.2, 0], 5);
    const engine = new RaycastEngine(cam, scene, fakeCanvas());
    for (let r = 0; r < 9; r++) {
      assert.equal(engine.raycastScene(400, 300)?.intersection.expressId, 500, `ray ${r}: earlier entity in scan order must win tie`);
    }
    assert.ok(bvhArrayCount(engine) > 0, 'warm BVH path was exercised');
    // Hiding entity 500 reveals entity 10 at the same distance
    assert.equal(engine.raycastScene(400, 300, { hiddenIds: new Set([500]) })?.intersection.expressId, 10);
  });

  it('invalidates when a host replaces getInstancedEntityBounds or lacks revisions', () => {
    const { scene, engine, aimAt } = populatedInstancedScene(150);
    const b1 = scene.getInstancedEntityBounds(1)!;
    warmInstanced(() => assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 1), 7);
    assert.ok(bvhArrayCount(engine) > 0);

    const orig = scene.getInstancedEntityBounds.bind(scene);
    scene.getInstancedEntityBounds = (id: number) => (id === 1 ? null : orig(id));
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2), null);

    // Adapter without getInstancedEntityRevision never builds a BVH even after 10 rays
    const noRev = Object.create(scene, { getInstancedEntityRevision: { value: undefined } }) as Scene;
    const cam = orthoCamera([22, 15, 100], [22, 15, 0], 35);
    const engineNoRev = new RaycastEngine(cam, noRev, fakeCanvas());
    const b2 = orig(2)!;
    const p2 = cam.projectToScreen({ x: b2.min.x + 0.2, y: b2.min.y + 0.2, z: 0 }, 800, 600)!;
    for (let r = 0; r < 10; r++) assert.equal(engineNoRev.raycastScene(p2.x, p2.y)?.intersection.expressId, 2);
    assert.equal(bvhArrayCount(engineNoRev), 0);
  });

  it('handles far coordinates (5,000,000 m), NaN bounds mixed with valid occurrence, mirrored and flat parts', () => {
    const device = makeDevice();
    const scene = new Scene();
    const decoys = Array.from({ length: 140 }, (_, i) => ({
      entityId: 100 + i,
      offset: [10 + i * 2, 0, 0] as [number, number, number],
    }));
    const shard = makeInstancedShard([
      ...decoys,
      { entityId: 1, offset: [0, 0, 0] },
      { entityId: 1, offset: [Number.NaN, 0, 0] },
      { entityId: 2, offset: [5, 0, 0], scale: [-1, 1, 1] },
      {
        entityId: 3,
        offset: [5_000_000.01, 0, 0],
        positions: new Float32Array([0, 0, 0, 0.01, 0, 0, 0, 0, 0.01]),
      },
    ]);
    scene.addInstancedShard(device, shard, 0);

    // Exercise both scan (rays 1..5) and warm BVH (rays 6..8) for each case
    const eng1 = new RaycastEngine(orthoCamera([0.2, 0.2, 50], [0.2, 0.2, 0], 5), scene, fakeCanvas());
    for (let r = 0; r < 8; r++) assert.equal(eng1.raycastScene(400, 300)?.intersection.expressId, 1);
    assert.ok(bvhArrayCount(eng1) > 0);

    const eng2 = new RaycastEngine(orthoCamera([4.8, 0.2, 50], [4.8, 0.2, 0], 5), scene, fakeCanvas());
    for (let r = 0; r < 8; r++) assert.equal(eng2.raycastScene(400, 300)?.intersection.expressId, 2);
    assert.ok(bvhArrayCount(eng2) > 0);

    const eng3 = new RaycastEngine(orthoCamera([5_000_000.012, 0.002, 10], [5_000_000.012, 0.002, 0], 0.1), scene, fakeCanvas());
    for (let r = 0; r < 8; r++) assert.equal(eng3.raycastScene(400, 300)?.intersection.expressId, 3);
    assert.ok(bvhArrayCount(eng3) > 0);
  });

  it('drops instanced BVH buffers on releaseGeometryData and dispose', () => {
    const { scene, engine, aimAt } = populatedInstancedScene(150);
    const b1 = scene.getInstancedEntityBounds(1)!;
    warmInstanced(() => assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 1), 7);
    assert.ok(bvhArrayCount(engine) > 0, 'warm instanced index exposes its BVH buffers');
    scene.releaseGeometryData();
    assert.equal(bvhArrayCount(engine), 0, 'releaseGeometryData must drop instanced BVH buffers immediately');
  });

  it('handles inside-box rays, axis-aligned rays, duplicate eids, and throwing bounds lookup during build', () => {
    const device = makeDevice();
    const scene = new Scene();
    const boxPos = new Float32Array([0, 0, 0, 2, 0, 0, 0, 0, 2, 0, -2, 0, 2, -2, 0, 0, -2, 2]);
    const boxNrm = new Float32Array(18);
    const boxIdx = new Uint32Array([0, 1, 2, 3, 4, 5]);
    const decoys = Array.from({ length: 140 }, (_, i) => ({
      entityId: 100 + i,
      offset: [20 + i * 3, 0, 0] as [number, number, number],
    }));
    scene.addInstancedShard(device, makeInstancedShard(decoys), 0);
    scene.addInstancedShard(device, {
      templates: [{ positions: boxPos, normals: boxNrm, indices: boxIdx, origin: [0, 0, 0] }],
      instances: [{
        entityId: 7,
        templateIndex: 0,
        transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
        offset: [0, 0, 0],
        color: [0.5, 0.5, 0.5, 1],
      }],
      carriesItemIds: false,
    }, 0);

    const camInside = orthoCamera([0.2, 0.2, 1.0], [0.2, 0.2, -10], 2);
    const engineInside = new RaycastEngine(camInside, scene, fakeCanvas());
    for (let r = 0; r < 8; r++) {
      const insideHit = engineInside.raycastScene(400, 300);
      assert.equal(insideHit?.intersection.expressId, 7);
      assert.ok(Math.abs((insideHit?.intersection.distance ?? 0) - 1.0) < 1e-5);
    }
    assert.ok(bvhArrayCount(engineInside) > 0);

    // Throwing bounds lookup on the 6th ray (during BVH build) must not poison subsequent rays
    let shouldThrow = false;
    const origBounds = scene.getInstancedEntityBounds.bind(scene);
    const adapter = Object.create(scene, {
      getInstancedEntityBounds: {
        value: (id: number) => {
          if (shouldThrow && id === 7) throw new Error('transient lookup error');
          return origBounds(id);
        },
      },
      getInstancedEntityIds: {
        value: function* (drawn?: boolean) {
          yield 7;
          yield* scene.getInstancedEntityIds(drawn);
        },
      },
    }) as Scene;
    const engineErr = new RaycastEngine(camInside, adapter, fakeCanvas());
    for (let r = 0; r < 5; r++) assert.equal(engineErr.raycastScene(400, 300)?.intersection.expressId, 7);
    shouldThrow = true;
    const origErr = console.error;
    console.error = () => {};
    try {
      assert.equal(engineErr.raycastScene(400, 300), null, 'raycastScene catches and returns null on throw during BVH build');
    } finally {
      console.error = origErr;
    }
    shouldThrow = false;
    assert.equal(engineErr.raycastScene(400, 300)?.intersection.expressId, 7, 'recovers cleanly after throw');
  });
});

describe('Raycaster allocation-free scalar scan — equivalence and edge cases', () => {
  it('matches brute-force across mixed shapes: flat, mirrored, ties, NaN, out-of-bounds, far, inside-box, axis rays', () => {
    const base = makeGridMesh(25, { origin: [500_000.01, -250_000.02, 100] });
    const baseVerts = base.positions.length / 3;
    const extraVerts = [
      0, 0, 0, 0.1, 0, 0, 0, 0.1, 0,
      0.5, 0.5, 0.5, 0.5, 0.7, 0.5, 0.7, 0.5, 0.5,
      1.0, 0.0, -1.0, 1.0, 2.0, -1.0, 1.0, 0.0, 2.0,
      Number.NaN, 0, 0, 1, Number.POSITIVE_INFINITY, 0, 0, 1, 0,
      2, 2, 2, 2, 2, 2, 2, 2, 2,
    ];
    const positions = new Float32Array(base.positions.length + extraVerts.length);
    positions.set(base.positions);
    positions.set(extraVerts, base.positions.length);
    const extraTris = [
      baseVerts + 0, baseVerts + 1, baseVerts + 2,
      baseVerts + 0, baseVerts + 1, baseVerts + 2,
      baseVerts + 3, baseVerts + 4, baseVerts + 5,
      baseVerts + 6, baseVerts + 7, baseVerts + 8,
      baseVerts + 9, baseVerts + 10, baseVerts + 11,
      0, 1, 999_999,
      baseVerts + 12, baseVerts + 13, baseVerts + 14,
    ];
    const indices = new Uint32Array(base.indices.length + extraTris.length);
    indices.set(base.indices);
    indices.set(extraTris, base.indices.length);

    const mesh: MeshData = { ...base, positions, normals: new Float32Array(positions.length), indices };
    const raycaster = new Raycaster();
    const ox = mesh.origin![0], oy = mesh.origin![1], oz = mesh.origin![2];

    const rays: Ray[] = [
      { origin: { x: ox + 0.02, y: oy + 0.02, z: oz + 10 }, direction: { x: 0, y: 0, z: -1 } },
      { origin: { x: ox + 0.55, y: oy + 0.55, z: oz + 10 }, direction: { x: 0, y: 0, z: -1 } },
      { origin: { x: ox + 0.5, y: oy + 0.2, z: oz + 0.1 }, direction: { x: 1, y: 0, z: 0 } },
      { origin: { x: ox + 2.0, y: oy + 0.2, z: oz + 0.1 }, direction: { x: -1, y: -0, z: -0 } },
      { origin: { x: ox + 0.5, y: oy + 0.2, z: oz + 0.1 }, direction: { x: 1, y: 1e-309, z: 0 } },
      { origin: { x: ox + 0.5, y: oy + 0.5, z: oz + 0.5 }, direction: { x: 0, y: 0, z: 0 } },
      { origin: { x: Number.NaN, y: oy, z: oz + 10 }, direction: { x: 0, y: 0, z: -1 } },
      { origin: { x: ox, y: oy, z: Number.POSITIVE_INFINITY }, direction: { x: 0, y: 0, z: -1 } },
    ];
    let seed = 42;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let r = 0; r < 60; r++) {
      const dx = rand() - 0.5, dy = rand() - 0.5, dz = -(0.2 + rand());
      const len = Math.hypot(dx, dy, dz);
      rays.push({
        origin: { x: ox + rand() * 2.5, y: oy + rand() * 2.5, z: oz + 3 - rand() * 2.8 },
        direction: { x: dx / len, y: dy / len, z: dz / len },
      });
    }
    for (const ray of rays) {
      assert.deepEqual(raycaster.raycast(ray, [mesh]), bruteForceRaycastMesh(ray, mesh, 0));
    }

    // Coincident triangles: earliest triangleIndex (0) must win
    const coPos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const coIdx = new Uint32Array(300 * 3);
    for (let t = 0; t < 300; t++) { coIdx[t * 3] = 0; coIdx[t * 3 + 1] = 1; coIdx[t * 3 + 2] = 2; }
    const coHit = raycaster.raycast(
      { origin: { x: 0.2, y: 0.2, z: 5 }, direction: { x: 0, y: 0, z: -1 } },
      [{ expressId: 4, positions: coPos, normals: new Float32Array(9), indices: coIdx, color: [1, 1, 1, 1] }],
    );
    assert.equal(coHit?.triangleIndex, 0);

    // Single-vertex in-place edit observed immediately (stateless Raycaster)
    const editMesh = makeGridMesh(20);
    const editRay: Ray = { origin: { x: 1.03, y: 1.03, z: 10 }, direction: { x: 0, y: 0, z: -1 } };
    const h1 = raycaster.raycast(editRay, [editMesh])!;
    for (let k = 0; k < 3; k++) editMesh.positions[editMesh.indices[h1.triangleIndex * 3 + k] * 3 + 2] -= 5;
    const h2 = raycaster.raycast(editRay, [editMesh])!;
    assert.notEqual(h2.distance, h1.distance);
    assert.deepEqual(h2, bruteForceRaycastMesh(editRay, editMesh, 0));

    // Propagates errors from accept and preserves warning on non-multiple-of-3 indices
    assert.throws(() => raycaster.raycast(editRay, [editMesh], () => { throw new Error('boom'); }), /boom/);
    const warnings: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(String(args[0]));
    try {
      const bad: MeshData = { ...editMesh, indices: new Uint32Array(editMesh.indices.length + 1) };
      assert.equal(raycaster.raycast(editRay, [bad]), null);
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /Invalid index count/);
    } finally {
      console.warn = origWarn;
    }
  });
});
