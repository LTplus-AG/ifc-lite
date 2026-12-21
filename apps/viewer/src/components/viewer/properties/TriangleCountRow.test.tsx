/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14111: the triangle count stayed "—" after every normal open. A primary
 * load's finalize published `loadState: 'complete'` but left
 * `geometryLoadState: 'opening'`, which the readiness gate reads first. These
 * tests drive the real `loadFile` (a one-triangle GLB, which runs the same
 * primary finalize as IFC without a WASM engine), upload its meshes into a real
 * `Scene` (only WebGPU allocation is stubbed) and read the mounted row.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it } from 'node:test';
import { act } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { cleanup, render } from '@/test/render.js';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene.js';
import { buildTriangleGlb } from '@/test/triangle-glb.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { useViewerStore } from '@/store';
import { setGlobalRendererRef } from '@/lib/renderer-ref.js';
import { useIfcLoader } from '@/hooks/useIfcLoader.js';
import { useAuthoringOverlay } from '../useAuthoringOverlay.js';
import { TriangleCountRow } from './TriangleCountRow';

const MODEL_ID = 'triangle-model';
const EXPRESS_ID = 500;

let loader: ReturnType<typeof useIfcLoader> | null = null;
let overlay: ReturnType<typeof useAuthoringOverlay> | null = null;

beforeEach(() => {
  loader = null;
  overlay = null;
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
});

afterEach(() => {
  cleanup();
  setGlobalRendererRef(null);
  useViewerStore.getState().clearAllModels();
});

function rowValue(container: HTMLElement): string {
  const text = container.textContent ?? '';
  assert.match(text, /^Triangles/, 'the mounted row carries its label');
  return text.replace(/^Triangles/, '').trim();
}

/** Loads a real one-triangle GLB through `loadFile` and replays its meshes
 * into a real Scene, the way the viewport's geometry upload does. */
async function loadAndUpload() {
  const { scene, device, pipeline } = appearanceInstanceScene([]);
  const renderer = {
    getScene: () => scene, isDeviceLost: () => false, getGPUDevice: () => device, getPipeline: () => pipeline,
    clearCaches() {}, requestRender() {},
  } as unknown as Renderer;
  const rendererRef = { current: renderer };
  function Probe() {
    loader = useIfcLoader();
    overlay = useAuthoringOverlay(rendererRef);
    return null;
  }
  render(<Probe />);
  const file = new File([buildTriangleGlb(EXPRESS_ID)], 'triangle.glb', { type: 'model/gltf-binary' });
  await act(async () => { await loader!.loadFile(file, { kind: 'primary', modelId: MODEL_ID }); });
  const model = useViewerStore.getState().models.get(MODEL_ID);
  assert.equal(model?.loadState, 'complete', 'sanity: the load finished');
  const meshes = model.geometryResult?.meshes ?? [];
  assert.equal(meshes.length, 1, 'sanity: the fixture carries one mesh');
  // Async act: the scene announces geometry changes on a microtask.
  await act(async () => {
    scene.appendToBatches(meshes, device, pipeline, false);
    scene.setTriangleCountReplayComplete(true);
    setGlobalRendererRef(rendererRef);
  });
  return { scene };
}

it('shows a numeric model and object count after a real loadFile completes (#14111)', async () => {
  await loadAndUpload();
  const modelRow = render(<TriangleCountRow modelId={MODEL_ID} />);
  const objectRow = render(<TriangleCountRow modelId={MODEL_ID} globalId={EXPRESS_ID} />);
  assert.equal(rowValue(modelRow), '1');
  assert.equal(rowValue(objectRow), '1');
});

it('keeps the count while an authoring overlay is added and removed (#14111)', async () => {
  const { scene } = await loadAndUpload();
  const row = render(<TriangleCountRow modelId={MODEL_ID} />);
  assert.equal(rowValue(row), '1');
  const ghost: MeshData = {
    expressId: 0x70000000, positions: new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]), color: [1, 0, 0, 0.4],
  };
  await act(async () => overlay!.setAuthoringOverlayMeshes('command', [ghost]));
  assert.equal(scene.isTriangleCountReplayComplete(), true, 'a ghost upload does not restart the count replay');
  assert.equal(rowValue(row), '1', 'a ghost neither blanks the count nor adds to it');
  await act(async () => overlay!.clearAuthoringOverlayMeshes('command'));
  assert.equal(rowValue(row), '1', 'clearing the ghost leaves the model count');
});

it('says the count is unavailable while a model streams, instead of a blank (#14111)', () => {
  // The state `unboundedIfcLoad` publishes once its index completes: it never reaches 'complete'.
  const model = { ...fixtureModel(MODEL_ID), isUnboundedStreaming: true, loadState: 'complete' as const,
    geometryLoadState: 'interactive' as const };
  useViewerStore.setState(fixtureModels(model));
  const row = render(<TriangleCountRow modelId={MODEL_ID} />);
  assert.equal(rowValue(row), 'Not available while streaming');
  // An ordinary model whose geometry has not arrived still reads as a dash.
  act(() => useViewerStore.setState(fixtureModels({ ...model, isUnboundedStreaming: false })));
  assert.equal(rowValue(row), '—');
});
