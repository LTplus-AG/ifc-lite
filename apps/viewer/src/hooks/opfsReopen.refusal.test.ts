/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: when an export of a reopened model must write no file, and when it must not be refused.
 * The stored shapes are read at the export, so the model can change in between, and a model that was
 * turned or moved to a shared frame since has them in the wrong place (until #14787).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, before, beforeEach, it } from 'node:test';
import { buildClashCatalog } from '../lib/clash/clash-catalog.js';
import { gatherClashElements } from '../lib/clash/gather-elements.js';
import { exportModelIfcx } from '../lib/export/model-ifcx-export.js';
import { produceNativeGlb } from '../lib/export/native-glb.js';
import { buildCesiumModelForView } from '../lib/geo/cesium-model-glb.js';
import { emptyPlacementState, importPlacements } from '../lib/model-placement/state.js';
import { collectSources } from '../lib/solar-analysis/geometry.js';
import { readModelBounds } from '../sdk/adapters/model-bounds.js';
import { useViewerStore } from '../store/index.js';
import { discardInstancedShards } from '../store/instancedShardQueue.js';
import { fixtureModel } from '../test/store-fixture.js';
import { disk, firstOpening, installBrowser, MODEL, reopen, restoreBrowser, wall } from '../test/reopened-model-fixture.js';
import { withReleasedExportGeometry } from '../utils/instancedExport.js';
import { convergeFederationRtcFrame } from './ingest/federationRtcRebase.js';

before(installBrowser);
after(restoreBrowser);
beforeEach(() => { discardInstancedShards(); useViewerStore.setState({ mutationViews: new Map(), modelPlacement: emptyPlacementState() }); });

const state = () => useViewerStore.getState();
const model = () => { const found = state().models.get(MODEL); assert.ok(found?.ifcDataStore && found.geometryResult); return { ...found, ifcDataStore: found.ifcDataStore, geometryResult: found.geometryResult }; };
const ifcx = (includeGeometry = true) => {
  const { geometryResult, ifcDataStore: dataStore, idOffset, maxExpressId } = model();
  return exportModelIfcx({ modelId: MODEL, geometryResult, idOffset, maxExpressId, models: state().models, dataStore, options: { includeGeometry, includeProperties: false, onlyTreeEntities: false } });
};
const solar = () => collectSources([], new AbortController().signal);

/** Everything that reads the stored shapes, as the features start it. */
const READERS: Record<string, () => Promise<unknown>> = {
  ifcx,
  glb: () => produceNativeGlb(MODEL, model(), { visibleOnly: true, includeMetadata: true, lit: true, colorSource: 'shading' }),
  worldView: () => buildCesiumModelForView({ geometryResult: model().geometryResult, geometryContentVersion: 0, hiddenIds: null, isolatedIds: null,
    visibilityVersion: 0, ghostExceptIds: null, selectedIds: null, ghostVersion: 0 }),
  clash: () => buildClashCatalog(),
  assistantClash: () => gatherClashElements(),
  solar,
};
const DISPLACED = /“house” was turned, or moved to line up with another model.*Open the file again on its own, leave its heading at 0/;
const turn = (angle: number) => useViewerStore.setState({ modelPlacement: importPlacements(emptyPlacementState(),
  new Map([[MODEL, { translation: [0, 0, 0], rotation: { angle, pivot: [0, 0, 0] }, locked: false }]])) });

it('#14770 a reopened model moved to the frame of a second model is refused by every reader', async () => {
  // Only a model without instanced shapes is moved. First in this file: the store remembers for good which model ids had any.
  await firstOpening([]);
  await reopen();
  const annex = { ...fixtureModel('annex', { idOffset: 100 }), loadedAt: 1 }, { geometryResult } = model();
  annex.geometryResult = { ...geometryResult, meshes: [wall(101, 0, [1, 0, 0, 1])], coordinateInfo: { ...geometryResult.coordinateInfo, wasmRtcOffset: { x: 1000, y: 2000, z: 0 } } };
  useViewerStore.setState(({ models }) => ({ models: new Map(models).set('annex', annex) }));
  assert.equal((await buildClashCatalog(undefined, new Set([MODEL]))).count, 3, 'a second model alone changes nothing');

  convergeFederationRtcFrame();
  assert.deepEqual(model().geometryResult.coordinateInfo.wasmRtcOffset, { x: 1000, y: 2000, z: 0 }, 'the reopened model follows the second one');
  for (const [name, read] of Object.entries(READERS)) await assert.rejects(read(), DISPLACED, name);
});

it('#14770 a reopened model that was turned is refused by every reader, and complete again at heading 0', async () => {
  await firstOpening();
  await reopen();
  turn(Math.PI / 2);
  for (const [name, read] of Object.entries(READERS)) await assert.rejects(read(), DISPLACED, name);
  assert.equal(readModelBounds(useViewerStore, { modelId: MODEL, expressId: 1 }), null, 'nor is a box in the wrong place reported');
  turn(0);
  assert.equal((await buildClashCatalog()).count, 6, 'clash detection has every shape again');
  assert.match((await ifcx()).content, /usd::usdgeom::mesh/);
});

it('#14770 an export refuses when the model changes between the click and the file', async () => {
  const changes: Record<string, () => void> = {
    'an element is meshed again': () => state().replaceEntityMeshes(MODEL, new Map([[1, [wall(1, 30, [1, 0, 0, 1])]]])),
    'the model is closed': () => useViewerStore.setState({ models: new Map() }),
    'the model is loaded again': () => useViewerStore.setState({ models: new Map([[MODEL, { ...model(), ifcDataStore: { ...model().ifcDataStore } }]]) }),
  };
  for (const [what, change] of Object.entries(changes)) {
    for (const name of ['ifcx', 'glb']) {
      await firstOpening();
      await reopen();
      // Another export is still running, so this one waits with the shapes it was given.
      let finish = () => {};
      const running = withReleasedExportGeometry(() => new Promise<void>((resolve) => { finish = resolve; }), []);
      const waiting = READERS[name]();
      const refused = assert.rejects(waiting, /The model changed while the result was being prepared/, `${name}: ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
      change();
      finish();
      await Promise.all([running, refused]);
    }
  }
});

it('#14770 an IFCX without geometry is written although the stored shapes cannot be read', async () => {
  await firstOpening();
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  await reopen();
  const { content } = await ifcx(false);
  assert.match(content, /Wall 1/);
  assert.doesNotMatch(content, /usd::usdgeom::mesh/);
});

it('#14770 a solar study has every obstacle of the reopened model, or refuses', async () => {
  const obstacles = async () => (await solar()).map(({ id, triangles }) => [id, triangles.length]).sort();
  await firstOpening();
  const first = await obstacles();
  assert.deepEqual(first.map(([id]) => id), [1, 2, 3, 4, 5]);
  const scene = await reopen();
  assert.deepEqual(await obstacles(), first);
  scene.removeInstancedTemplatesForModel(0);
  await assert.rejects(solar(), /“house” could not be read/, 'an instanced shape is gone');

  await firstOpening();
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  await reopen();
  await assert.rejects(solar(), /“house” could not be read/, 'the copy cannot be read');
});

it('#14770 an appearance preview that starts while a clash run reads takes no shape out of it', async () => {
  await firstOpening();
  const expected = [...(await buildClashCatalog()).refs].sort();
  const scene = await reopen();
  const preview = scene.retainInstancedOccurrence(3, 0), { entities } = model().ifcDataStore;
  // The run asks for the first element's class once it has checked that every shape is there.
  const typeName = entities.getTypeName;
  entities.getTypeName = (id) => { preview.setSuppressed(true); return typeName.call(entities, id); };
  assert.deepEqual([...(await buildClashCatalog()).refs].sort(), expected);
});
