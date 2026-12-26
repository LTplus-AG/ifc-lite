/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { ViewerState } from '@/store/index.js';
import { moveElementMesh } from './move-element.js';
import { emptyPlacementState, placementFor } from './state.js';

it('takes a move through a curved alignment where the element stands, there and back (#14907)', () => {
  const box = { min: { x: -1000, y: 0, z: 0 }, max: { x: 1000, y: 0, z: 0 } }, shown: number[][] = [];
  const mesh = { expressId: 7, positions: Float32Array.of(0, 0, 0), normals: new Float32Array(3), indices: new Uint32Array() };
  const model = {
    geometryResult: { meshes: [mesh], coordinateInfo: { shiftedBounds: box } },
    preAlignment: { positions: [Float32Array.of(0, 0, 0)], origins: [[1000, 0, 0]], geometryAabbs: [undefined], coordinateInfo: { shiftedBounds: box } },
    instanceAlignment: { frame: { map: (x: number, y: number, z: number) => [x + 1e-7 * x * x, y, z] }, oversized: new Set() },
  };
  const state = { models: new Map([['m', model]]),
    setPendingMeshTranslations: (updates: Map<number, number[]>) => { shown.push(updates.get(7)!); } } as unknown as ViewerState;
  moveElementMesh(state, 'm', 7, [100, 0, 0], 'own');
  moveElementMesh(state, 'm', 7, [-100, 0, 0], 'own');
  assert.ok(Math.abs(shown[0][0] - 100.021) < 1e-6, `${shown[0][0]} m`); // 100.001 at the middle of the model
  assert.ok(Math.abs(shown[0][0] + shown[1][0]) < 1e-6, 'back where it was');
});

it('shows a move in a turned model without copies, and does not go through its meshes (#14862)', () => {
  const shown: number[][] = [], meshes = Object.assign([{ expressId: 1 }], { forEach: () => assert.fail('went through all meshes') });
  const none = emptyPlacementState();
  const turned = { ...none, placements: new Map([['m', { ...placementFor(none, 'm'), rotation: { angle: Math.PI / 2, pivot: [0, 0, 0] } }]]) };
  const state = { models: new Map([['m', { geometryResult: { meshes, coordinateInfo: {} } }]]), modelPlacement: turned,
    setPendingMeshTranslations: (updates: Map<number, number[]>) => { shown.push(updates.get(7)!); } } as unknown as ViewerState;
  moveElementMesh(state, 'm', 7, [1, 0, 0], 'own'); // 7 is a repeated part: it has no mesh
  assert.deepEqual(shown[0].map((v) => Math.round(v * 1e9) / 1e9 + 0), [0, 0, -1]);
});
