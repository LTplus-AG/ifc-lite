/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: the 3D world view of a model opened again from the browser's stored copy. Its ordinary shapes join the
 * list only when the world view is built, so hiding, showing and refusing are checked on what reaches the globe.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { after, afterEach, before, beforeEach, it, mock } from 'node:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Renderer } from '@ifc-lite/renderer';
import * as Cesium from 'cesium';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import type { CesiumBridge } from '@/lib/geo/cesium-bridge';
import { AppearancePreviewSession, type AppearancePreviewParts } from '@/lib/appearance/preview';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { emptyPlacementState } from '@/lib/model-placement/state';
import { useViewerStore } from '@/store';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { fixtureModel } from '@/test/store-fixture';
import { addOccurrences, addStoredModel, disk, firstOpening, installBrowser, MODEL, reopen, restoreBrowser, roomAndOpening, wall } from '@/test/reopened-model-fixture';
import { useFilteredGeometry } from '../useFilteredGeometry';
import { subscribeModelRotationSync } from '../useModelRotationSync';
import { loadCesium } from './cesium-module';
import { CesiumViewerLifetime } from './cesium-viewer-lifetime';
import { useCesiumModel, type UseCesiumModelParams } from './useCesiumModel';

type Viewer = InstanceType<typeof Cesium.Viewer>;
const primitives = new Cesium.PrimitiveCollection();
const viewer = { scene: { primitives, requestRender() {} } } as unknown as Viewer;
const bridge = {
  modelOrigin: { longitude: 9, latitude: 50, height: 0 }, viewerUpScale: 1, geoMapping: null,
  viewerRotation: { eastFromVx: 1, eastFromVz: 0, northFromVx: 0, northFromVz: -1 },
  placement: { requested: 'anchor', mode: 'anchor', estimate: null, prescribed: null, key: '' },
} as unknown as CesiumBridge;
const refs: Pick<UseCesiumModelParams, 'viewerRef' | 'viewerLifetimeRef' | 'bridgeRef'> = {
  viewerRef: { current: viewer }, viewerLifetimeRef: { current: new CesiumViewerLifetime(viewer) }, bridgeRef: { current: bridge },
};

const shapes = new WeakMap<object, number[]>();
/** Where each box of a GLB starts, in metres: every box of the fixture has its own place. */
function placesOf(glb: Uint8Array): number[] {
  const view = new DataView(glb.buffer, glb.byteOffset), jsonLength = view.getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)));
  const { bufferView, byteOffset = 0, count } = gltf.accessors[gltf.meshes[0].primitives[0].attributes.POSITION];
  const start = 28 + jsonLength + (gltf.bufferViews[bufferView].byteOffset ?? 0) + byteOffset;
  return Array.from({ length: count / 8 }, (_, box) => view.getFloat32(start + box * 96, true));
}
/** What the globe shows now. */
const onGlobe = () => Array.from({ length: primitives.length }, (_, i) => primitives.get(i) as Cesium.PrimitiveCollection)
  .flatMap((owner) => Array.from({ length: owner.length }, (_, i) => shapes.get(owner.get(i)) ?? [])).flat().sort((a, b) => a - b);

/** Models that reached the globe so far. */
let installed = 0;
/** The viewport's part of it: one list of every mesh in memory, and what the class toggles hide. */
function WorldView() {
  const models = useViewerStore((s) => s.models), version = useViewerStore((s) => s.geometryContentVersion), typeVisibility = useViewerStore((s) => s.typeVisibility);
  const merged = React.useMemo(() => {
    const shown = [...models.values()].filter((model) => model.visible);
    return shown[0]?.geometryResult ? { ...shown[0].geometryResult, meshes: shown.flatMap((model) => model.geometryResult?.meshes ?? []) } : null;
  }, [models]);
  const { sceneGeometry, typeHidden } = useFilteredGeometry(merged, version, typeVisibility, 'model');
  const geometryResult = React.useMemo(() => merged && sceneGeometry && { ...merged, meshes: sceneGeometry }, [merged, sceneGeometry]);
  const { modelEpoch } = useCesiumModel({ status: 'ready', bridgeVersion: 1, geometryResult, typeHidden, ...refs });
  React.useEffect(() => { if (modelEpoch) installed++; }, [modelEpoch]);
  return null;
}

