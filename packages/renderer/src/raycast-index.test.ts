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
  }>,
): DecodedInstancedShard {
  // Default triangle in IFC Z-up XZ plane -> Y-up XY plane facing +Z.
  const defaultPos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const defaultNrm = new Float32Array([0, -1, 0, 0, -1, 0, 0, -1, 0]);
  const defaultIdx = new Uint32Array([0, 1, 2]);
  const templates = entries.map((e) => ({
    positions: e.positions ?? defaultPos,
    normals: defaultNrm,
    indices: defaultIdx,
    origin: [0, 0, 0] as [number, number, number],
  }));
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

describe('Raycast spatial indexes — work-count regressions', () => {
  it('reuses instanced bounds index across warm rays without rescanning every occurrence', () => {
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
    const target = scene.getInstancedEntityBounds(105)!;
    const screen = cam.projectToScreen({ x: target.min.x + 0.2, y: target.min.y + 0.2, z: target.max.z }, 800, 600)!;
    boundsCalls = 0;

    const first = engine.raycastScene(screen.x, screen.y);
    assert.equal(first?.intersection.expressId, 105);
    const callsAfterBuild = boundsCalls;
    assert.equal(callsAfterBuild, N, 'first ray populates the index in one pass');

    for (let r = 0; r < 10; r++) {
      const hit = engine.raycastScene(screen.x, screen.y);
      assert.equal(hit?.intersection.expressId, 105);
    }
    assert.equal(boundsCalls - callsAfterBuild, 0, 'warm rays must not re-scan every instanced entity bound');
  });

  it('keeps the plain scan and retains no instanced BVH arrays below the threshold', () => {
    const scene = new Scene();
    const entries = Array.from({ length: 40 }, (_, i) => ({
      entityId: i + 1,
      offset: [i * 2, 0, 0] as [number, number, number],
    }));
    scene.addInstancedShard(makeDevice(), makeInstancedShard(entries), 0);
    const cam = orthoCamera([20, 0, 50], [20, 0, 0], 40);
    const engine = new RaycastEngine(cam, scene, fakeCanvas());
    const b = scene.getInstancedEntityBounds(10)!;
    const screen = cam.projectToScreen({ x: b.min.x + 0.2, y: b.min.y + 0.2, z: b.max.z }, 800, 600)!;
    assert.equal(engine.raycastScene(screen.x, screen.y)?.intersection.expressId, 10);

    const visited: ArrayBufferView[] = [];
    engine.visitCpuGeometry((owner, array) => { if (owner === 'pick.bvh') visited.push(array); });
    assert.equal(visited.length, 0, 'small instanced scenes must not allocate a BVH');
  });

  it('uses a triangle BVH on large meshes so warm rays read far fewer than all triangles', () => {
    const mesh = makeGridMesh(36); // 2,592 triangles (> 1024 threshold)
    const rawPos = mesh.positions;
    let positionReads = 0;
    const countedPos = new Proxy(rawPos, {
      get(target, prop) {
        if (typeof prop === 'string' && prop !== 'length' && Number.isInteger(Number(prop))) {
          positionReads++;
        }
        return Reflect.get(target, prop, target);
      },
    });
    const proxyMesh: MeshData = { ...mesh, positions: countedPos };
    const raycaster = new Raycaster();
    const ray: Ray = { origin: { x: 1.53, y: 1.73, z: 10 }, direction: { x: 0, y: 0, z: -1 } };

    const first = raycaster.raycast(ray, [proxyMesh]);
    const ref = bruteForceRaycastMesh(ray, mesh, 0);
    assert.deepEqual(first, ref);

    positionReads = 0;
    const second = raycaster.raycast(ray, [proxyMesh]);
    assert.deepEqual(second, ref);
    // Brute force reads 2,592 * 9 = 23,328 floats per ray; BVH reads a tiny fraction.
    assert.ok(positionReads < 1500, `expected sublinear position reads on warm ray, got ${positionReads}`);
  });
});

describe('RaycastInstancedIndex — invalidation, lifecycle and edge cases', () => {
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

  it('tracks added, moved, rotated, hidden, isolated, recoloured, suppressed, removed, and closed parts', () => {
    const { device, scene, engine, aimAt } = populatedInstancedScene(150);
    const b1 = scene.getInstancedEntityBounds(1)!;
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 1);

    // Hide & isolate (no rebuild needed, must take effect immediately)
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2, 0, { hiddenIds: new Set([1]) }), null);
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2, 0, { isolatedIds: new Set([2]) }), null);
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2, 0, { isolatedIds: new Set([1]) })?.intersection.expressId, 1);

    // Toggle instanced pass visibility
    scene.setInstancedVisible(false);
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2), null);
    scene.setInstancedVisible(true);
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 1);

    // Recolour override
    scene.setInstancedColorOverrides(new Map([[1, [1, 0, 0, 1]]]));
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 1);

    // Section plane clip cuts away z > -1 (the quad sits at z = 0)
    const clip: PickClipState = {
      sectionPlane: { normal: [0, 0, 1], distance: -1, flipped: false },
    };
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2, 0, undefined, clip), null);

    // Add nearer part in front of entity 1
    scene.addInstancedShard(device, makeInstancedShard([{
      entityId: 999,
      offset: [0, -10, 0], // IFC -Y -> Y-up +Z = +10 (closer to camera at z=100)
    }]), 1);
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 999);

    // Remove model 1 -> entity 1 visible again
    scene.removeInstancedTemplatesForModel(1);
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 1);

    // Move entity 1 via translateInstancedEntity
    scene.translateInstancedEntity(1, [0.5, 0.5, 0]);
    assert.equal(aimAt(b1.min.x + 0.05, b1.min.y + 0.05), null);
    assert.equal(aimAt(b1.min.x + 0.7, b1.min.y + 0.7)?.intersection.expressId, 1);

    // Move entire model 0 via setModelTranslation
    scene.setModelTranslation(0, [2, 0, 0]);
    assert.equal(aimAt(b1.min.x + 0.7, b1.min.y + 0.7), null);
    assert.equal(aimAt(b1.min.x + 2.7, b1.min.y + 0.7)?.intersection.expressId, 1);

    // Rotate model 0 by 90 degrees about (2, *, 0) -> entity 1 moves out of z=0 plane
    scene.setModelRotation(0, Math.PI / 2, [2, 0, 0]);
    assert.equal(aimAt(b1.min.x + 2.7, b1.min.y + 0.7), null);
    scene.setModelRotation(0, 0, [2, 0, 0]);
    assert.equal(aimAt(b1.min.x + 2.7, b1.min.y + 0.7)?.intersection.expressId, 1);

    // Suppress entity 1 via appearance lease
    const lease = scene.retainInstancedOccurrence(1, 0);
    lease.setSuppressed(true);
    assert.equal(aimAt(b1.min.x + 2.7, b1.min.y + 0.7), null);
    lease.release();
    assert.equal(aimAt(b1.min.x + 2.7, b1.min.y + 0.7)?.intersection.expressId, 1);

    // Remove entity 1
    scene.removeMeshesForEntity(1);
    assert.equal(aimAt(b1.min.x + 2.7, b1.min.y + 0.7), null);

    // Model close (clear) releases index and hits nothing
    scene.clear();
    const b2 = { x: 5.2, y: 0.2 };
    assert.equal(aimAt(b2.x, b2.y), null);
    engine.dispose();
  });

  it('preserves exact scan-order tie-breaking on equal distance', () => {
    const device = makeDevice();
    const scene = new Scene();
    // Place 150 decoys plus 2 coincident parts at (0,0,0) with entityId 500 before entityId 10.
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
    const hit = engine.raycastScene(400, 300);
    assert.equal(hit?.intersection.expressId, 500, 'earlier entity in scan order must win equal-distance tie');
  });

  it('invalidates when a host replaces getInstancedEntityBounds or lacks revisions', () => {
    const { scene, aimAt } = populatedInstancedScene(150);
    const b1 = scene.getInstancedEntityBounds(1)!;
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 1);

    // Host replaces method on the scene object without bumping revisions
    const orig = scene.getInstancedEntityBounds.bind(scene);
    scene.getInstancedEntityBounds = (id: number) => (id === 1 ? null : orig(id));
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2), null);

    // Adapter without getInstancedEntityRevision falls back to plain scan every ray
    const noRev = Object.create(scene, { getInstancedEntityRevision: { value: undefined } }) as Scene;
    const engineNoRev = new RaycastEngine(orthoCamera([22, 15, 100], [22, 15, 0], 35), noRev, fakeCanvas());
    const b2 = orig(2)!;
    const cam = orthoCamera([22, 15, 100], [22, 15, 0], 35);
    const p2 = cam.projectToScreen({ x: b2.min.x + 0.2, y: b2.min.y + 0.2, z: 0 }, 800, 600)!;
    assert.equal(engineNoRev.raycastScene(p2.x, p2.y)?.intersection.expressId, 2);
  });

  it('handles NaN bounds mixed with a valid occurrence, mirrored parts, flat parts, and very far parts', () => {
    const device = makeDevice();
    const scene = new Scene();
    const decoys = Array.from({ length: 140 }, (_, i) => ({
      entityId: 100 + i,
      offset: [10 + i * 2, 0, 0] as [number, number, number],
    }));
    // Entity 1 has a valid occurrence at (0,0,0) AND a second occurrence with NaN transform -> boundingBoxes.get(1) becomes NaN!
    // Entity 2 is mirrored (scale [-1, 1, 1]) at (5, 0, 0)
    // Entity 3 is very far (georeferenced at x = 5,000,000.01, thin 1cm triangle)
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

    // 1. Entity 1 with NaN union box must STILL hit its valid occurrence
    const cam1 = orthoCamera([0.2, 0.2, 50], [0.2, 0.2, 0], 5);
    assert.equal(new RaycastEngine(cam1, scene, fakeCanvas()).raycastScene(400, 300)?.intersection.expressId, 1);

    // 2. Mirrored entity 2 covers x in [4, 5], y in [0, 1]
    const cam2 = orthoCamera([4.8, 0.2, 50], [4.8, 0.2, 0], 5);
    assert.equal(new RaycastEngine(cam2, scene, fakeCanvas()).raycastScene(400, 300)?.intersection.expressId, 2);

    // 3. Georeferenced 1cm flat triangle at 5,000 km
    const cam3 = orthoCamera([5_000_000.012, 0.002, 10], [5_000_000.012, 0.002, 0], 0.1);
    assert.equal(new RaycastEngine(cam3, scene, fakeCanvas()).raycastScene(400, 300)?.intersection.expressId, 3);
  });

  it('drops instanced BVH buffers on releaseGeometryData and dispose', () => {
    const { scene, engine, aimAt } = populatedInstancedScene(150);
    const b1 = scene.getInstancedEntityBounds(1)!;
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 1);

    const countBvh = () => {
      let n = 0;
      engine.visitCpuGeometry((owner) => { if (owner === 'pick.bvh') n++; });
      return n;
    };
    assert.ok(countBvh() > 0, 'warm instanced index exposes its BVH buffers');
    scene.releaseGeometryData();
    assert.equal(countBvh(), 0, 'releaseGeometryData must drop instanced BVH buffers immediately');
  });

  it('handles inside-box rays, axis-aligned rays, duplicate eids, and throwing bounds lookup', () => {
    const device = makeDevice();
    const scene = new Scene();
    // 140 decoys plus a 2x2x2 open box (two triangles at z=0 and z=2 in Y-up) at (0,0,0)
    const boxPos = new Float32Array([
      0, 0, 0, 2, 0, 0, 0, 0, 2, // IFC y=0 -> Y-up z=0
      0, -2, 0, 2, -2, 0, 0, -2, 2, // IFC y=-2 -> Y-up z=2
    ]);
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

    // Ray starting INSIDE entity 7's bounding box (z = 1, between z=0 and z=2) looking -Z along axis
    const camInside = orthoCamera([0.2, 0.2, 1.0], [0.2, 0.2, -10], 2);
    const engineInside = new RaycastEngine(camInside, scene, fakeCanvas());
    const insideHit = engineInside.raycastScene(400, 300);
    assert.equal(insideHit?.intersection.expressId, 7);
    assert.ok(Math.abs((insideHit?.intersection.distance ?? 0) - 1.0) < 1e-5);

    // Throwing bounds lookup during build must not poison subsequent rays
    let shouldThrow = true;
    const origBounds = scene.getInstancedEntityBounds.bind(scene);
    const adapter = Object.create(scene, {
      getInstancedEntityBounds: {
        value: (id: number) => {
          if (shouldThrow && id === 7) throw new Error('transient lookup error');
          return origBounds(id);
        },
      },
      // Duplicate eid 7 yielded twice: must deduplicate and still hit 7 cleanly
      getInstancedEntityIds: {
        value: function* (drawn?: boolean) {
          yield 7;
          yield* scene.getInstancedEntityIds(drawn);
        },
      },
    }) as Scene;
    const engineErr = new RaycastEngine(camInside, adapter, fakeCanvas());
    const origErr = console.error;
    console.error = () => {};
    try {
      assert.equal(engineErr.raycastScene(400, 300), null, 'raycastScene catches and returns null on throw');
    } finally {
      console.error = origErr;
    }
    shouldThrow = false;
    assert.equal(engineErr.raycastScene(400, 300)?.intersection.expressId, 7, 'recovers cleanly after throw');
  });
});

