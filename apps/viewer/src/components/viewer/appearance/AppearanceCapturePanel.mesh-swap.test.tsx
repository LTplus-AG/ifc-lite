/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { setLocale } from '@/i18n';
import { emptyPlacementState } from '@/lib/model-placement/state';
import { modelAppearanceAssets } from '@/lib/appearance/model-assets';
import { useViewerStore } from '@/store';
import { cleanup, renderCommits } from '@/test/render.js';
import { fixtureModel } from '@/test/store-fixture';
import { AppearanceCapturePanel } from './AppearanceCapturePanel.js';

const TEST_PNG = Uint8Array.from(
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64'),
);
const origCreateImageBitmap = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap');

afterEach(() => {
  cleanup();
  setLocale('en');
  modelAppearanceAssets.clear();
  useViewerStore.setState({
    models: new Map(),
    selectedEntityId: null,
    activeModelId: null,
    modelPlacement: emptyPlacementState(),
    collabRoomId: null,
    mutationViews: new Map(),
  });
  if (origCreateImageBitmap) {
    Object.defineProperty(globalThis, 'createImageBitmap', origCreateImageBitmap);
  } else {
    Reflect.deleteProperty(globalThis, 'createImageBitmap');
  }
});

test('replacing a surface mesh with fewer triangles under the same model and candidate ID resets selection cleanly (#12305)', async () => {
  Object.defineProperty(globalThis, 'createImageBitmap', {
    configurable: true,
    writable: true,
    value: async () => ({ width: 1, height: 1, close() {} }),
  });
  const lease = modelAppearanceAssets.begin('swap');
  await lease.decode({ originalResources: new Map([['tex-a.png', TEST_PNG], ['tex-b.png', TEST_PNG]]) });
  lease.finish(true);

  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } };
  const twoTriMesh: MeshData = {
    expressId: 1,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
    uvs: new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
    color: [1, 1, 1, 1],
    textureRef: { textureId: 1, url: 'tex-a.png', repeatS: false, repeatT: false },
  };
  const oneTriMesh: MeshData = {
    expressId: 1,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
    color: [1, 1, 1, 1],
    textureRef: { textureId: 2, url: 'tex-b.png', repeatS: false, repeatT: false },
  };
  const modelWith = (mesh: MeshData) => ({
    ...fixtureModel('swap'),
    geometryResult: {
      meshes: [mesh],
      totalTriangles: mesh.indices.length / 3,
      totalVertices: mesh.positions.length / 3,
      coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false },
    },
  });

  useViewerStore.setState({
    models: new Map([['swap', modelWith(twoTriMesh)]]),
    selectedEntityId: 1,
    activeModelId: 'swap',
    modelPlacement: emptyPlacementState(),
    collabRoomId: null,
    mutationViews: new Map(),
  });
  const snapshot = (el: HTMLElement) => ({
    output: el.querySelector('output')?.textContent ?? '',
    alert: el.querySelector('[role="alert"]')?.textContent ?? null,
  });
  const ui = renderCommits(<AppearanceCapturePanel />, snapshot);
  assert.match(snapshot(ui.container).output, /2 triangles in this region/);
  assert.equal(snapshot(ui.container).alert, null);

  // Replace the mesh under the same modelId and candidate id (`swap:0`) with fewer triangles.
  const commits = ui.during(() => {
    useViewerStore.setState({ models: new Map([['swap', modelWith(oneTriMesh)]]) });
  });
  assert.ok(commits.length > 0);
  assert.match(commits[0].output, /1 triangle in this region/, 'triangle selection must reset to the replacement mesh before the first commit');
  assert.equal(commits[0].alert, null, 'replacement mesh with fewer triangles must not trigger a preparation error');
});
