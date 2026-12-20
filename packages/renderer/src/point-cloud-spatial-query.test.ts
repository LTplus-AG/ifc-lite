/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Behavioral witness tests for PointCloudSpatialIndex ray marching,
 * padded bounding-box entry, multi-chunk LAS class filtering, accept
 * predicate skipping, georeferenced rebasing, and disposal, exercised
 * exclusively through `pointcloud/point-cloud-spatial-index.ts`.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PointCloudSpatialIndex } from './pointcloud/point-cloud-spatial-index.js';
import type { Vec3 } from './raycaster.js';

const POS_Z_DIR: Vec3 = { x: 0, y: 0, z: 1 };
const flatTolerance = (radius: number) => () => radius;

describe('PointCloudSpatialIndex DDA ray query helpers', () => {
  it('pads the coarse bounding box so rays within tolerance enter thin wall clouds', () => {
    const idx = new PointCloudSpatialIndex(0.5);
    // Flat vertical line of points at x = 0 so exact AABB has min.x = max.x = 0.
    idx.insertRange(new Float32Array([0, 0, 10, 0, 0, 12]), 2);

    // Ray at x = 0.75 is outside the unpadded x=0 box, yet well within 1.0 m tolerance.
    const hit = idx.queryRay({ x: 0.75, y: 0, z: 0 }, POS_Z_DIR, 100, flatTolerance(1.0));
    assert.ok(hit);
    assert.deepEqual(hit.position, { x: 0, y: 0, z: 10 });
    assert.equal(hit.distance, 10);
  });

  it('resolves points across multiple chunks and filters by multi-word LAS class masks', () => {
    const idx = new PointCloudSpatialIndex(0.5);
    idx.insertRange(new Float32Array([0, 0, 5]), 1, new Uint8Array([2]));
    idx.insertRange(new Float32Array([0, 0, 8]), 1, new Uint8Array([5]));
    idx.insertRange(new Float32Array([0, 0, 12]), 1, new Uint8Array([65]));
    // Classification-free chunks default to class 0.
    idx.insertRange(new Float32Array([0, 0, 15]), 1, null);

    const mask = new Uint32Array(8).fill(0xFFFFFFFF);
    mask[0] &= ~(1 << 2);
    mask[0] &= ~(1 << 5);

    const hitWord2 = idx.queryRay({ x: 0, y: 0, z: 0 }, POS_Z_DIR, 100, flatTolerance(0.2), mask);
    assert.ok(hitWord2);
    assert.equal(hitWord2.distance, 12);
    assert.deepEqual(hitWord2.position, { x: 0, y: 0, z: 12 });

    // Hide class 65 (word 2, bit 1) and verify query falls through to class-0 chunk at z = 15.
    mask[2] &= ~(1 << 1);
    const hitDefaultClass0 = idx.queryRay({ x: 0, y: 0, z: 0 }, POS_Z_DIR, 100, flatTolerance(0.2), mask);
    assert.ok(hitDefaultClass0);
    assert.equal(hitDefaultClass0.distance, 15);
    assert.deepEqual(hitDefaultClass0.position, { x: 0, y: 0, z: 15 });
  });

  it('skips rejected closer points via accept predicate without halting the march', () => {
    const idx = new PointCloudSpatialIndex(0.5);
    idx.insertRange(new Float32Array([0, 0, 4, 0, 0, 9]), 2);

    const hit = idx.queryRay(
      { x: 0, y: 0, z: 0 },
      POS_Z_DIR,
      100,
      flatTolerance(0.2),
      null,
      (point) => point.z > 6,
    );
    assert.ok(hit);
    assert.equal(hit.distance, 9);
    assert.deepEqual(hit.position, { x: 0, y: 0, z: 9 });
  });

  it('rebases cell keys cleanly at georeferenced coordinates and clears state on dispose()', () => {
    const idx = new PointCloudSpatialIndex(0.5);
    const east = 2_600_000;
    const north = 1_200_000;
    idx.insertRange(new Float32Array([east, north, 500, east, north, 504]), 2);

    const hit = idx.queryRay({ x: east, y: north, z: 495 }, POS_Z_DIR, 50, flatTolerance(0.2));
    assert.ok(hit);
    assert.equal(hit.distance, 5);
    assert.deepEqual(hit.position, { x: east, y: north, z: 500 });

    idx.dispose();
    assert.equal(idx.pointCount, 0);
    assert.equal(idx.cellCount, 0);
    assert.equal(idx.getBounds(), null);
    assert.equal(idx.queryRay({ x: east, y: north, z: 495 }, POS_Z_DIR, 50, flatTolerance(0.2)), null);
  });
});