describe('Raycaster large-mesh triangle BVH — equivalence, staleness and edge cases', () => {
  it('matches brute-force across mixed shapes in ONE mesh: flat, mirrored, ties, NaN, out-of-bounds, far, inside-box, axis rays', () => {
    // Build a single >1024-tri mesh combining every branch shape in one record:
    // - 1,200 normal grid triangles
    // - duplicate equal-distance triangles (higher index placed spatially next to lower index)
    // - mirrored (inverted winding) triangles
    // - flat z=0 triangles and vertical x=0 triangles
    // - triangles with NaN and Infinity vertices
    // - triangles with out-of-bounds indices
    // - coincident stacked triangles at a single point
    const base = makeGridMesh(25, { origin: [500_000.01, -250_000.02, 100] }); // 1,250 tris
    const baseVerts = base.positions.length / 3;
    const extraVerts = [
      // Duplicate of tri 0 at z = 0 (indices baseVerts + 0..2)
      0, 0, 0, 0.1, 0, 0, 0, 0.1, 0,
      // Mirrored winding at z = 0.5 (baseVerts + 3..5)
      0.5, 0.5, 0.5, 0.5, 0.7, 0.5, 0.7, 0.5, 0.5,
      // Vertical flat triangle in x = 1.0 plane (baseVerts + 6..8)
      1.0, 0.0, -1.0, 1.0, 2.0, -1.0, 1.0, 0.0, 2.0,
      // NaN / Infinity vertices (baseVerts + 9..11)
      Number.NaN, 0, 0, 1, Number.POSITIVE_INFINITY, 0, 0, 1, 0,
      // Degenerate zero-area triangle (baseVerts + 12..14)
      2, 2, 2, 2, 2, 2, 2, 2, 2,
    ];
    const positions = new Float32Array(base.positions.length + extraVerts.length);
    positions.set(base.positions);
    positions.set(extraVerts, base.positions.length);

    const extraTris = [
      // Duplicate tie at exact same plane/location as a triangle later in the list
      baseVerts + 0, baseVerts + 1, baseVerts + 2,
      baseVerts + 0, baseVerts + 1, baseVerts + 2,
      // Mirrored
      baseVerts + 3, baseVerts + 4, baseVerts + 5,
      // Vertical flat
      baseVerts + 6, baseVerts + 7, baseVerts + 8,
      // NaN / Infinity
      baseVerts + 9, baseVerts + 10, baseVerts + 11,
      // Out of bounds index
      0, 1, 999_999,
      // Degenerate
      baseVerts + 12, baseVerts + 13, baseVerts + 14,
    ];
    const indices = new Uint32Array(base.indices.length + extraTris.length);
    indices.set(base.indices);
    indices.set(extraTris, base.indices.length);

    const mesh: MeshData = {
      ...base,
      positions,
      normals: new Float32Array(positions.length),
      indices,
    };

    const raycaster = new Raycaster();
    const ox = mesh.origin![0], oy = mesh.origin![1], oz = mesh.origin![2];
    const rays: Ray[] = [
      // Equal-distance duplicate triangle hit (must pick earlier triangleIndex)
      { origin: { x: ox + 0.02, y: oy + 0.02, z: oz + 10 }, direction: { x: 0, y: 0, z: -1 } },
      // Mirrored triangle hit
      { origin: { x: ox + 0.55, y: oy + 0.55, z: oz + 10 }, direction: { x: 0, y: 0, z: -1 } },
      // Axis-aligned +X ray hitting vertical flat x=1 triangle, starting inside overall mesh AABB
      { origin: { x: ox + 0.5, y: oy + 0.2, z: oz + 0.1 }, direction: { x: 1, y: 0, z: 0 } },
      // Axis-aligned -X ray with -0 components
      { origin: { x: ox + 2.0, y: oy + 0.2, z: oz + 0.1 }, direction: { x: -1, y: -0, z: -0 } },
      // Subnormal component ray (#9512)
      { origin: { x: ox + 0.5, y: oy + 0.2, z: oz + 0.1 }, direction: { x: 1, y: 1e-309, z: 0 } },
      // Zero direction ray
      { origin: { x: ox + 0.5, y: oy + 0.5, z: oz + 0.5 }, direction: { x: 0, y: 0, z: 0 } },
      // NaN / Infinity ray
      { origin: { x: Number.NaN, y: oy, z: oz + 10 }, direction: { x: 0, y: 0, z: -1 } },
      { origin: { x: ox, y: oy, z: Number.POSITIVE_INFINITY }, direction: { x: 0, y: 0, z: -1 } },
    ];
    // Deterministic oblique & grazing rays
    let seed = 42;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let r = 0; r < 100; r++) {
      const dx = rand() - 0.5, dy = rand() - 0.5, dz = -(0.2 + rand());
      const len = Math.hypot(dx, dy, dz);
      rays.push({
        origin: { x: ox + rand() * 2.5, y: oy + rand() * 2.5, z: oz + 3 - rand() * 2.8 },
        direction: { x: dx / len, y: dy / len, z: dz / len },
      });
    }

    for (const ray of rays) {
      const actual = raycaster.raycast(ray, [mesh]);
      const expected = bruteForceRaycastMesh(ray, mesh, 0);
      assert.deepEqual(actual, expected);
    }

    // With clip/accept filter rejecting the front mirrored hit at z = oz + 0.5
    const mirroredRay = rays[1];
    const accept = (hit: Intersection) => hit.point.z < oz + 0.49;
    assert.deepEqual(raycaster.raycast(mirroredRay, [mesh], accept), bruteForceRaycastMesh(mirroredRay, mesh, 0, accept));
  });

  it('invalidates triangle BVH on swapped buffers, in-place position mutation, and Scene translate', () => {
    const mesh = makeGridMesh(36); // 2,592 tris
    const raycaster = new Raycaster();
    const ray: Ray = { origin: { x: 1.53, y: 1.73, z: 10 }, direction: { x: 0, y: 0, z: -1 } };
    assert.ok(raycaster.raycast(ray, [mesh]), 'initial hit');

    // In-place shift away from the ray
    for (let i = 0; i < mesh.positions.length; i += 3) mesh.positions[i] += 100;
    assert.equal(raycaster.raycast(ray, [mesh]), null, 'in-place mutation must invalidate cached triangle BVH');
    const shiftedRay: Ray = { origin: { x: 101.53, y: 1.73, z: 10 }, direction: { x: 0, y: 0, z: -1 } };
    assert.ok(raycaster.raycast(shiftedRay, [mesh]), 'moved mesh must hit at new coordinates');

    // Swapped positions buffer back to original location
    const fresh = makeGridMesh(36);
    mesh.positions = fresh.positions;
    mesh.indices = fresh.indices;
    assert.ok(raycaster.raycast(ray, [mesh]), 'swapped buffer must invalidate cached triangle BVH');

    // Through Scene + RaycastEngine: translateMeshesForEntity must invalidate even if only pickGeometryRevision bumps
    const scene = new Scene();
    scene.addMeshData(mesh);
    scene.addMesh({
      expressId: 1,
      vertexBuffer: { destroy() {} } as unknown as GPUBuffer,
      indexBuffer: { destroy() {} } as unknown as GPUBuffer,
      indexCount: mesh.indices.length,
      transform: { m: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) },
      color: [0.5, 0.5, 0.5, 1],
    });
    const cam = orthoCamera([1.8, 1.8, 20], [1.8, 1.8, 0], 5);
    const engine = new RaycastEngine(cam, scene, fakeCanvas());
    assert.equal(engine.raycastScene(400, 300)?.intersection.expressId, 1);
    scene.translateMeshesForEntity(1, [50, 0, 0]);
    assert.equal(engine.raycastScene(400, 300), null, 'Scene translate must invalidate triangle BVH');
  });

  it('propagates errors from accept and preserves warning on non-multiple-of-3 indices', () => {
    const mesh = makeGridMesh(36);
    const raycaster = new Raycaster();
    const ray: Ray = { origin: { x: 1.53, y: 1.73, z: 10 }, direction: { x: 0, y: 0, z: -1 } };
    assert.throws(
      () => raycaster.raycast(ray, [mesh], () => { throw new Error('boom'); }),
      /boom/,
    );
    // Still works cleanly after a throw (stack lock released in finally)
    assert.ok(raycaster.raycast(ray, [mesh]));

    // Re-entrant accept calling raycast on the same mesh
    let reentered = false;
    const hit = raycaster.raycast(ray, [mesh], (candidate) => {
      if (!reentered) {
        reentered = true;
        const inner = raycaster.raycast(ray, [mesh]);
        assert.equal(inner?.triangleIndex, candidate.triangleIndex);
      }
      return true;
    });
    assert.ok(hit && reentered);

    // Non-multiple-of-3 indices: warn and return null
    const warnings: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(String(args[0]));
    try {
      const bad: MeshData = { ...mesh, indices: new Uint32Array(mesh.indices.length + 1) };
      assert.equal(raycaster.raycast(ray, [bad]), null);
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /Invalid index count/);
    } finally {
      console.warn = origWarn;
    }

    // Empty, all-NaN, all-coincident, and exponentially skewed large meshes
    const emptyMesh: MeshData = { expressId: 2, positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0), color: [1, 1, 1, 1] };
    assert.equal(raycaster.raycast(ray, [emptyMesh]), null);

    const nanPos = new Float32Array(3600).fill(Number.NaN);
    const nanIdx = Uint32Array.from({ length: 3600 }, (_, i) => i % 1200);
    assert.equal(raycaster.raycast(ray, [{ expressId: 3, positions: nanPos, normals: new Float32Array(3600), indices: nanIdx, color: [1, 1, 1, 1] }]), null);

    // 1,200 coincident triangles at the exact same plane: triangle 0 must win
    const coPos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const coIdx = new Uint32Array(1200 * 3);
    for (let t = 0; t < 1200; t++) { coIdx[t * 3] = 0; coIdx[t * 3 + 1] = 1; coIdx[t * 3 + 2] = 2; }
    const coHit = raycaster.raycast(
      { origin: { x: 0.2, y: 0.2, z: 5 }, direction: { x: 0, y: 0, z: -1 } },
      [{ expressId: 4, positions: coPos, normals: new Float32Array(9), indices: coIdx, color: [1, 1, 1, 1] }],
    );
    assert.equal(coHit?.triangleIndex, 0);

    // Exponentially skewed large mesh (exercises balanced quickselect fallback)
    const skewTris = 1200;
    const skewPos = new Float32Array(skewTris * 9);
    const skewIdx = new Uint32Array(skewTris * 3);
    for (let t = 0; t < skewTris; t++) {
      const x = t < 30 ? 2 ** t : t * 0.01;
      skewPos[t * 9] = x; skewPos[t * 9 + 1] = 0; skewPos[t * 9 + 2] = 0;
      skewPos[t * 9 + 3] = x + 1; skewPos[t * 9 + 4] = 0; skewPos[t * 9 + 5] = 0;
      skewPos[t * 9 + 6] = x; skewPos[t * 9 + 7] = 1; skewPos[t * 9 + 8] = 0;
      skewIdx[t * 3] = t * 3; skewIdx[t * 3 + 1] = t * 3 + 1; skewIdx[t * 3 + 2] = t * 3 + 2;
    }
    const skewMesh: MeshData = { expressId: 5, positions: skewPos, normals: new Float32Array(skewPos.length), indices: skewIdx, color: [1, 1, 1, 1] };
    const skewRay: Ray = { origin: { x: 2 ** 15 + 0.2, y: 0.2, z: 5 }, direction: { x: 0, y: 0, z: -1 } };
    assert.deepEqual(raycaster.raycast(skewRay, [skewMesh]), bruteForceRaycastMesh(skewRay, skewMesh, 0));
  });
});
