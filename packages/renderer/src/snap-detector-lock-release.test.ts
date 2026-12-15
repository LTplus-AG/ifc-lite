/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import type { Intersection, Vec3 } from './raycaster.js';
import { SnapDetector, SnapType } from './snap-detector.js';

/**
 * The face/vertex fallback of `detectMagneticSnap` and the escape threshold of a held lock, through
 * the public detector only. Pinned when `snap-detector.ts` was split into modules (#13378), where the
 * two fallbacks became one helper taking the lock-release signal.
 *
 * Fixture: one unit square on the y = 0 plane (x, z in [0, 1]), seen from 5 m straight above. At that
 * distance the 20 px snap radius is ~0.104 m, so the edge attraction zone is ~0.311 m, a free lock
 * escapes beyond ~0.259 m and a full-strength (1.5) lock beyond ~0.453 m. A cursor 0.4 m from the
 * z = 0 edge is therefore out of reach of every edge, yet still inside a full-strength lock.
 */

const CAMERA = { position: { x: 0.5, y: 5, z: 0.5 }, fov: Math.PI / 4 };
const SCREEN_H = 800;
const RAY = { origin: CAMERA.position, direction: { x: 0, y: -1, z: 0 } };
const NO_LOCK = { edge: null, meshExpressId: null, lockStrength: 0 };
const Z0_EDGE = { v0: { x: 0, y: 0, z: 0 }, v1: { x: 1, y: 0, z: 0 } };

function unitSquare(): MeshData {
  // Two unwelded triangles, as the wasm mesher emits them; the shared diagonal is coplanar, so
  // it is not a model edge.
  const tris: Array<[number, number, number]> = [
    [0, 0, 0], [1, 0, 0], [1, 0, 1],
    [0, 0, 0], [1, 0, 1], [0, 0, 1],
  ];
  return {
    expressId: 7,
    positions: new Float32Array(tris.flat()),
    normals: new Float32Array(18),
    indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
    color: [0.5, 0.5, 0.5, 1],
  };
}

function hitAt(x: number, z: number): Intersection {
  return {
    point: { x, y: 0, z },
    normal: { x: 0, y: 1, z: 0 },
    distance: 5,
    meshIndex: 0,
    triangleIndex: 0,
    expressId: 7,
    barycentricCoord: { u: 1, v: 0, w: 0 },
  };
}

function near(a: Vec3 | undefined, b: Vec3): boolean {
  return a !== undefined && Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6 && Math.abs(a.z - b.z) < 1e-6;
}

test('with no lock and no edge in reach, the face fallback neither locks nor releases', () => {
  const result = new SnapDetector().detectMagneticSnap(RAY, [unitSquare()], hitAt(0.5, 0.5), CAMERA, SCREEN_H, NO_LOCK);
  assert.equal(result.snapTarget?.type, SnapType.FACE);
  assert.equal(result.edgeLock.edge, null);
  assert.equal(result.edgeLock.shouldLock, false);
  assert.equal(result.edgeLock.shouldRelease, false, 'nothing was held, so there is nothing to release');
});

test('a lock the cursor escaped, with no edge in reach, falls back to the face AND reports the release', () => {
  const lock = { edge: Z0_EDGE, meshExpressId: 7, lockStrength: 0 };
  const result = new SnapDetector().detectMagneticSnap(RAY, [unitSquare()], hitAt(0.5, 0.4), CAMERA, SCREEN_H, lock);
  assert.equal(result.snapTarget?.type, SnapType.FACE);
  assert.equal(result.edgeLock.shouldLock, false);
  assert.equal(result.edgeLock.shouldRelease, true, 'the caller must drop the escaped lock');
});

test('a full-strength lock holds the same cursor that escapes a fresh one', () => {
  const lock = { edge: Z0_EDGE, meshExpressId: 7, lockStrength: 1.5 };
  const result = new SnapDetector().detectMagneticSnap(RAY, [unitSquare()], hitAt(0.5, 0.4), CAMERA, SCREEN_H, lock);
  assert.equal(result.snapTarget?.type, SnapType.EDGE);
  assert.ok(near(result.snapTarget?.position, { x: 0.5, y: 0, z: 0 }), 'the cursor slides on the locked edge');
  assert.equal(result.edgeLock.shouldLock, true);
  assert.equal(result.edgeLock.shouldRelease, false);
  assert.ok(Math.abs(result.edgeLock.edgeT - 0.5) < 1e-6);
});

test('a lock held on another mesh is not maintained and not reported as released', () => {
  const lock = { edge: Z0_EDGE, meshExpressId: 99, lockStrength: 1.5 };
  const result = new SnapDetector().detectMagneticSnap(RAY, [unitSquare()], hitAt(0.5, 0.4), CAMERA, SCREEN_H, lock);
  assert.equal(result.snapTarget?.type, SnapType.FACE);
  assert.equal(result.edgeLock.shouldRelease, false);
});

test('with edge snapping off, the fallback always releases, even next to an edge', () => {
  const lock = { edge: Z0_EDGE, meshExpressId: 7, lockStrength: 1.5 };
  const result = new SnapDetector().detectMagneticSnap(
    RAY, [unitSquare()], hitAt(0.5, 0.05), CAMERA, SCREEN_H, lock, { snapToEdges: false },
  );
  assert.equal(result.snapTarget?.type, SnapType.FACE);
  assert.equal(result.edgeLock.edge, null);
  assert.equal(result.edgeLock.shouldLock, false);
  assert.equal(result.edgeLock.shouldRelease, true);
});

test('an edge in reach is acquired as a lock', () => {
  const result = new SnapDetector().detectMagneticSnap(RAY, [unitSquare()], hitAt(0.5, 0.1), CAMERA, SCREEN_H, NO_LOCK);
  assert.equal(result.snapTarget?.type, SnapType.EDGE);
  assert.ok(near(result.snapTarget?.position, { x: 0.5, y: 0, z: 0 }));
  assert.equal(result.edgeLock.shouldLock, true);
  assert.equal(result.edgeLock.shouldRelease, false);
  assert.equal(result.edgeLock.meshExpressId, 7);
});

test('detectSnapTarget ranks vertex over edge over face, whatever the confidence', () => {
  const detector = new SnapDetector();
  const atCorner = detector.detectSnapTarget(RAY, [unitSquare()], hitAt(0.01, 0.01), CAMERA, SCREEN_H);
  assert.equal(atCorner?.type, SnapType.VERTEX);
  assert.ok(near(atCorner?.position, { x: 0, y: 0, z: 0 }));

  const nearEdge = detector.detectSnapTarget(RAY, [unitSquare()], hitAt(0.5, 0.05), CAMERA, SCREEN_H);
  assert.equal(nearEdge?.type, SnapType.EDGE);
  assert.ok(near(nearEdge?.position, { x: 0.5, y: 0, z: 0 }));

  const midFace = detector.detectSnapTarget(RAY, [unitSquare()], hitAt(0.5, 0.5), CAMERA, SCREEN_H);
  assert.equal(midFace?.type, SnapType.FACE);

  // `accept` filters before ranking, so a rejected vertex hands the win to the edge.
  const noVertex = detector.detectSnapTarget(
    RAY, [unitSquare()], hitAt(0.01, 0.01), CAMERA, SCREEN_H, {}, (t) => t.type !== SnapType.VERTEX,
  );
  assert.equal(noVertex?.type, SnapType.EDGE);
});
