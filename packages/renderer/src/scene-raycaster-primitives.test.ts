/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  boxFullyClipped,
  clipIsActive,
  clippedBoxEntryDistance,
  pointClipped,
  prepareRayDirInv,
  rayIntersectsBox,
  rayTriangleIntersect,
  type BoundingBox,
} from './scene-raycaster.js';
import type { PickClipState } from './types.js';

describe('scene-raycaster primitives', () => {
  it('detects active clips and applies primary, flipped, extra-plane, and crop-box point clipping', () => {
    assert.equal(clipIsActive(null), false);
    assert.equal(clipIsActive({ clipBox: { min: [0, 0, 0], max: [1, 1, 1], enabled: false } }), false);
    assert.equal(clipIsActive({ sectionPlane: { normal: [0, 0, 1], distance: 2, flipped: false } }), true);
    assert.equal(clipIsActive({ extraPlanes: [{ normal: [1, 0, 0], distance: 1, flipped: false }] }), true);

    const flippedClip: PickClipState = {
      sectionPlane: { normal: [0, 0, 1], distance: 2, flipped: true },
    };
    assert.equal(pointClipped(flippedClip, 0, 0, 1), true, 'flipped plane clips z < distance');
    assert.equal(pointClipped(flippedClip, 0, 0, 3), false, 'flipped plane keeps z > distance');

    const extraAndBox: PickClipState = {
      extraPlanes: [{ normal: [1, 0, 0], distance: 4, flipped: false }],
      clipBox: { min: [-2, -2, -2], max: [5, 2, 2], enabled: true },
    };
    assert.equal(pointClipped(extraAndBox, 4.5, 0, 0), true, 'extra plane discards x > 4');
    assert.equal(pointClipped(extraAndBox, -3, 0, 0), true, 'crop box discards x < -2');
    assert.equal(pointClipped(extraAndBox, 2, 0, 0), false, 'point inside box and visible half-space is kept');
  });

  it('classifies boxFullyClipped across extra planes and crop box bounds', () => {
    const unit: BoundingBox = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
    assert.equal(
      boxFullyClipped({ extraPlanes: [{ normal: [0, 1, 0], distance: -1, flipped: false }] }, unit),
      true,
    );
    assert.equal(
      boxFullyClipped({ clipBox: { min: [2, 0, 0], max: [3, 1, 1], enabled: true } }, unit),
      true,
    );
    assert.equal(
      boxFullyClipped({ clipBox: { min: [0.5, 0.5, 0.5], max: [2, 2, 2], enabled: true } }, unit),
      false,
    );
  });

  it('handles axis-aligned, behind-origin, and clipped boxes in rayIntersectsBox and clippedBoxEntryDistance', () => {
    const box: BoundingBox = { min: { x: 2, y: -1, z: -1 }, max: { x: 4, y: 1, z: 1 } };
    const { rayDirInv, rayDirSign } = prepareRayDirInv({ x: 1, y: 0, z: 0 });
    assert.equal(rayDirInv.y, Infinity);
    assert.equal(rayDirSign[0], 0);
    assert.equal(rayIntersectsBox({ x: 0, y: 0, z: 0 }, rayDirInv, rayDirSign, box), true);
    assert.equal(rayIntersectsBox({ x: 0, y: 2, z: 0 }, rayDirInv, rayDirSign, box), false);
    assert.equal(rayIntersectsBox({ x: 5, y: 0, z: 0 }, rayDirInv, rayDirSign, box), false);

    const neg = prepareRayDirInv({ x: -1, y: -2, z: -4 });
    assert.deepEqual(neg.rayDirSign, [1, 1, 1]);

    // Disjoint crop box returns null; ray originating inside visible box returns 0.
    assert.equal(
      clippedBoxEntryDistance(
        { x: 0, y: 0, z: 0 },
        { x: 1, y: 0, z: 0 },
        rayDirInv,
        rayDirSign,
        box,
        { clipBox: { min: [10, -1, -1], max: [12, 1, 1], enabled: true } },
      ),
      null,
    );
    assert.equal(
      clippedBoxEntryDistance(
        { x: 3, y: 0, z: 0 },
        { x: 1, y: 0, z: 0 },
        rayDirInv,
        rayDirSign,
        box,
        null,
      ),
      0,
    );
  });

  it('intersects triangles accurately and rejects parallel, outside, or behind-ray triangles', () => {
    const v0 = { x: -1, y: -1, z: -5 };
    const v1 = { x: 1, y: -1, z: -5 };
    const v2 = { x: 0, y: 1, z: -5 };

    assert.equal(rayTriangleIntersect({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, v0, v1, v2), 5);
    assert.equal(rayTriangleIntersect({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, v0, v1, v2), null, 'parallel');
    assert.equal(rayTriangleIntersect({ x: 2, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, v0, v1, v2), null, 'outside');
    assert.equal(rayTriangleIntersect({ x: 0, y: 0, z: -10 }, { x: 0, y: 0, z: -1 }, v0, v1, v2), null, 'behind');
  });
});