const setTimer = globalThis.setTimeout;
const until = async (what: string, done: () => boolean) => {
  for (let i = 0; i < 400 && !done(); i++) await act(() => new Promise<void>((resolve) => { setTimer(resolve, 5); }));
  assert.ok(done(), `${what}; on the globe: ${onGlobe()}; messages: ${getToasts().map((toast) => toast.message)}`);
};
/** Run `change` and wait until its model is on the globe. */
const rebuilt = async (what: string, change: () => void | Promise<void>) => {
  const before = installed;
  await act(async () => change());
  await until(what, () => installed > before);
  return onGlobe();
};
const show = (typeVisibility: { spaces: boolean; openings: boolean }) => useViewerStore.setState((s) => ({ typeVisibility: { ...s.typeVisibility, ...typeVisibility } }));
const setVisible = (id: string, visible: boolean) => useViewerStore.setState(({ models }) => ({ models: new Map(models).set(id, { ...models.get(id)!, visible }) }));

let root: Root;
before(async () => {
  installBrowser();
  await loadCesium();
  mock.method(Cesium.Model, 'fromGltfAsync', async ({ url }: { url: string }) => {
    const blob = resolveObjectURL(url);
    assert.ok(blob);
    const model = { destroy() {} };
    shapes.set(model, placesOf(new Uint8Array(await blob.arrayBuffer())));
    return model;
  });
  mock.method(globalThis, 'setTimeout', (run: () => void, ms = 0) => setTimer(run, Math.min(ms, 5))); // the build waits a second for the view to rest
});
after(() => { mock.restoreAll(); restoreBrowser(); });
beforeEach(async () => {
  discardInstancedShards();
  for (const { id } of getToasts()) dismiss(id);
  modelRotationBaker.clear();
  useViewerStore.setState({ mutationViews: new Map(), modelPlacement: emptyPlacementState() });
  show({ spaces: false, openings: false });
  await firstOpening([[3, 10]], roomAndOpening());
  root = createRoot(document.createElement('div'));
});
afterEach(async () => { await act(async () => root.unmount()); primitives.removeAll(); });

it('#14770 hidden rooms and openings of a reopened model stay off the map, and the class toggles still show them', async () => {
  const first = await rebuilt('the first opening', () => root.render(<WorldView />));
  assert.deepEqual(first, [0, 0.5, 10, 20]);
  await act(async () => root.unmount());
  primitives.removeAll();
  await reopen();
  root = createRoot(document.createElement('div'));
  assert.deepEqual(await rebuilt('opened again', () => root.render(<WorldView />)), first);
  assert.deepEqual(await rebuilt('rooms on', () => show({ spaces: true, openings: false })), [0, 0.5, 10, 20, 40]);
  assert.deepEqual(await rebuilt('openings on', () => show({ spaces: true, openings: true })), [0, 0.5, 10, 20, 40, 60]);

  const moveRoom = () => useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[6, [{ ...wall(6, 80, [0, 0, 1, 0.3]), ifcType: 'IfcSpace' }]]]));
  assert.deepEqual(await rebuilt('the room meshed again', moveRoom), [0, 0.5, 10, 20, 60, 80]);
  assert.deepEqual(await rebuilt('rooms off', () => show({ spaces: false, openings: false })), first, 'neither the new room nor its stored one');
});

it('#14770 of two reopened models the map shows the visible ones, and hidden ones are not read', async () => {
  await reopen();
  addStoredModel('annex', [wall(1, 100, [1, 0, 0, 1])]);
  assert.deepEqual(await rebuilt('both', () => root.render(<WorldView />)), [0, 0.5, 10, 20, 100]);
  assert.deepEqual(await rebuilt('one hidden', () => setVisible('annex', false)), [0, 0.5, 10, 20]);
  assert.deepEqual(await rebuilt('shown again', () => setVisible('annex', true)), [0, 0.5, 10, 20, 100]);
  addStoredModel('annex', null, false);
  assert.deepEqual(await rebuilt('one hidden and unreadable', () => {}), [0, 0.5, 10, 20]);
  assert.deepEqual(getToasts(), []);
});

