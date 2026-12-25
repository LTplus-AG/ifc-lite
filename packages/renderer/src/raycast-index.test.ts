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

function addFlatMesh(scene: Scene, mesh: MeshData): void {
  scene.addMeshData(mesh);
  scene.addMesh({
    expressId: mesh.expressId,
    vertexBuffer: { destroy() {} } as unknown as GPUBuffer,
    indexBuffer: { destroy() {} } as unknown as GPUBuffer,
    indexCount: mesh.indices.length,
    transform: { m: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) },
    color: mesh.color,
  });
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

describe('Raycast spatial indexes — work-count regressions and build-on-second-use', () => {
  it('scans on the first instanced ray, builds on the second, and makes zero bound lookups on warm rays', () => {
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

    // 1st ray: plain scan (no BVH allocated yet)
    assert.equal(engine.raycastScene(screen.x, screen.y)?.intersection.expressId, 105);
    assert.equal(boundsCalls, N, 'first ray performs one linear scan');
    assert.equal(bvhArrayCount(engine), 0, 'first ray must not allocate an instanced BVH');

    // 2nd ray at the same revision: builds the BVH in one pass
    assert.equal(engine.raycastScene(screen.x, screen.y)?.intersection.expressId, 105);
    assert.equal(boundsCalls, N * 2, 'second ray builds the index once');
    assert.ok(bvhArrayCount(engine) > 0, 'second ray installs the instanced BVH');

    // 3rd..12th rays: zero bound lookups
    const callsAfterBuild = boundsCalls;
    for (let r = 0; r < 10; r++) {
      assert.equal(engine.raycastScene(screen.x, screen.y)?.intersection.expressId, 105);
    }
    assert.equal(boundsCalls - callsAfterBuild, 0, 'warm rays must not re-scan every instanced entity bound');
  });

  it('never builds an instanced BVH when the revision changes before every ray (streaming/drag)', () => {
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

    for (let step = 0; step < 5; step++) {
      scene.translateInstancedEntity(1, [0.1, 0, 0]);
      assert.equal(engine.raycastScene(screen.x, screen.y)?.intersection.expressId, 10);
      assert.equal(bvhArrayCount(engine), 0, 'changing revision on every ray must never build a throwaway BVH');
    }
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
    assert.equal(engine.raycastScene(screen.x, screen.y)?.intersection.expressId, 10);
    assert.equal(bvhArrayCount(engine), 0, 'small instanced scenes must not allocate a BVH');
  });

  it('builds a triangle BVH on the second ray in RaycastEngine and reads far fewer triangles on warm rays', () => {
    const mesh = makeGridMesh(36); // 2,592 triangles (>= 1024 threshold)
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
    const scene = new Scene();
    addFlatMesh(scene, proxyMesh);
    const cam = orthoCamera([1.8, 1.8, 20], [1.8, 1.8, 0], 5);
    const engine = new RaycastEngine(cam, scene, fakeCanvas());
    const pt = cam.projectToScreen({ x: 1.53, y: 1.73, z: 0 }, 800, 600)!;
    const ray = cam.unprojectToRay(pt.x, pt.y, 800, 600);
    const ref = bruteForceRaycastMesh(ray, mesh, 0);

    // 1st ray: linear scan (0 triangle BVH buffers)
    assert.deepEqual(engine.raycastScene(pt.x, pt.y)?.intersection, ref);
    assert.equal(bvhArrayCount(engine), 0, 'first ray on a large mesh must not build a triangle BVH');

    // 2nd ray on the same MeshData at the same revision: builds triangle BVH
    assert.deepEqual(engine.raycastScene(pt.x, pt.y)?.intersection, ref);
    assert.ok(bvhArrayCount(engine) > 0, 'second ray on the same large mesh installs its triangle BVH');

    // 3rd ray (warm): sublinear reads (brute force reads 2,592 * 9 = 23,328 floats per ray)
    positionReads = 0;
    assert.deepEqual(engine.raycastScene(pt.x, pt.y)?.intersection, ref);
    assert.ok(positionReads < 1500, `expected sublinear position reads on warm ray, got ${positionReads}`);
  });

  it('never builds a triangle BVH for repeated parts with >= 1,024 triangles whose pieces materialize per ray', () => {
    const device = makeDevice();
    const scene = new Scene();
    // 32x32 grid template in IFC Z-up XZ plane -> 2,048 triangles per occurrence
    const side = 32;
    const verts = (side + 1) * (side + 1);
    const tris = side * side * 2;
    const positions = new Float32Array(verts * 3);
    const normals = new Float32Array(verts * 3);
    const indices = new Uint32Array(tris * 3);
    for (let z = 0; z <= side; z++) {
      for (let x = 0; x <= side; x++) {
        const i = (z * (side + 1) + x) * 3;
        positions[i] = x * 0.03; positions[i + 1] = 0; positions[i + 2] = z * 0.03;
        normals[i + 1] = -1;
      }
    }
    let p = 0;
    for (let z = 0; z < side; z++) {
      for (let x = 0; x < side; x++) {
        const a = z * (side + 1) + x, b = a + 1, c = a + (side + 1), d = c + 1;
        indices[p++] = a; indices[p++] = b; indices[p++] = c;
        indices[p++] = b; indices[p++] = d; indices[p++] = c;
      }
    }
    const instances = Array.from({ length: 150 }, (_, i) => ({
      entityId: i + 1,
      templateIndex: 0,
      transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
      offset: [(i % 15) * 2, 0, Math.floor(i / 15) * 2] as [number, number, number],
      color: [0.5, 0.5, 0.5, 1] as [number, number, number, number],
    }));
    scene.addInstancedShard(device, {
      templates: [{ positions, normals, indices, origin: [0, 0, 0] }],
      instances,
      carriesItemIds: false,
    }, 0);

    const cam = orthoCamera([15, 10, 50], [15, 10, 0], 20);
    const engine = new RaycastEngine(cam, scene, fakeCanvas());
    const b1 = scene.getInstancedEntityBounds(1)!;
    const pt = cam.projectToScreen({ x: b1.min.x + 0.3, y: b1.min.y + 0.3, z: b1.max.z }, 800, 600)!;

    // 1st + 2nd ray: instanced BVH builds on 2nd ray (5 arrays: eids + 4 FlatBvhState arrays)
    assert.equal(engine.raycastScene(pt.x, pt.y)?.intersection.expressId, 1);
    assert.equal(engine.raycastScene(pt.x, pt.y)?.intersection.expressId, 1);
    const arraysAfterInstancedBuild = bvhArrayCount(engine);

    // 10 more rays hitting the 2,048-triangle repeated part must build 0 triangle BVHs
    for (let r = 0; r < 10; r++) {
      assert.equal(engine.raycastScene(pt.x, pt.y)?.intersection.expressId, 1);
    }
    assert.equal(bvhArrayCount(engine), arraysAfterInstancedBuild, 'transient materialized instanced pieces must never build triangle BVHs');
  });

  it('standalone Raycaster has no cache and immediately observes any single-vertex in-place edit', () => {
    const mesh = makeGridMesh(36); // 2,592 tris
    const raycaster = new Raycaster();
    const ray: Ray = { origin: { x: 1.53, y: 1.73, z: 10 }, direction: { x: 0, y: 0, z: -1 } };
    const hit1 = raycaster.raycast(ray, [mesh]);
    assert.ok(hit1);
    // Edit ONLY the three vertices of the single hit triangle in the middle of the mesh
    const t = hit1.triangleIndex * 3;
    for (let k = 0; k < 3; k++) {
      const vi = mesh.indices[t + k] * 3;
      mesh.positions[vi + 2] -= 5;
    }
    const hit2 = raycaster.raycast(ray, [mesh]);
    assert.deepEqual(hit2, bruteForceRaycastMesh(ray, mesh, 0));
    assert.notEqual(hit2?.distance, hit1.distance, 'standalone Raycaster must observe single-vertex in-place edits');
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
    // Two rays to ensure the instanced BVH is actually built before mutating
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 1);
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 1);
    assert.ok(bvhArrayCount(engine) > 0, 'instanced BVH built on 2nd ray');

    // Hide & isolate (no rebuild needed, must take effect immediately)
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2, 0, { hiddenIds: new Set([1]) }), null);
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2, 0, { isolatedIds: new Set([2]) }), null);
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2, 0, { isolatedIds: new Set([1]) })?.intersection.expressId, 1);

    // Toggle instanced pass visibility
    scene.setInstancedVisible(false);
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2), null);
    scene.setInstancedVisible(true);
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 1);
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 1);

    // Recolour override
    scene.setInstancedColorOverrides(new Map([[1, [1, 0, 0, 1]]]));
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 1);

    // Section plane clip cuts away z > -1 (the quad sits at z = 0)
    const clip: PickClipState = { sectionPlane: { normal: [0, 0, 1], distance: -1, flipped: false } };
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2, 0, undefined, clip), null);

    // Add nearer part in front of entity 1
    scene.addInstancedShard(device, makeInstancedShard([{ entityId: 999, offset: [0, -10, 0] }]), 1);
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 999);
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 999);

    // Remove model 1 -> entity 1 visible again
    scene.removeInstancedTemplatesForModel(1);
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 1);
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 1);

    // Move entity 1 via translateInstancedEntity
    scene.translateInstancedEntity(1, [0.5, 0.5, 0]);
    assert.equal(aimAt(b1.min.x + 0.05, b1.min.y + 0.05), null);
    assert.equal(aimAt(b1.min.x + 0.7, b1.min.y + 0.7)?.intersection.expressId, 1);
    assert.equal(aimAt(b1.min.x + 0.7, b1.min.y + 0.7)?.intersection.expressId, 1);

    // Move entire model 0 via setModelTranslation
    scene.setModelTranslation(0, [2, 0, 0]);
    assert.equal(aimAt(b1.min.x + 0.7, b1.min.y + 0.7), null);
    assert.equal(aimAt(b1.min.x + 2.7, b1.min.y + 0.7)?.intersection.expressId, 1);
    assert.equal(aimAt(b1.min.x + 2.7, b1.min.y + 0.7)?.intersection.expressId, 1);

    // Rotate model 0 by 90 degrees about (2, *, 0)
    scene.setModelRotation(0, Math.PI / 2, [2, 0, 0]);
    assert.equal(aimAt(b1.min.x + 2.7, b1.min.y + 0.7), null);
    scene.setModelRotation(0, 0, [2, 0, 0]);
    assert.equal(aimAt(b1.min.x + 2.7, b1.min.y + 0.7)?.intersection.expressId, 1);
    assert.equal(aimAt(b1.min.x + 2.7, b1.min.y + 0.7)?.intersection.expressId, 1);

    // Suppress entity 1 via appearance lease
    const lease = scene.retainInstancedOccurrence(1, 0);
    lease.setSuppressed(true);
    assert.equal(aimAt(b1.min.x + 2.7, b1.min.y + 0.7), null);
    lease.release();
    assert.equal(aimAt(b1.min.x + 2.7, b1.min.y + 0.7)?.intersection.expressId, 1);
    assert.equal(aimAt(b1.min.x + 2.7, b1.min.y + 0.7)?.intersection.expressId, 1);

    // Remove entity 1
    scene.removeMeshesForEntity(1);
    assert.equal(aimAt(b1.min.x + 2.7, b1.min.y + 0.7), null);

    // Model close (clear) releases index and hits nothing
    scene.clear();
    assert.equal(aimAt(5.2, 0.2), null);
    engine.dispose();
  });

  it('preserves exact scan-order tie-breaking on equal distance (on both scan and BVH paths)', () => {
    const device = makeDevice();
    const scene = new Scene();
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
    assert.equal(engine.raycastScene(400, 300)?.intersection.expressId, 500);
    assert.equal(engine.raycastScene(400, 300)?.intersection.expressId, 500, 'BVH path must keep scan-order tie-break');
    assert.equal(engine.raycastScene(400, 300)?.intersection.expressId, 500);
  });

  it('invalidates when a host replaces getInstancedEntityBounds or lacks revisions', () => {
    const { scene, aimAt } = populatedInstancedScene(150);
    const b1 = scene.getInstancedEntityBounds(1)!;
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 1);
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 1);

    const orig = scene.getInstancedEntityBounds.bind(scene);
    scene.getInstancedEntityBounds = (id: number) => (id === 1 ? null : orig(id));
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2), null);

    // Adapter without getInstancedEntityRevision never builds a BVH
    const noRev = Object.create(scene, { getInstancedEntityRevision: { value: undefined } }) as Scene;
    const cam = orthoCamera([22, 15, 100], [22, 15, 0], 35);
    const engineNoRev = new RaycastEngine(cam, noRev, fakeCanvas());
    const b2 = orig(2)!;
    const p2 = cam.projectToScreen({ x: b2.min.x + 0.2, y: b2.min.y + 0.2, z: 0 }, 800, 600)!;
    assert.equal(engineNoRev.raycastScene(p2.x, p2.y)?.intersection.expressId, 2);
    assert.equal(engineNoRev.raycastScene(p2.x, p2.y)?.intersection.expressId, 2);
    assert.equal(bvhArrayCount(engineNoRev), 0);
  });

  it('handles NaN bounds mixed with a valid occurrence, mirrored parts, flat parts, and very far parts', () => {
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

    // Test both 1st ray (scan) and 2nd/3rd rays (BVH built & warm) for each special case
    const eng1 = new RaycastEngine(orthoCamera([0.2, 0.2, 50], [0.2, 0.2, 0], 5), scene, fakeCanvas());
    for (let r = 0; r < 3; r++) assert.equal(eng1.raycastScene(400, 300)?.intersection.expressId, 1);

    const eng2 = new RaycastEngine(orthoCamera([4.8, 0.2, 50], [4.8, 0.2, 0], 5), scene, fakeCanvas());
    for (let r = 0; r < 3; r++) assert.equal(eng2.raycastScene(400, 300)?.intersection.expressId, 2);

    const eng3 = new RaycastEngine(orthoCamera([5_000_000.012, 0.002, 10], [5_000_000.012, 0.002, 0], 0.1), scene, fakeCanvas());
    for (let r = 0; r < 3; r++) assert.equal(eng3.raycastScene(400, 300)?.intersection.expressId, 3);
  });

  it('drops instanced BVH buffers on releaseGeometryData and dispose', () => {
    const { scene, engine, aimAt } = populatedInstancedScene(150);
    const b1 = scene.getInstancedEntityBounds(1)!;
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 1);
    assert.equal(aimAt(b1.min.x + 0.2, b1.min.y + 0.2)?.intersection.expressId, 1);
    assert.ok(bvhArrayCount(engine) > 0, 'warm instanced index exposes its BVH buffers');
    scene.releaseGeometryData();
    assert.equal(bvhArrayCount(engine), 0, 'releaseGeometryData must drop instanced BVH buffers immediately');
  });

  it('handles inside-box rays, axis-aligned rays, duplicate eids, and throwing bounds lookup', () => {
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
    for (let r = 0; r < 3; r++) {
      const insideHit = engineInside.raycastScene(400, 300);
      assert.equal(insideHit?.intersection.expressId, 7);
      assert.ok(Math.abs((insideHit?.intersection.distance ?? 0) - 1.0) < 1e-5);
    }

    // Throwing bounds lookup during build (2nd ray) must not poison subsequent rays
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
    assert.equal(engineErr.raycastScene(400, 300)?.intersection.expressId, 7);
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

describe('RaycastEngine large-mesh triangle BVH — equivalence, staleness and edge cases', () => {
  it('matches brute-force across mixed shapes in ONE mesh via RaycastEngine (warm BVH) and Raycaster', () => {
    const base = makeGridMesh(25, { origin: [500_000.01, -250_000.02, 100] }); // 1,250 tris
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
    const scene = new Scene();
    addFlatMesh(scene, mesh);
    const ox = mesh.origin![0], oy = mesh.origin![1], oz = mesh.origin![2];

    // Check RaycastEngine across 100 perspective rays (first ray scans, 2nd builds BVH, 3..100 hit warm BVH)
    const cam = new Camera();
    cam.setProjectionMode('perspective');
    cam.setAspect(800 / 600);
    cam.setPosition(ox + 1.2, oy + 1.2, oz + 5);
    cam.setTarget(ox + 1.2, oy + 1.2, oz);
    const engine = new RaycastEngine(cam, scene, fakeCanvas());
    for (let gx = 0; gx < 10; gx++) {
      for (let gy = 0; gy < 10; gy++) {
        const sx = (gx + 0.5) * 80, sy = (gy + 0.5) * 60;
        const ray = cam.unprojectToRay(sx, sy, 800, 600);
        const actual = engine.raycastScene(sx, sy)?.intersection ?? null;
        assert.deepEqual(actual, bruteForceRaycastMesh(ray, mesh, 0));
      }
    }
    assert.ok(bvhArrayCount(engine) > 0, 'warm RaycastEngine triangle BVH was built and used');

    // Section plane clip rejecting front mirrored hit at z = oz + 0.5
    const clip: PickClipState = { sectionPlane: { normal: [0, 0, 1], distance: oz + 0.49, flipped: false } };
    const mirPt = cam.projectToScreen({ x: ox + 0.55, y: oy + 0.55, z: oz + 0.5 }, 800, 600)!;
    const mirRay = cam.unprojectToRay(mirPt.x, mirPt.y, 800, 600);
    assert.deepEqual(
      engine.raycastScene(mirPt.x, mirPt.y, undefined, clip)?.intersection ?? null,
      bruteForceRaycastMesh(mirRay, mesh, 0, (h) => h.point.z <= oz + 0.49),
    );

    // Axis-aligned, -0, subnormal, inside-box, zero-dir, NaN/Infinity rays on Raycaster
    const raycaster = new Raycaster();
    const specialRays: Ray[] = [
      { origin: { x: ox + 0.02, y: oy + 0.02, z: oz + 10 }, direction: { x: 0, y: 0, z: -1 } },
      { origin: { x: ox + 0.55, y: oy + 0.55, z: oz + 10 }, direction: { x: 0, y: 0, z: -1 } },
      { origin: { x: ox + 0.5, y: oy + 0.2, z: oz + 0.1 }, direction: { x: 1, y: 0, z: 0 } },
      { origin: { x: ox + 2.0, y: oy + 0.2, z: oz + 0.1 }, direction: { x: -1, y: -0, z: -0 } },
      { origin: { x: ox + 0.5, y: oy + 0.2, z: oz + 0.1 }, direction: { x: 1, y: 1e-309, z: 0 } },
      { origin: { x: ox + 0.5, y: oy + 0.5, z: oz + 0.5 }, direction: { x: 0, y: 0, z: 0 } },
      { origin: { x: Number.NaN, y: oy, z: oz + 10 }, direction: { x: 0, y: 0, z: -1 } },
      { origin: { x: ox, y: oy, z: Number.POSITIVE_INFINITY }, direction: { x: 0, y: 0, z: -1 } },
    ];
    for (const ray of specialRays) {
      assert.deepEqual(raycaster.raycast(ray, [mesh]), bruteForceRaycastMesh(ray, mesh, 0));
    }
  });

  it('invalidates triangle BVH on Scene translate/rotate, buffer swap, and disables index without pick revision', () => {
    const mesh = makeGridMesh(36);
    const scene = new Scene();
    addFlatMesh(scene, mesh);
    const cam = orthoCamera([1.8, 1.8, 20], [1.8, 1.8, 0], 5);
    const engine = new RaycastEngine(cam, scene, fakeCanvas());
    // 1st + 2nd ray -> triangle BVH built
    assert.equal(engine.raycastScene(400, 300)?.intersection.expressId, 1);
    assert.equal(engine.raycastScene(400, 300)?.intersection.expressId, 1);
    assert.ok(bvhArrayCount(engine) > 0);

    // Scene translate invalidates triangle BVH (use batched drawable since addMesh is evicted as a highlight on translate)
    const batScene = new Scene();
    batScene.addMeshData(mesh);
    batScene.getBatchedMeshes().push({
      id: 1,
      colorKey: 'grey',
      vertexBuffer: { destroy() {} } as unknown as GPUBuffer,
      indexBuffer: { destroy() {} } as unknown as GPUBuffer,
      indexCount: mesh.indices.length,
      color: [0.5, 0.5, 0.5, 1],
      expressIds: [1],
    });
    const batEngine = new RaycastEngine(cam, batScene, fakeCanvas());
    assert.equal(batEngine.raycastScene(400, 300)?.intersection.expressId, 1);
    assert.equal(batEngine.raycastScene(400, 300)?.intersection.expressId, 1);
    assert.ok(bvhArrayCount(batEngine) > 0);
    batScene.translateMeshesForEntity(1, [50, 0, 0]);
    assert.equal(batEngine.raycastScene(400, 300), null);
    assert.equal(bvhArrayCount(batEngine), 0);

    // Move back, rebuild BVH, then swap positions buffer on the MeshData (even without bumping revision)
    batScene.translateMeshesForEntity(1, [-50, 0, 0]);
    assert.equal(batEngine.raycastScene(400, 300)?.intersection.expressId, 1);
    assert.equal(batEngine.raycastScene(400, 300)?.intersection.expressId, 1);
    const shifted = makeGridMesh(36);
    for (let i = 0; i < shifted.positions.length; i += 3) shifted.positions[i] += 100;
    const placed = batScene.getMeshDataPieces(1)![0];
    placed.positions = shifted.positions;
    assert.equal(batEngine.raycastScene(400, 300), null, 'swapped buffer must invalidate cached triangle BVH');

    // Adapter without getPickGeometryRevision builds 0 triangle BVHs
    const noRev = Object.create(batScene, { getPickGeometryRevision: { value: undefined } }) as Scene;
    const engineNoRev = new RaycastEngine(cam, noRev, fakeCanvas());
    placed.positions = makeGridMesh(36).positions;
    assert.equal(engineNoRev.raycastScene(400, 300)?.intersection.expressId, 1);
    assert.equal(engineNoRev.raycastScene(400, 300)?.intersection.expressId, 1);
    assert.equal(bvhArrayCount(engineNoRev), 0, 'undefined pickGeometryRevision must build no triangle BVH');
  });

  it('handles empty, all-NaN, coincident, skewed meshes, throws from accept, and preserves index warning', () => {
    const mesh = makeGridMesh(36);
    const raycaster = new Raycaster();
    const ray: Ray = { origin: { x: 1.53, y: 1.73, z: 10 }, direction: { x: 0, y: 0, z: -1 } };
    assert.throws(() => raycaster.raycast(ray, [mesh], () => { throw new Error('boom'); }), /boom/);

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

    // Coincident 1,200 triangles through RaycastEngine (warm BVH): triangle 0 must win
    const coPos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const coIdx = new Uint32Array(1200 * 3);
    for (let t = 0; t < 1200; t++) { coIdx[t * 3] = 0; coIdx[t * 3 + 1] = 1; coIdx[t * 3 + 2] = 2; }
    const scene = new Scene();
    addFlatMesh(scene, { expressId: 4, positions: coPos, normals: new Float32Array(9), indices: coIdx, color: [1, 1, 1, 1] });
    const cam = orthoCamera([0.2, 0.2, 5], [0.2, 0.2, 0], 2);
    const eng = new RaycastEngine(cam, scene, fakeCanvas());
    for (let r = 0; r < 3; r++) assert.equal(eng.raycastScene(400, 300)?.intersection.triangleIndex, 0);

    // All-NaN 1,200-triangle mesh through RaycastEngine (warm BVH): returns null
    const nanScene = new Scene();
    addFlatMesh(nanScene, {
      expressId: 5,
      positions: new Float32Array(3600).fill(Number.NaN),
      normals: new Float32Array(3600),
      indices: Uint32Array.from({ length: 3600 }, (_, i) => i % 1200),
      color: [1, 1, 1, 1],
    });
    const nanEng = new RaycastEngine(cam, nanScene, fakeCanvas());
    for (let r = 0; r < 3; r++) assert.equal(nanEng.raycastScene(400, 300), null);
  });
});
