/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { useViewerStore } from '@/store';
import { render, cleanup } from '@/test/render';
import { registerLocale, setLocale } from '@/i18n';
import { fixtureModel } from '@/test/store-fixture';
import { emptyPlacementState } from '@/lib/model-placement/state';
import { AppearanceCapturePanel } from './AppearanceCapturePanel';
import { modelAppearanceAssets } from '@/lib/appearance/model-assets';
import type { MeshData } from '@ifc-lite/geometry';

const TEST_PNG = Uint8Array.from(
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64'),
);
const origCreateImageBitmap = globalThis.createImageBitmap;
afterEach(() => {
  cleanup();
  setLocale('en');
  modelAppearanceAssets.clear();
  if (origCreateImageBitmap) {
    Object.defineProperty(globalThis, 'createImageBitmap', { value: origCreateImageBitmap, configurable: true, writable: true });
  } else {
    Reflect.deleteProperty(globalThis, 'createImageBitmap');
  }
});
test('removing the pinned captured surface never silently substitutes another loaded object (#4380)', () => {
  const mesh: MeshData = {expressId:1,positions:new Float32Array([0,0,0,1,0,0,0,1,0]),normals:new Float32Array(9),indices:new Uint32Array([0,1,2]),uvs:new Float32Array([0,0,1,0,0,1]),color:[1,1,1,1],textureRef:{textureId:1,url:'missing.png',repeatS:false,repeatT:false}};
  const bounds={min:{x:0,y:0,z:0},max:{x:1,y:1,z:0}};
  const geometry={meshes:[mesh],totalTriangles:1,totalVertices:3,coordinateInfo:{originShift:{x:0,y:0,z:0},originalBounds:bounds,shiftedBounds:bounds,hasLargeCoordinates:false}};
  const first={...fixtureModel('first'),geometryResult:geometry},other={...fixtureModel('other'),geometryResult:{...geometry,meshes:[{...mesh,expressId:2}]}};
  useViewerStore.setState({models:new Map([['first',first],['other',other]]),selectedEntityId:1,activeModelId:'first',modelPlacement:emptyPlacementState(),collabRoomId:null,mutationViews:new Map()});
  const ui=render(<AppearanceCapturePanel/>),select=ui.querySelector<HTMLSelectElement>('select[aria-label="Captured source surface"]')!;
  assert.equal(select.value,'first:0');
  act(()=>useViewerStore.setState({models:new Map([['other',other]])}));
  assert.equal(select.value,'');assert.equal(select.selectedOptions[0].textContent,'Choose a source surface');
  act(()=>{select.value='other:0';select.dispatchEvent(new window.Event('change',{bubbles:true}));});
  assert.equal(select.value,'other:0','another source requires an explicit choice');
});

test('capture panel exposes source upload and blank destination actions in the flow (#4477)', () => {
  useViewerStore.setState({models:new Map(),selectedEntityId:null,activeModelId:null,
    modelPlacement:emptyPlacementState(),collabRoomId:null,mutationViews:new Map()});
  const ui=render(<AppearanceCapturePanel/>);
  assert.match(ui.textContent ?? '', /1\. Choose a source/);
  assert.match(ui.textContent ?? '', /2\. Choose a destination/);
  assert.match(ui.textContent ?? '', /3\. Create the IFC object/);
  assert.ok([...ui.querySelectorAll('button')].some(button => button.textContent === 'Add scan'));
  assert.ok([...ui.querySelectorAll('button')].some(button => button.textContent === 'New IFC4 model'));
  assert.equal(ui.querySelector<HTMLInputElement>('input[aria-label="Add scan files"]')?.accept,
    '.glb,.gltf,.bin,.png,.jpg,.jpeg,.ifc,.ifczip');
  assert.match(ui.textContent ?? '', /glTF bundle/);
});

test('over-limit triangle count follows a live active-locale switch (#4918)', () => {
  const mesh: MeshData = {
    expressId: 1,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array(9),
    indices: new Uint32Array((200_000 + 1) * 3),
    uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
    color: [1, 1, 1, 1],
    textureRef: { textureId: 1, url: 'missing.png', repeatS: false, repeatT: false },
  };
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } };
  const model = {
    ...fixtureModel('large'),
    geometryResult: { meshes: [mesh], totalTriangles: 200_001, totalVertices: 3,
      coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false } },
  };
  useViewerStore.setState({ models: new Map([['large', model]]), selectedEntityId: 1,
    activeModelId: 'large', modelPlacement: emptyPlacementState(), collabRoomId: null, mutationViews: new Map() });
  registerLocale('ar-EG-x-capture-count', {});
  const ui = render(<AppearanceCapturePanel />);
  assert.match(ui.textContent ?? '', /200,001 triangles/);
  act(() => setLocale('ar-EG-x-capture-count'));
  assert.match(ui.textContent ?? '', new RegExp(`${new Intl.NumberFormat('ar-EG-x-capture-count').format(200_001)} triangles`));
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
  const ui = render(<AppearanceCapturePanel />);
  assert.match(ui.textContent ?? '', /2 triangles in this region/);
  assert.equal(ui.querySelector('[role="alert"]'), null);

  // Replace the mesh under the same modelId and candidate id (`swap:0`) with fewer triangles.
  act(() => {
    useViewerStore.setState({ models: new Map([['swap', modelWith(oneTriMesh)]]) });
  });
  assert.match(ui.textContent ?? '', /1 triangle in this region/, 'triangle selection must reset to the replacement mesh');
  assert.equal(ui.querySelector('[role="alert"]'), null, 'replacement mesh with fewer triangles must not trigger a preparation error');
});