it('#14770 when the shapes cannot be read after a change, the old building leaves the map and one message says why', async () => {
  await reopen();
  await rebuilt('opened again', () => root.render(<WorldView />));
  assert.equal(useViewerStore.getState().cesiumGlbLoaded, true);
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  await act(async () => show({ spaces: true, openings: false }));
  await until('a message', () => getToasts().length > 0);
  assert.deepEqual(getToasts().map(({ message, count }) => [/“house” could not be read/.test(message), count]), [[true, 1]]);
  assert.deepEqual(onGlobe(), []);
  assert.equal(useViewerStore.getState().cesiumGlbLoaded, false);
});

it('#14787 a reopened model turns on the map like on a first opening, and back at heading 0', async () => {
  const stop = subscribeModelRotationSync();
  const turn = (angle: number) => useViewerStore.getState().setModelRotation([MODEL], { angle, pivot: [0, 0, 0] });
  const seen = async () => [await rebuilt('opened', () => root.render(<WorldView />)), await rebuilt('turned', () => turn(Math.PI / 4)), await rebuilt('heading 0', () => turn(0))];
  try {
    const first = await seen();
    assert.notDeepEqual(first[1], first[0]);
    assert.deepEqual(first[2], first[0]);
    await act(async () => root.unmount());
    primitives.removeAll();
    discardInstancedShards();
    await reopen();
    root = createRoot(document.createElement('div'));
    assert.deepEqual(await seen(), first);
  } finally { stop(); }
});

it('#14770 a building refused during an appearance preview is back on the map once the preview is cancelled', async () => {
  const scene = await reopen();
  const first = await rebuilt('opened again', () => root.render(<WorldView />));
  // The renderer's part of a preview: it draws a replacement and hides the instanced original in the scene alone.
  const original = scene.retainInstancedOccurrence(3, 0), renderer = getGlobalRenderer();
  assert.ok(renderer);
  const drawn = { begin: () => ({}), update: () => original.setSuppressed(true), cancel: () => original.setSuppressed(false) };
  const session = new AppearancePreviewSession({ ...renderer, getAppearancePreview: () => drawn } as unknown as Renderer);
  session.stage([{ globalId: 3, modelIndex: 0, parts: [] } as unknown as AppearancePreviewParts]);
  await act(async () => show({ spaces: true, openings: false }));
  await until('a message', () => getToasts().length > 0);
  assert.deepEqual(onGlobe(), [], 'refused, not shown without the window');
  assert.deepEqual(await rebuilt('cancelled', () => session.cancel()), [...first, 40], 'with the rooms asked for meanwhile');

  const before = installed;
  session.stage([{ globalId: 3, modelIndex: 0, parts: [] } as unknown as AppearancePreviewParts]);
  await act(async () => session.cancel());
  await act(() => new Promise<void>((resolve) => { setTimer(resolve, 100); }));
  assert.equal(installed, before, 'a building that stayed on the map is not built again');
});

for (const opened of ['the first time', 'again'] as const) {
  it(`#14811 the repeated shapes of a hidden model opened ${opened} leave the map with it, also when the model has no others`, async () => {
    const scene = opened === 'again' ? await reopen() : getGlobalRenderer()!.getScene();
    addStoredModel('annex', [wall(1, 100, [1, 0, 0, 1])]);
    const { models } = useViewerStore.getState();
    const annex = models.get('annex');
    assert.ok(annex?.geometryResult);
    const idOffset = (annex.idOffset ?? 0) + 1000;
    useViewerStore.setState({ models: new Map(models).set('clones', { ...fixtureModel('clones', { idOffset }), maxExpressId: 7, geometryResult: { ...annex.geometryResult, meshes: [] } }) });
    const index = modelIndices(useViewerStore.getState().models).get('clones');
    assert.ok(index);
    addOccurrences(scene, [[idOffset + 3, 200]], index);

    const all = [0, 0.5, 10, 20, 100, 200];
    assert.deepEqual(await rebuilt('all', () => root.render(<WorldView />)), all);
    assert.deepEqual(await rebuilt('the model of repeated shapes hidden', () => setVisible('clones', false)), [0, 0.5, 10, 20, 100]);
    assert.deepEqual(await rebuilt('shown again', () => setVisible('clones', true)), all);
    assert.deepEqual(await rebuilt('the first model hidden', () => setVisible(MODEL, false)), [100, 200]);
    assert.deepEqual(await rebuilt('only repeated shapes left', () => setVisible('annex', false)), [200]);
    assert.deepEqual(getToasts(), []);
  });
}
