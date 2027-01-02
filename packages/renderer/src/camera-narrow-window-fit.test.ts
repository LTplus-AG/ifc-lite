/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { Camera } from './camera.js';
import { fitRendererCameraToView } from './renderer-uploads-and-clouds.js';
import type { Vec3 } from './types.js';

interface Bounds { min: Vec3; max: Vec3 }

const FLAT_SLAB: Bounds = { min: { x: -20, y: -1, z: -20 }, max: { x: 20, y: 1, z: 20 } };
const LONG_SLAB: Bounds = { min: { x: -30, y: -0.5, z: -5 }, max: { x: 30, y: 0.5, z: 5 } };
const TALL_WIDE: Bounds = { min: { x: -10, y: -20, z: -10 }, max: { x: 10, y: 20, z: 10 } };
const TALL_SLIM: Bounds = { min: { x: -4, y: -20, z: -4 }, max: { x: 4, y: 20, z: 4 } };
const HOUSE: Bounds = { min: { x: -14, y: 0, z: -6 }, max: { x: 6, y: 8, z: 10 } };
const CUBE_120: Bounds = { min: { x: -60, y: -60, z: -60 }, max: { x: 60, y: 60, z: 60 } };

function legacyPose(bounds: Bounds, mult: number, ox: number, oy: number, oz: number) {
  const target = {
    x: (bounds.min.x + bounds.max.x) / 2,
    y: (bounds.min.y + bounds.max.y) / 2,
    z: (bounds.min.z + bounds.max.z) / 2,
  };
  const d = Math.max(bounds.max.x - bounds.min.x, bounds.max.y - bounds.min.y, bounds.max.z - bounds.min.z) * mult;
  return { target, position: { x: target.x + d * ox, y: target.y + d * oy, z: target.z + d * oz } };
}

function assertAllCornersInPicture(camera: Camera, bounds: Bounds, width: number, height: number, label: string): void {
  const frame = camera.getRelativeToEyeFrame();
  assert.equal(frame.isAvailable(), true, `${label}: RTE frame must be available`);
  const m = frame.getViewProjection().m;
  for (const x of [bounds.min.x, bounds.max.x]) {
    for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        const s = camera.projectToScreen({ x, y, z }, width, height);
        assert.ok(s !== null, `${label}: corner (${x},${y},${z}) did not project`);
        assert.ok(s.x >= 0 && s.x <= width && s.y >= 0 && s.y <= height, `${label}: (${s.x.toFixed(1)},${s.y.toFixed(1)}) outside ${width}x${height}`);
        const [rx, ry, rz] = frame.worldToRelative([x, y, z]);
        const cx = m[0]! * rx + m[4]! * ry + m[8]! * rz + m[12]!;
        const cy = m[1]! * rx + m[5]! * ry + m[9]! * rz + m[13]!;
        const cz = m[2]! * rx + m[6]! * ry + m[10]! * rz + m[14]!;
        const cw = m[3]! * rx + m[7]! * ry + m[11]! * rz + m[15]!;
        assert.ok(cw > 0 && Math.abs(cx / cw) <= 1 && Math.abs(cy / cw) <= 1 && cz / cw >= 0 && cz / cw <= 1, `${label}: clipped in NDC`);
      }
    }
  }
}

