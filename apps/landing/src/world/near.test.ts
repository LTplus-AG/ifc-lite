/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import { PerspectiveCamera, Vector3 } from 'three';
import { afloat } from './afloat.js';
import { Composer } from './composer.js';
import { STOPS } from './journey.js';
import { originOf } from './levels/building/house.js';
import { LAKE_LEVEL } from './levels/city/shading.js';
import { nearAt } from './near.js';
import { aim, NEAR } from './scene.js';

const SCREENS = [['wide', 1.78], ['phone', 0.46]] as const;
/** Straight on, and swayed as far as a mouse that only moves does it. */
const SWAYS = [[0, 0], [2.6, -1.6], [-2.6, -1.6]] as const;
const composer = new Composer({ layer: () => null }, { get: () => null, view: () => null });

test('drawing starts evenly along the whole journey, on every lap', () => {
  for (let p = 0; p < 10; p += 0.01) {
    assert.ok(nearAt(p) >= NEAR && nearAt(p) <= 0.1 + 1e-9, `p = ${p}`);
    assert.ok(Math.abs(Math.log(nearAt(p + 0.01) / nearAt(p))) < 0.25, `jumps at p = ${p}`);
    assert.ok(Math.abs(nearAt(p + 20) / nearAt(p) - 1) < 1e-6 && Math.abs(nearAt(p - 10) / nearAt(p) - 1) < 1e-6);
  }
});

test('turned by hand it is back at the very front, and a mouse that only moves leaves it alone', () => {
  assert.equal(nearAt(3, { azimuth: 2.6, elevation: 1.6 }), nearAt(3));
  for (const orbit of [{ azimuth: -9, elevation: 0 }, { azimuth: 0, elevation: -4 }]) assert.ok(Math.abs(nearAt(1, orbit) / NEAR - 1) < 1e-9);
  assert.ok(Math.abs(nearAt(1, undefined, { x: 0.2, y: 0 }) / NEAR - 1) < 1e-9);
});

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

/** The lake is not in a file. On an upright screen it reaches from the quay to the lower edge, closer than anything else. */
const LAKE = [[-1500, 20], [-1500, 1520], [1500, 1520], [-1500, 20], [1500, 1520], [1500, 20]].map(([x, z]) => [x, LAKE_LEVEL, z]);

/** Corners of all triangles in the units of a stop, nine numbers each, and a ball round each: middle and radius. */
async function solid(files: string[], origin: Vector3, unit: number): Promise<{ corners: Float64Array; balls: Float64Array }> {
  const corners = LAKE.flatMap((corner) => corner.map((v, k) => (v - origin.toArray()[k]) / unit));
  for (const file of files) {
    const document = await io.read(fileURLToPath(new URL(`../../public/world/${file}`, import.meta.url)));
    for (const node of document.getRoot().listNodes()) {
      const m = node.getWorldMatrix();
      for (const primitive of node.getMesh()?.listPrimitives() ?? []) {
        const at = primitive.getAttribute('POSITION');
        if (!at) continue;
        const point = [0, 0, 0];
        for (const i of primitive.getIndices()?.getArray() ?? Array.from({ length: at.getCount() }, (_, n) => n)) {
          const [x, y, z] = at.getElement(i, point);
          origin.toArray().forEach((o, k) => corners.push((m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k] - o) / unit));
        }
      }
    }
  }
  const balls = new Float64Array((corners.length / 9) * 4);
  for (let i = 0; i < corners.length / 9; i += 1) {
    const c = [0, 1, 2].map((k) => (corners[i * 9 + k] + corners[i * 9 + 3 + k] + corners[i * 9 + 6 + k]) / 3);
    const r = Math.max(...[0, 3, 6].map((n) => Math.hypot(...c.map((v, k) => corners[i * 9 + n + k] - v))));
    balls.set([...c, r], i * 4);
  }
  return { corners: Float64Array.from(corners), balls };
}

/** Whether a triangle, in view space, has a part on the screen between the old near plane and this one. */
function reaches(triangle: Vector3[], halfWidth: number, halfHeight: number, from: number, to: number): boolean {
  const inside: ((v: Vector3) => number)[] = [
    (v) => -v.z - from, (v) => to + v.z, (v) => -v.z * halfWidth - v.x, (v) => -v.z * halfWidth + v.x, (v) => -v.z * halfHeight - v.y, (v) => -v.z * halfHeight + v.y,
  ];
  let ring = triangle;
  for (const side of inside) {
    ring = ring.flatMap((v, i) => {
      const next = ring[(i + 1) % ring.length];
      const [a, b] = [side(v), side(next)];
      return [...(a >= 0 ? [v] : []), ...(a * b < 0 ? [v.clone().lerp(next, a / (a - b))] : [])];
    });
  }
  return ring.length > 0;
}

/** While the camera is on its way into the room, a section plane further out cuts the walls on purpose. */
const PATH: [string, string[], number, number][] = [
  ['city', ['city/houses.glb', 'city/land.glb', 'city/suburbs.glb'], 0.3, 1.88],
  ['building', ['building/house-s.glb', 'building/garden.glb'], 1.36, 2.9],
  ['storey', ['storey/house-s.glb', 'building/garden.glb'], 2.72, 3.5],
];

for (const [id, files, first, last] of PATH) {
  test(`nothing on the way through ${id} stands before the near plane`, async () => {
    const k = STOPS.findIndex((stop) => stop.id === id);
    const { corners, balls } = await solid(files, originOf(id), STOPS[k].unit);
    const camera = new PerspectiveCamera();
    /** The first place where something is cut with the near plane this many times further out. */
    const cut = (further: number): string | null => {
      for (const [screen, aspect] of SCREENS) for (let p = first; p <= last; p += 0.02) for (const [azimuth, elevation] of SWAYS) {
        const { orbit, nudge } = afloat({ p, aspect, orbit: { azimuth, elevation }, nudge: { x: 0, y: 0 } });
        const pose = composer.pose(k, {
          p, aspect, orbit, nudge, pointer: { x: 0, y: 0 }, time: 0, dt: 0, lap: 0, refine: 0, modeFrom: 'render', modeTo: 'render', wipe: 1,
        });
        const near = nearAt(p, orbit) * further;
        aim(camera, pose, aspect, near);
        const half = Math.tan((camera.fov * Math.PI) / 360);
        const [reach, eye] = [near * pose.distance * Math.hypot(1, half, half * aspect), camera.position];
        for (let i = 0; i < balls.length; i += 4) {
          if (Math.hypot(balls[i] - eye.x, balls[i + 1] - eye.y, balls[i + 2] - eye.z) - balls[i + 3] > reach) continue;
          const triangle = [0, 3, 6].map((n) => new Vector3().fromArray(corners, (i / 4) * 9 + n).applyMatrix4(camera.matrixWorldInverse));
          if (reaches(triangle, half * aspect, half, NEAR * pose.distance, near * pose.distance)) return `${screen}, p = ${p.toFixed(2)}, turned ${azimuth}, near ${near.toFixed(3)}`;
        }
      }
      return null;
    };
    assert.equal(cut(1), null);
    assert.notEqual(cut(4), null, 'the near plane is much closer than it needs to be, or this test sees nothing');
  });
}
