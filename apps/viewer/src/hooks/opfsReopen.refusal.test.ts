/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: when an export of a reopened model must write no file, and when it must not be refused.
 * The stored shapes are read at the export, so the model can change in between. A model that was turned or
 * moved to a shared frame since is not refused: its shapes are in memory and went along (#14787).
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, it } from 'node:test';
import { Scene } from '../../../../packages/renderer/src/scene.js';
import { createClashEngine } from '@ifc-lite/clash';
import { MutablePropertyView } from '@ifc-lite/mutations';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { federationRegistry } from '@ifc-lite/renderer';
import { initSync } from '@ifc-lite/wasm';
import { subscribeModelRotationSync } from '../components/viewer/useModelRotationSync.js';
import { buildClashCatalog } from '../lib/clash/clash-catalog.js';
import { gatherClashElements } from '../lib/clash/gather-elements.js';
import { exportModelIfcx } from '../lib/export/model-ifcx-export.js';
import { produceNativeGlb } from '../lib/export/native-glb.js';
import { buildCesiumModelForView } from '../lib/geo/cesium-model-glb.js';
import { spatialReferenceFromIfc } from '../lib/geo/ifc-spatial-reference.js';
import { getGlobalRenderer } from '../lib/renderer-ref.js';
import { modelRotationBaker } from '../lib/model-placement/rotation-bake.js';
import { emptyPlacementState } from '../lib/model-placement/state.js';
import { collectSources } from '../lib/solar-analysis/geometry.js';
import { readModelBounds } from '../sdk/adapters/model-bounds.js';
import { useViewerStore } from '../store/index.js';
import { discardInstancedShards } from '../store/instancedShardQueue.js';
import { fixtureModel } from '../test/store-fixture.js';
import { disk, firstOpening, installBrowser, MODEL, OCCURRENCES, reopen, restoreBrowser, wall } from '../test/reopened-model-fixture.js';
import { withReleasedExportGeometry } from '../utils/instancedExport.js';
import { realignFederationModels, type RealignableModel } from './ingest/federationRealign.js';
import { bringInStoredModelsToRealign, convergeAfterAdd, endAdd, hideUntilConverged } from './ingest/federationStoredModels.js';