describe('fitToBounds and fitRendererCameraToView narrow-window fitting', () => {
  it('wide and square windows keep main numbers verbatim (position, target, near, far, orthoSize)', () => {
    for (const aspect of [16 / 9, 1]) {
      for (const bounds of [FLAT_SLAB, LONG_SLAB, TALL_WIDE, TALL_SLIM, HOUSE]) {
        for (const [run, exp] of [
          [(c: Camera) => c.fitToBounds(bounds.min, bounds.max), legacyPose(bounds, 2.0, 0.6, 0.5, 0.6)],
          [(c: Camera) => fitRendererCameraToView(bounds, c), legacyPose(bounds, 1.5, 0.5, 0.5, 1.0)],
        ] as const) {
          const camera = new Camera();
          camera.setAspect(aspect);
          run(camera);
          assert.deepStrictEqual(camera.getPosition(), exp.position);
          assert.deepStrictEqual(camera.getTarget(), exp.target);
          const dist = Math.hypot(exp.position.x - exp.target.x, exp.position.y - exp.target.y, exp.position.z - exp.target.z);
          assert.strictEqual(camera.getProjMatrix().m[10], 0);
          assert.strictEqual(camera.getProjMatrix().m[14], Math.fround(Math.max(0.01, dist * 0.001)));
        }
      }
    }

    // Orthographic fits that already fit leave orthoSize and ±500 m depth planes untouched.
    const ortho120 = new Camera();
    ortho120.setAspect(1 / 3);
    ortho120.setProjectionMode('orthographic');
    ortho120.setOrthoSize(400);
    ortho120.fitToBounds(CUBE_120.min, CUBE_120.max);
    assert.deepStrictEqual(ortho120.getPosition(), { x: 144, y: 120, z: 144 });
    assert.deepStrictEqual(ortho120.getTarget(), { x: 0, y: 0, z: 0 });
    assert.strictEqual(ortho120.getOrthoSize(), 400);
    assert.strictEqual(ortho120.getProjMatrix().m[10], Math.fround(1 / 1000));
    assert.strictEqual(ortho120.getProjMatrix().m[14], Math.fround(0.5));

    // Shared orthoHalfHeightFor remains bit-identical for frameBounds.
    const frameOrtho = new Camera();
    frameOrtho.setAspect(16 / 9);
    frameOrtho.setPosition(0, 0, 50);
    frameOrtho.setTarget(0, 0, 0);
    frameOrtho.setProjectionMode('orthographic');
    void frameOrtho.frameBounds({ x: -1, y: 15, z: -1 }, { x: 1, y: 20.2, z: 1 }, 0, 2);
    assert.strictEqual(frameOrtho.getOrthoSize(), 5.200000000000003);
  });

  it('narrow viewports (1:3 and 9:19) keep all eight corners inside the picture in both projections', () => {
    for (const [label, width, height] of [['1:3', 300, 900], ['9:19', 360, 760]] as const) {
      for (const [boxName, bounds] of [['flat', FLAT_SLAB], ['long', LONG_SLAB], ['tall', TALL_WIDE], ['slim', TALL_SLIM]] as const) {
        for (const mode of ['perspective', 'orthographic'] as const) {
          for (const [fnName, run] of [
            ['fitToBounds', (c: Camera) => c.fitToBounds(bounds.min, bounds.max)],
            ['fitToView', (c: Camera) => fitRendererCameraToView(bounds, c)],
          ] as const) {
            const camera = new Camera();
            camera.setAspect(width / height);
            if (mode === 'orthographic') {
              camera.setProjectionMode('orthographic');
              camera.setOrthoSize(10);
            }
            run(camera);
            assertAllCornersInPicture(camera, bounds, width, height, `${fnName} ${mode} ${boxName} ${label}`);
          }
        }
      }
    }
  });

  it('uses the actual shifted frustum when perspective lens shift is active', () => {
    for (const [fnName, run] of [
      ['fitToBounds', (c: Camera) => c.fitToBounds(FLAT_SLAB.min, FLAT_SLAB.max)],
      ['fitToView', (c: Camera) => fitRendererCameraToView(FLAT_SLAB, c)],
    ] as const) {
      const shiftedX = new Camera();
      shiftedX.setAspect(1 / 3);
      shiftedX.setLensShift(0.2, 0);
      run(shiftedX);
      assertAllCornersInPicture(shiftedX, FLAT_SLAB, 300, 900, `${fnName} shift (+0.2, 0) @ 1:3`);

      const shiftedXY = new Camera();
      shiftedXY.setAspect(9 / 19);
      shiftedXY.setLensShift(-0.2, 0.25);
      run(shiftedXY);
      assertAllCornersInPicture(shiftedXY, FLAT_SLAB, 360, 760, `${fnName} shift (-0.2, +0.25) @ 9:19`);
    }

    // Wide window where shifted slab still fits stays byte-identical to main.
    const wide = new Camera();
    wide.setAspect(16 / 9);
    wide.setLensShift(0.2, 0);
    wide.fitToBounds(FLAT_SLAB.min, FLAT_SLAB.max);
    assert.deepStrictEqual(wide.getPosition(), { x: 48, y: 40, z: 48 });
    assert.deepStrictEqual(wide.getTarget(), { x: 0, y: 0, z: 0 });
    assert.strictEqual(wide.getProjMatrix().m[14], Math.fround(Math.hypot(48, 40, 48) * 0.001));
    assertAllCornersInPicture(wide, FLAT_SLAB, 1600, 900, 'shifted wide unchanged');
  });
});
