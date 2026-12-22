/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { GeometryResult } from '@ifc-lite/geometry';
import { useViewerStore } from './index.js';
import { captureSettledGeometry } from './settled-geometry.js';

it('#12980 capturing a reopened result copies its lazy evidence maps without building them', () => {
  const zero = { x: 0, y: 0, z: 0 };
  const box = { min: zero, max: zero };
  let built = 0;
  const hashes = new Map([[7, 11n]]);
  const live = Object.defineProperty({
    meshes: [], totalVertices: 3, totalTriangles: 1,
    coordinateInfo: { originShift: zero, originalBounds: box, shiftedBounds: box, hasLargeCoordinates: false },
  } as GeometryResult, 'instancedGeometryHashes', { enumerable: true, configurable: true, get: () => { built++; return hashes; } });
  const captured = captureSettledGeometry({ ...useViewerStore.getState(), geometryResult: live, models: new Map() }).geometryResult;
  assert.ok(captured);
  assert.equal(built, 0);
  assert.equal(captured.instancedGeometryHashes, hashes, 'and still answers with them');
  live.meshes.push({ expressId: 1 } as GeometryResult['meshes'][number]);
  assert.equal(captured.meshes.length, 0, 'the captured mesh prefix is unchanged by a later append');
  assert.equal(captured.totalTriangles, 1);
});
