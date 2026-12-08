/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The screen-corner occlusion rule (#12130). A candidate is judged against the
 * plane of the surface under the cursor: behind it is hidden however thin the
 * surface is, on it is in view however flat the angle, and in front of it the
 * depth along the cursor ray still decides.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { RaycastEngine } from './raycast-engine.js';
import { Camera } from './camera.js';
import { Scene } from './scene.js';
import { ManualIdleHost } from './snap-idle-test-host.js';
import { cornerOcclusion, type VisibilityProbe } from './snap-corner-occlusion.js';
import type { Mesh } from './types.js';

(globalThis as Record<string, unknown>).GPUBufferUsage = { COPY_DST: 1, INDEX: 2, VERTEX: 4 };

type V3 = [number, number, number];

function makeBox(expressId: number, min: V3, max: V3): MeshData {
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
  return { expressId, modelIndex: 0, positions, normals: new Float32Array(24), indices, color: [1, 1, 1, 1] };
}

function sceneWith(...boxes: MeshData[]): Scene {
  const scene = new Scene();
  for (const box of boxes) {
    scene.addMeshData(box);
    scene.addMesh({
      expressId: box.expressId, modelIndex: 0,
      vertexBuffer: { destroy() {} } as GPUBuffer, indexBuffer: { destroy() {} } as GPUBuffer,
      indexCount: box.indices.length, transform: { m: new Float32Array(16) }, color: box.color,
    } as Mesh);
  }
  return scene;
}

const canvas = { width: 800, height: 600, getBoundingClientRect: () => ({ width: 800, height: 600 }) } as unknown as HTMLCanvasElement;
const lock = { edge: null, meshExpressId: null, lockStrength: 0 };

function pickNear(scene: Scene, camera: Camera, corner: { x: number; y: number; z: number }, offset: { x: number; y: number },
  prepare?: (engine: RaycastEngine, cursor: { x: number; y: number }) => void) {
  const at = camera.projectToScreen(corner, 800, 600)!;
  const host = new ManualIdleHost();
  const engine = new RaycastEngine(camera, scene, canvas);
  prepare?.(engine, { x: at.x + offset.x, y: at.y + offset.y });
  const options = { snapOptions: { snapToVertices: true, snapToEdges: true, snapToFaces: true,
    screenCornerSnap: { settleMs: 0, idleHost: host } } };
  const run = () => engine.raycastSceneMagnetic(at.x + offset.x, at.y + offset.y, lock, options);
  run();
  host.drain();
  return run();
}

function perspective(height: number, distance: number): Camera {
  const camera = new Camera();
  camera.setAspect(800 / 600);
  camera.setProjectionMode('perspective');
  camera.setPosition(0, height, distance);
  camera.setTarget(0, 0, 0);
  camera.setUp(0, 1, 0);
  return camera;
}

describe('screen-corner occlusion against the surface under the cursor (#12130)', () => {
  it('a corner behind a wall thinner than the old depth slack is not offered', () => {
    // Looking down -z from z = 50: the wall's front face is at z = 6 (hit depth 44, old slack 0.49).
    const camera = new Camera();
    camera.setAspect(800 / 600);
    camera.setProjectionMode('orthographic');
    camera.setOrthoSize(20);
    camera.setPosition(0, 0, 50);
    camera.setTarget(0, 0, 0);
    camera.setUp(0, 1, 0);
    const wall = makeBox(1, [-8, -8, 5.9], [8, 8, 6]);
    const behind = makeBox(2, [-2, -2, 5.6], [0, 0, 5.8]);
    const result = pickNear(sceneWith(wall, behind), camera, { x: 0, y: 0, z: 5.8 }, { x: 3, y: 3 });
    assert.equal(result.intersection?.expressId, 1, 'the cursor is on the wall');
    assert.notEqual(result.snapTarget?.expressId, 2, 'a corner 0.2 behind the wall face was offered');
  });

  it('a floor corner in plain view at a flat angle is offered', () => {
    // A 40 m floor seen at about 7 degrees: the cursor rests on the floor 4 px in front of its far corner.
    const camera = perspective(5, 40);
    const floor = makeBox(1, [-20, -0.3, -20], [20, 0, 20]);
    const result = pickNear(sceneWith(floor), camera, { x: 20, y: 0, z: -20 }, { x: -2, y: 4 });
    assert.equal(result.intersection?.expressId, 1, 'the cursor is on the floor');
    assert.equal(result.snapTarget?.type, 'vertex', 'the far floor corner was rejected as hidden');
    assert.deepEqual(result.snapTarget?.position, { x: 20, y: 0, z: -20 });
  });

  it('a released scene read back for the cursor ray alone casts no visibility ray elsewhere: the depth rule stands', () => {
    // As above, but with readback coverage for the cursor: a ray through the far corner could miss released surfaces.
    const floor = makeBox(1, [-20, -0.3, -20], [20, 0, 20]);
    const result = pickNear(sceneWith(floor), perspective(5, 40), { x: 20, y: 0, z: -20 }, { x: -2, y: 4 },
      (engine, cursor) => engine.setReadbackMeshes([], cursor));
    assert.equal(result.intersection?.expressId, 1, 'the cursor is on the floor');
    assert.notEqual(result.snapTarget?.type, 'vertex', 'a resident-only ray outside the readback coverage decided the corner');
  });

  it('above the surface under the cursor, the depth along the cursor ray still decides', () => {
    // The cursor is on the floor just in front of a 2 m wall; a box 5 cm above the floor stands behind the wall.
    const camera = perspective(8, 30);
    const floor = makeBox(1, [-20, -0.3, -20], [20, 0, 20]);
    const wall = makeBox(2, [-20, 0, -0.2], [20, 2, 0]);
    const behind = makeBox(3, [-1, 0.05, -3], [1, 1, -1]);
    const result = pickNear(sceneWith(floor, wall, behind), camera, { x: 1, y: 0.05, z: -1 }, { x: 0, y: 8 });
    assert.equal(result.intersection?.expressId, 1, 'the cursor is on the floor');
    assert.notEqual(result.snapTarget?.expressId, 3, 'a corner behind the wall was offered');
  });
});

describe('the occlusion rule itself (#12130 review cases)', () => {
  // Camera at (0, -5, 3), z up, looking at the cursor's hit point.
  const eye = { x: 0, y: -5, z: 3 };
  const rule = (target: { x: number; y: number; z: number }, normal: { x: number; y: number; z: number }, probe?: VisibilityProbe,
    tolerance?: number) => {
    const v = { x: target.x - eye.x, y: target.y - eye.y, z: target.z - eye.z };
    const distance = Math.hypot(v.x, v.y, v.z);
    const ray = { origin: eye, direction: { x: v.x / distance, y: v.y / distance, z: v.z / distance } };
    return cornerOcclusion(ray, { distance, normal, expressId: 1 }, { occlusionTolerance: tolerance }, probe)!;
  };
  const up = { x: 0, y: 0, z: 1 };

  it('lets a ray decide a corner behind the hit plane that the depth rule shows (a stair nosing, a thin wall)', () => {
    // Cursor on a tread 2 cm behind its nosing; the riser foot of the next element is below the tread plane.
    const reached: VisibilityProbe = () => ({ hit: 5.83, depth: 5.83 });
    const blocked: VisibilityProbe = () => ({ hit: 5.7, depth: 5.83 });
    assert.equal(rule({ x: 0, y: 0.02, z: 0.2 }, up, reached)(0.05, 0, 0, 2), false, 'a riser foot in view was hidden');
    assert.equal(rule({ x: 0, y: 0.02, z: 0.2 }, up, blocked)(0.05, 0, 0, 2), true, 'a corner behind the surface was offered');
    assert.equal(rule({ x: 0, y: 0.02, z: 0.2 }, up)(0.05, 0, 0, 2), false, 'without a ray the depth rule (main) stands');
  });

  it('spends no ray on a corner behind the hit plane but nearer than the hit: the depth rule shows it', () => {
    let casts = 0;
    const hidden = rule({ x: 0, y: 2, z: 0 }, up, () => { casts++; return { hit: 0, depth: 10 }; });
    assert.equal(hidden(0, 1, -0.1, 2), false);
    assert.equal(casts, 0);
  });

  it('keeps the hit element\'s own vertices behind its facet (a faceted column)', () => {
    const r = 0.2, at = (deg: number) => ({ x: r * Math.sin(deg * Math.PI / 180), y: -r * Math.cos(deg * Math.PI / 180), z: 1 });
    // A ray that would call it blocked: only the exemption keeps the plane verdict from asking it.
    let casts = 0;
    const hidden = rule({ x: 0, y: -r * Math.cos(11.25 * Math.PI / 180), z: 1 }, { x: 0, y: -1, z: 0 },
      () => { casts++; return { hit: 0, depth: 10 }; });
    const v = at(33.75);
    assert.equal(hidden(v.x, v.y, v.z, 1), false, 'the column\'s own vertex behind the hit facet was hidden');
    assert.equal(casts, 0, 'a ray was spent on the hit element\'s own vertex');
  });

  it('offers a coplanar corner beyond the depth slack only when a ray through it reaches it', () => {
    // Cursor on the floor at y = 2; a floor corner at y = 3.5, far past the 0.05 + 1 % slack along the ray.
    let casts = 0;
    const blocked: VisibilityProbe = () => { casts++; return { hit: 9, depth: 10 }; };
    const clear: VisibilityProbe = () => { casts++; return { hit: 10, depth: 10 }; };
    assert.equal(rule({ x: 0, y: 2, z: 0 }, up, blocked)(0, 3.5, 0, 2), true, 'a corner behind a wall on the same floor was offered');
    assert.equal(rule({ x: 0, y: 2, z: 0 }, up, clear)(0, 3.5, 0, 2), false, 'a floor corner in view was rejected');
    assert.equal(rule({ x: 0, y: 2, z: 0 }, up)(0, 3.5, 0, 2), true, 'without a probe the depth rule stands');
    assert.equal(casts, 2);
  });

  it('casts at most four rays per pick and each point once; past that the depth rule stands', () => {
    let casts = 0;
    const hidden = rule({ x: 0, y: 2, z: 0 }, up, () => { casts++; return { hit: 10, depth: 10 }; });
    assert.equal(hidden(0, 3.5, 0, 2), false);
    assert.equal(hidden(0, 3.5, 0, 2), false);
    assert.equal(casts, 1, 'a repeated point cast a second ray');
    const verdicts = Array.from({ length: 7 }, (_, i) => hidden(0, 3.5 + i, 0, 2));
    assert.equal(hidden(0, 3.5, 0, 2), false, 'a point rayed before the cap lost its verdict once the rays ran out');
    assert.equal(casts, 4, 'the cap is four rays per pick');
    assert.deepEqual(verdicts, [false, false, false, false, true, true, true], 'the fifth candidate on has no ray left');
    // 2 cm under the floor plane but inside the depth slack: main showed it, and so does a pick out of rays.
    assert.equal(hidden(0, 2.05, -0.02, 2), false);
  });

  it('a ray that reaches nothing decides nothing (a released scene serves only the cursor ray)', () => {
    const nothing: VisibilityProbe = () => ({ hit: null, depth: 10 });
    assert.equal(rule({ x: 0, y: 2, z: 0 }, up, nothing)(0, 3.5, 0, 2), true, 'a coplanar corner past the slack came back');
    assert.equal(rule({ x: 0, y: 0.02, z: 0.2 }, up, nothing)(0.05, 0, 0, 2), false, 'a corner the depth rule shows was hidden');
  });

  it('a zero tolerance keeps room for float error off the plane', () => {
    const hidden = rule({ x: 0, y: 2, z: 0 }, up, () => ({ hit: 10, depth: 10 }), 0);
    assert.equal(hidden(1, 3.5, -1e-7, 2), false, 'a float-error offset took the corner off the plane');
  });
});