let unsubscribe = () => {};
before(() => {
  initSync({ module: readFileSync(new URL('../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url)) }); // assembles the GLB
  installBrowser();
  unsubscribe = subscribeModelRotationSync();
});
after(() => { unsubscribe(); restoreBrowser(); });
const fresh = () => { discardInstancedShards(); disk.deleted.length = 0; modelRotationBaker.clear(); useViewerStore.setState({ mutationViews: new Map(), modelPlacement: emptyPlacementState() }); };
beforeEach(fresh);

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
const readAll = async (what: string) => { for (const [name, read] of Object.entries(READERS)) assert.ok(await read(), `${what}: ${name}`); };
const turn = async (angle: number) => { await state().setModelRotation([MODEL], { angle, pivot: [4, 0, 0] }); };

/** What the user does while the model is turned; each leaves other bounds measured from memory behind. */
const EDITS: Record<string, () => void> = {
  'an element only the stored copy holds is removed': () => remove(1),
  'an instanced element is removed': () => remove(4),
  'an element is meshed again': () => remesh(0),
  'an element is meshed again beyond the model': () => remesh(30),
  'an element is meshed again twice': () => { remesh(0); remesh(0.25); },
};
const remesh = (x: number) => { state().replaceEntityMeshes(MODEL, new Map([[1, [wall(1, x, [1, 0, 0, 1])]]])); };
function remove(id: number): void {
  const edits = new MutablePropertyView(model().ifcDataStore.properties ?? null, MODEL);
  assert.ok(edits.deleteEntity(id));
  useViewerStore.setState({ mutationViews: new Map([[MODEL, edits]]) });
  getGlobalRenderer()?.getScene().removeMeshesForEntities(new Set([id]));
  state().pruneGeometryMeshes(new Set([id]));
}
/** The boxes of the instanced elements, which a stored copy brings back into memory. */
function withInstancedBoxes(): void {
  model().geometryResult.instancedGeometryAabbs = new Map([[3, { min: [0, 0, 0], max: [1, 1, 1] }], [4, { min: [6, 0, 0], max: [7, 1, 1] }]]);
}
/** Every clash with its place and depth, the box of every shape of the run, and the triangles a solar study shades with. */
async function analyses() {
  const { elements } = await gatherClashElements(), { count, refs, kind, aabbs } = await buildClashCatalog();
  const result = await createClashEngine({ backend: 'ts' }).run(elements, [{ id: 'all', name: 'all', a: '*', mode: 'hard' }]);
  const boxes = Array.from({ length: count }, (_, i) => [refs[i], kind[i], ...aabbs.subarray(i * 6, i * 6 + 6)]);
  return {
    clashes: result.clashes.map(({ a, b, status, distance, point, bounds }) => ({ pair: [a.ref, b.ref], status, distance, point, bounds }))
      .sort((x, y) => x.pair[0] - y.pair[0] || x.pair[1] - y.pair[1]),
    boxes: boxes.sort((x, y) => x[0] - y[0] || x[1] - y[1]),
    solar: (await solar()).map(({ id, triangles }) => [id, ...triangles]).sort((x, y) => x[0] - y[0]),
  };
}
/** Open the model the first time, then from its stored copy, and give what `run` finds each time. */
async function firstAndReopened<T>(run: () => Promise<T>, occurrences = OCCURRENCES): Promise<[T, T]> {
  fresh();
  await firstOpening(occurrences);
  const first = await run();
  fresh();
  await reopen();
  return [first, await run()];
}

it('#14787 a reopened model moved to the frame of a second model is whole and in place for every reader', async () => {
  // Only a model without instanced shapes is moved. First in this file: the store remembers for good which model ids had any.
  const [first, reopened] = await firstAndReopened(async () => {
    const idOffset = federationRegistry.registerModel('annex', 7), annex = { ...fixtureModel('annex', { idOffset }), loadedAt: 1 }, { coordinateInfo } = model().geometryResult;
    annex.ifcDataStore = { ...model().ifcDataStore };
    annex.geometryResult = { meshes: [wall(idOffset + 1, 0, [1, 0, 0, 1])], totalVertices: 8, totalTriangles: 12, coordinateInfo: { ...coordinateInfo, wasmRtcOffset: { x: 1000, y: 2000, z: 0 } } };
    useViewerStore.setState(({ models }) => ({ models: new Map(models).set('annex', annex) }));
    const before = await analyses(), added = hideUntilConverged('annex');
    assert.equal(await convergeAfterAdd(added), true);
    endAdd(added);
    assert.deepEqual(model().geometryResult.coordinateInfo.wasmRtcOffset, { x: 1000, y: 2000, z: 0 }, 'the house follows the second model');
    await readAll('moved');
    const after = await analyses();
    assert.deepEqual([before.boxes.length, after.boxes.length], [4, 4]);
    assert.notDeepEqual(after.boxes, before.boxes);
    return after;
  }, []);
  assert.deepEqual(reopened, first);
});

it('#14787 a reopened model that was turned gives every reader the turned shapes, and the first ones again at heading 0', async () => {
  const box = () => readModelBounds(useViewerStore, { modelId: MODEL, expressId: 1 });
  const [first, reopened] = await firstAndReopened(async () => {
    const plain = await analyses(), plainBox = box();
    await turn(Math.PI / 2);
    await readAll('turned');
    const turned = await analyses(), turnedBox = box();
    assert.equal(turned.boxes.length, 6);
    assert.notDeepEqual(turned.boxes, plain.boxes);
    assert.notDeepEqual(turned.solar, plain.solar);
    assert.notDeepEqual(turnedBox, plainBox);
    await turn(0);
    assert.deepEqual([await analyses(), box()], [plain, plainBox], 'heading 0');
    return { plain, turned, turnedBox };
  });
  assert.deepEqual(reopened, first);
});

it('#14787 a reopened model edited while turned clashes where a first opening does, turned and at heading 0', async () => {
  for (const [what, edit] of Object.entries(EDITS)) {
    fresh();
    await firstOpening();
    withInstancedBoxes();
    edit();
    const unturned = await analyses();
    assert.ok(unturned.clashes.length > 0, what);

    const [first, reopened] = await firstAndReopened(async () => {
      withInstancedBoxes();
      await turn(Math.PI / 2);
      edit();
      await readAll(what);
      const turned = await analyses();
      await turn(0);
      assert.deepEqual(await analyses(), unturned, `${what}: heading 0`);
      return turned;
    });
    assert.deepEqual(reopened, first, what);
  }
});

it('#14787 a reopened model aligned to another model is whole and in place for every reader', async () => {
  const projectedCRS: ProjectedCRS = { id: 4, name: 'EPSG:2056', verticalDatum: 'EPSG:5729', mapUnitScale: 1 };
  const placed = (eastings: number) => {
    const mapConversion: MapConversion = { id: 1, sourceCRS: 2, targetCRS: 3, eastings, northings: 0, orthogonalHeight: 0, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 };
    return spatialReferenceFromIfc({ mapConversion, projectedCRS, lengthUnitScale: 1 });
  };
  const nothing = () => {}, places: Record<string, ReturnType<typeof placed>> = { [MODEL]: placed(0), annex: placed(500) };
  // With a mesh in memory the alignment measures bounds from it as well.
  for (const [what, before] of Object.entries({ 'nothing in memory': nothing, 'an element meshed again': () => remesh(0) })) {
    const [first, reopened] = await firstAndReopened(async () => {
      before();
      const idOffset = federationRegistry.registerModel('annex', 7), annex = fixtureModel('annex', { idOffset }), { coordinateInfo } = model().geometryResult;
      annex.ifcDataStore = { ...model().ifcDataStore };
    annex.geometryResult = { meshes: [wall(idOffset + 1, 0, [1, 0, 0, 1])], totalVertices: 8, totalTriangles: 12, coordinateInfo: structuredClone(coordinateInfo) };
      useViewerStore.setState(({ models }) => ({ models: new Map(models).set('annex', annex) }));
      const apart = await analyses();
      assert.notEqual(await bringInStoredModelsToRealign('annex'), 'refused', 'its shapes are read first');
      const result = await realignFederationModels<RealignableModel>({
        models: [...state().models], anchorModelId: 'annex', anchorModel: annex,
        resolveGeoref: (id, { geometryResult }) => ({ spatialReference: places[id], coordinateInfo: geometryResult?.coordinateInfo }),
        commit: (patches) => { for (const [id, patch] of patches) state().updateModel(id, patch); },
      });
      assert.ok(!result.stale);
      assert.deepEqual([result.counts.aligned, result.movedModelIds], [1, [MODEL]], `${what}: the house was moved`);
      state().bumpGeometryContentVersion(); // as the re-align does after it
      await readAll(what);
      const together = await analyses();
      assert.notDeepEqual(together.boxes, apart.boxes);
      return together;
    });
    assert.deepEqual(reopened, first, what);
  }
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
      await new Promise((resolve) => setTimeout(resolve, 20));
      const refused = assert.rejects(READERS[name](), /The model changed while the result was being prepared/, `${name}: ${what}`);
      change(); // in the same step as the click: the model is bound when the export is asked for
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

/** An error after the stored scene is drawn takes it off again before the file is read, and keeps the stored copy. */
it('#14790 leaves nothing of the stored scene behind when its shapes cannot be listed', async (t) => {
  await firstOpening();
  const { commitDirectSnapshot, isInstancedEntity } = Scene.prototype;
  let committed = false, failed = 0;
  t.mock.method(Scene.prototype, 'commitDirectSnapshot', function (this: Scene, ...args: Parameters<typeof commitDirectSnapshot>) {
    committed = commitDirectSnapshot.apply(this, args);
    return committed;
  });
  t.mock.method(Scene.prototype, 'isInstancedEntity', function (this: Scene, id: number) {
    if (committed && !failed) { failed++; throw new RangeError('Array buffer allocation failed'); }
    return isInstancedEntity.call(this, id);
  });
  await assert.rejects(reopen(), /the stored copy was used/, 'the file is read instead');
  assert.equal(failed, 1, 'the error came after the scene was drawn');
  const scene = getGlobalRenderer()?.getScene();
  assert.ok(scene);
  assert.equal(scene.hasDirectSnapshot?.(), false);
  assert.deepEqual([scene.getBatchedMeshes().length, scene.getInstancedEntityCount()], [0, 0]);
  assert.deepEqual(disk.deleted, [], 'the stored copy is good and stays');

  const again = await reopen();
  assert.equal(again.hasDirectSnapshot(), true, 'and serves the next opening');
});
