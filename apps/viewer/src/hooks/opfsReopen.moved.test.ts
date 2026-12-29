/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: a reopened model that is turned or moved. Indexes, files and pictures show it where it is now (#14787),
 * and none is made of shapes from before and after when the change comes while the work already waits.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, it, mock } from 'node:test';
import type { BCFProject } from '@ifc-lite/bcf';
import { decodeInstancedShard, encodeInstancedShard, GeometryProcessor } from '@ifc-lite/geometry';
import type { ValidationReport } from '@ifc-lite/ids';
import type { Renderer } from '@ifc-lite/renderer';
import { initSync } from '@ifc-lite/wasm';
import { produceNativeGlb } from '../lib/export/native-glb.js';
import { createSnapshotCapture } from '../lib/export/report/snapshots.js';
import { buildCesiumModelForView } from '../lib/geo/cesium-model-glb.js';
import { buildKmzForResolvedGeoref } from '../lib/geo/kmz-export.js';
import { noteLiveFrame } from '../lib/live-frame-count.js';
import { subscribeModelRotationSync } from '../components/viewer/useModelRotationSync.js';
import { modelRotationBaker } from '../lib/model-placement/rotation-bake.js';
import { buildPlacedSpatialIndex, createPlacementIndexSync } from '../lib/model-placement/spatial-index.js';
import { emptyPlacementState, importPlacements } from '../lib/model-placement/state.js';
import { getGlobalRenderer } from '../lib/renderer-ref.js';
import { registerViewportCapture } from '../lib/viewport-capture.js';
import { createSpatialAdapter } from '../sdk/adapters/spatial-adapter.js';
import { useViewerStore } from '../store/index.js';
import { discardInstancedShards } from '../store/instancedShardQueue.js';
import { fixtureModel } from '../test/store-fixture.js';
import { moveToSharedFrame, rebuildScene } from '../test/reopened-model-control.js';
import { editable, firstOpening, installBrowser, MODEL, reopen, restoreBrowser, SHAPE_EDITS, SHAPELESS_EDITS, wall, withReleasedScene } from '../test/reopened-model-fixture.js';
import { instancedModelRangeOf, withInstancedMeshes, withReleasedExportGeometry } from '../utils/instancedExport.js';
import { runIdsBcfExport } from './ids/idsBcfExport.js';
import { setGlobalRendererRef } from './useBCF.js';

before(() => {
  initSync({ module: readFileSync(new URL('../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url)) }); // assembles the GLB
  installBrowser();
});
after(restoreBrowser);
beforeEach(() => { discardInstancedShards(); modelRotationBaker.clear(); useViewerStore.setState({ mutationViews: new Map(), modelPlacement: emptyPlacementState(), cameraCallbacks: {} }); });

const state = () => useViewerStore.getState();
const model = () => { const found = state().models.get(MODEL); assert.ok(found?.ifcDataStore && found.geometryResult); return { ...found, ifcDataStore: found.ifcDataStore, geometryResult: found.geometryResult }; };
/** Turn the model with the store's own command; `useModelRotationSync` listens meanwhile. */
const turn = async (angle: number) => {
  const stop = subscribeModelRotationSync();
  try { await state().setModelRotation([MODEL], { angle, pivot: [0, 0, 0] }); } finally { stop(); }
};
/** Move the model, as the store and the scene do together. */
const place = (x: number, angle = 0) => {
  const scene = getGlobalRenderer()?.getScene();
  assert.ok(scene);
  (scene as unknown as Awaited<ReturnType<typeof reopen>>).setModelTranslation(0, [x, 0, 0]);
  useViewerStore.setState({ modelPlacement: importPlacements(emptyPlacementState(), new Map([[MODEL, { translation: [x, 0, 0], rotation: { angle, pivot: [0, 0, 0] }, locked: false }]])) });
};
/** One instanced box per [element, x], `width` wide, from an origin on x. */
const shard = (occurrences: [number, number][], width = 1, originX = 0) => encodeInstancedShard(
  [{ positions: new Float32Array([0, 0, 0, width, 0, 0, width, 1, 1, 0, 1, 1]), normals: new Float32Array(12).fill(Math.SQRT1_2), indices: new Uint32Array([0, 1, 2, 0, 2, 3]), origin: [originX, 0, 0] }],
  occurrences.map(([entityId, x]) => ({ templateIndex: 0, entityId, color: [0, 1, 0, 1] as const, transform: [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] })));
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A renderer that takes pictures; `framed` is what the camera was aimed at, as [min x, max x]. */
function photographed(): { framed: number[][]; stop: () => void } {
  const framed: number[][] = [], renderer = getGlobalRenderer();
  assert.ok(renderer);
  const camera = new Proxy({}, { get: (_, name) => name === 'frameBounds' ? (min: { x: number }, max: { x: number }) => { framed.push([min.x, max.x]); }
    : /^get(Position|Target|Up)$/.test(String(name)) ? () => ({ x: 0, y: 0, z: 0 }) : () => 1 });
  const taking = { ...renderer, getCamera: () => camera, getGPUDevice: () => null, renderWithResult: () => true, pendingFrameTables: () => null } as unknown as Renderer;
  setGlobalRendererRef({ current: taking });
  const canvas = document.createElement('canvas');
  canvas.toDataURL = () => 'data:image/png;base64,iVBORw0KGgo=';
  return { framed, stop: registerViewportCapture(taking, canvas, () => ({})) };
}

it('#14787 the pictures of a report are aimed at a reopened model where the frame of a second model puts it', async () => {
  // Only a model without instanced shapes is moved to a shared frame. First in this file: the store remembers which model ids had any.
  await firstOpening([]);
  await reopen();
  const { framed, stop } = photographed(), snapshots = createSnapshotCapture();
  assert.ok(snapshots);
  assert.ok(await snapshots.capture([1]));
  assert.deepEqual(framed, [[0, 1]], 'in place, the camera is aimed at the stored box');

  const annex = { ...fixtureModel('annex', { idOffset: 100 }), loadedAt: 1 }, { geometryResult } = model();
  annex.geometryResult = { meshes: [wall(101, 0, [1, 0, 0, 1])], totalVertices: 8, totalTriangles: 12, coordinateInfo: { ...geometryResult.coordinateInfo, wasmRtcOffset: { x: 1000, y: 2000, z: 0 } } };
  useViewerStore.setState(({ models }) => ({ models: new Map(models).set('annex', annex) }));
  await moveToSharedFrame(MODEL);
  for (const ids of [[1], [1, 101], [101]]) assert.ok(await snapshots.capture(ids));
  assert.deepEqual(framed.slice(1), [[-1000, -999], [-1000, 1], [0, 1]], 'moved to the shared frame');
  stop();
});

it('#14787 an element with a stored and an instanced shape is framed whole once the model is turned, like on a first opening', async () => {
  const aimedAt = async () => {
    const { framed, stop } = photographed(), snapshots = createSnapshotCapture();
    assert.ok(snapshots);
    assert.ok(await snapshots.capture([5]));
    assert.deepEqual(framed, [[-0.5, 21]]);
    await turn(Math.PI / 4);
    rebuildScene(); // as the viewport does after a turn
    for (const id of [5, 4, 1]) assert.ok(await snapshots.capture([id]));
    await turn(0);
    rebuildScene();
    assert.ok(await snapshots.capture([5]));
    assert.deepEqual(framed.at(-1), [-0.5, 21], 'heading 0');
    stop();
    return framed;
  };
  await firstOpening();
  const first = await aimedAt();
  assert.notDeepEqual(first[1], first[0]);
  discardInstancedShards();
  modelRotationBaker.clear();
  await reopen();
  assert.deepEqual(await aimedAt(), first);
});

for (const [opened, open] of [['reopened', reopen], ['newly opened', async () => {}]] as const) {
  it(`#14770 each picture of a report is aimed at where a ${opened} model is when it is taken`, async () => {
    await firstOpening();
    await open();
    const { framed, stop } = photographed(), snapshots = createSnapshotCapture();
    assert.ok(snapshots);
    assert.ok(await snapshots.capture([1]));
    place(50);
    assert.ok(await snapshots.capture([1]));
    assert.ok(await snapshots.capture([5]), 'an ordinary and an instanced shape');
    assert.deepEqual(framed, [[0, 1], [50, 51], [49.5, 71]]);
    stop();
  });
}

it('#14787 an IDS export to BCF aims at an element of a reopened model, also once it is turned', async () => {
  await firstOpening();
  await reopen();
  const drawing = getGlobalRenderer(), { stop } = photographed();
  const report = { source: { kind: 'rules', ruleSet: { name: 'Fire' } }, timestamp: new Date(0), modelInfo: [], summary: {}, specificationResults: [{
    specification: { id: 'fire', name: 'Fire' }, status: 'fail', applicableCount: 1, passedCount: 0, failedCount: 1, passRate: 0,
    entityResults: [{ modelId: MODEL, expressId: 5, globalId: '0555555555555555555555', entityType: 'IfcWall', passed: false, requirementResults: [] }] }] } as unknown as ValidationReport;
  const viewpointNote = async () => {
    let project: BCFProject | undefined;
    await runIdsBcfExport({ report, models: state().models, legacyGeometryResult: null, toViewerGlobalId: (_, id) => id, bcfAuthor: 'a@example.com', emit() {},
      settings: { topicGrouping: 'per-entity', includePassingEntities: false, includeCamera: true, includeSnapshots: false, loadIntoBcfPanel: true },
      setBcfExportProgress() {}, setBcfPanelVisible() {}, setBcfProject: (value) => { project = value; } });
    return /Complete bounds .* were unavailable/.test([...project?.topics.values() ?? []][0]?.description ?? '');
  };
  assert.equal(await viewpointNote(), false, 'in place, the IDS export aims at the element');
  await turn(Math.PI / 2);
  const camera = getGlobalRenderer();
  setGlobalRendererRef({ current: drawing });
  rebuildScene(); // as the viewport does after a turn
  setGlobalRendererRef({ current: camera });
  assert.equal(await viewpointNote(), false, 'turned, it still does');
  stop();
});

it('#14787 the spatial index of a reopened model is built again where a turn puts it', async () => {
  await firstOpening();
  await reopen();
  Object.assign(getGlobalRenderer()!.getScene(), { isFinalizeInProgress: () => false });
  const sync = createPlacementIndexSync(), stop = useViewerStore.subscribe((now, previous) => sync.update(now, previous));
  const spatial = createSpatialAdapter(useViewerStore);
  const everything = { min: [-99, -99, -99] as [number, number, number], max: [99, 99, 99] as [number, number, number] };
  const found = () => spatial.queryBounds(MODEL, everything).map(({ expressId }) => expressId).sort();
  const indexBack = async (what: string, inPlace: number[]) => {
    for (let i = 0; i < 300 && !model().ifcDataStore.spatialIndex; i++) { noteLiveFrame(); await pause(10); }
    assert.deepEqual([...new Set(found())], [1, 2, 3, 4, 5], what);
    // Wall 5 stands 20 m out: only an unturned model has it there.
    assert.deepEqual(spatial.queryBounds(MODEL, { min: [20.1, 0.1, 0.1], max: [20.9, 0.9, 0.9] }).map(({ expressId }) => expressId), inPlace, what);
  };
  try {
    sync.refreshMissing(state());
    await indexBack('unturned', [5]);
    await turn(Math.PI / 2);
    assert.equal(model().ifcDataStore.spatialIndex, undefined, 'the index from before the turn is withdrawn');
    await indexBack('turned', []);
    await turn(0);
    await indexBack('heading 0', [5]);
  } finally { stop(); sync.dispose(); }
});

it('#14770 an index that waited for an export answers where the model is now', async () => {
  await firstOpening();
  await reopen();
  let finish = () => {};
  const running = withReleasedExportGeometry(() => new Promise<void>((resolve) => { finish = resolve; }), []);
  const waiting = buildPlacedSpatialIndex(state(), MODEL);
  await pause(20);
  place(50);
  finish();
  await running;
  assert.equal(await waiting, true);
  const at = (x: number) => [...new Set(model().ifcDataStore.spatialIndex?.queryAABB({ min: [x + 0.1, 0, 0], max: [x + 0.4, 1, 1] }))].sort();
  assert.deepEqual([at(0), at(50)], [[], [1, 3, 5]]);
});

const distinct = (ids: Iterable<number>) => [...new Set(ids)].sort();
/** The elements in the bytes of a GLB. */
async function elementsOfGlb(blob: Blob): Promise<number[]> {
  const bytes = await blob.arrayBuffer(), length = new DataView(bytes).getUint32(12, true);
  const { nodes }: { nodes: { extras?: { expressId?: number } }[] } = JSON.parse(new TextDecoder().decode(bytes.slice(20, 20 + length)));
  return distinct(nodes.flatMap(({ extras }) => extras?.expressId ?? []));
}
/** Each calls `during` once it holds the shapes, while the engine starts, and gives the elements in the file. */
const FILES: Record<string, (during?: () => void | Promise<void>) => Promise<number[]>> = {
  GLB: async (during = () => {}) => elementsOfGlb((await produceNativeGlb(MODEL, model(), { visibleOnly: true, includeMetadata: true, lit: true, colorSource: 'shading' }, undefined, () => queueMicrotask(() => { void during(); }))).blob),
  KMZ: async (during = () => {}) => {
    const { geometryResult, idOffset, maxExpressId } = model();
    const file = await buildKmzForResolvedGeoref({ geometryResult, instancedModelRange: { modelId: MODEL, idOffset, maxExpressId }, name: MODEL, lengthUnitScale: 1, coordinateInfo: geometryResult.coordinateInfo,
      conversion: { id: 1, sourceCRS: 0, targetCRS: 0, eastings: 500_000, northings: 5_500_000, orthogonalHeight: 0 }, crs: { id: 2, name: 'EPSG:32632' } },
    () => ({ async init() { await during(); }, dispose() {}, exportKmzFromMeshes: (meshes) => Uint8Array.from(meshes, (mesh) => mesh.expressId) })); // a file that lists its elements
    assert.ok(file instanceof Uint8Array);
    return distinct(file);
  },
};
for (const [name, write] of Object.entries(FILES)) {
  it(`#14770 a ${name} is refused when the model is turned after its shapes were collected`, async () => {
    await firstOpening();
    await reopen();
    state().replaceEntityMeshes(MODEL, new Map([[1, [wall(1, 3, [1, 0, 0, 1])]]])); // the one a turn rewrites in place
    place(0);
    assert.deepEqual(await write(), [1, 2, 3, 4, 5], 'without a turn, it is written');
    await assert.rejects(write(() => place(0, Math.PI / 2)), /The model changed while|was turned, or moved to line up/);
  });

  it(`#14770 a ${name} is refused when an element that is only in the stored copy is deleted while the file is made`, async () => {
    await firstOpening();
    await reopen();
    const view = editable();
    assert.deepEqual(await write(), [1, 2, 3, 4, 5], 'without an edit, it is written');
    await assert.rejects(write(() => { assert.ok(view.deleteEntity(1)); }), /The model changed while/);
    assert.deepEqual(await write(), [2, 3, 4, 5], 'the next one is written, without the element');
  });

  it(`#14770 a ${name} is written while other people edit properties and names, and refused when an edit can change a shape`, async () => {
    await firstOpening();
    await reopen();
    for (const [edits, saved] of [[SHAPELESS_EDITS, true], [SHAPE_EDITS, false]] as const) {
      for (const [what, edit] of Object.entries(edits)) {
        const view = editable();
        view.setProperty(3, 'Pset_WallCommon', 'FireRating', 'EI30'); // the session had edits before
        const file = write(() => edit(view));
        if (saved) assert.deepEqual(await file, [1, 2, 3, 4, 5], what);
        else await assert.rejects(file, /The model changed while/, what);
      }
    }
    useViewerStore.setState({ mutationViews: new Map() });
    assert.ok(await write(() => { editable().setProperty(1, 'Pset_WallCommon', 'FireRating', 'EI60'); }), 'the first edit of the model');
    const long = editable();
    // 100,000 different properties: comparing them by writing them all out gave up above two million values. 1,000 elements, as many on one are slow.
    for (let i = 0; i < 100_000; i++) long.setProperty(1 + (i % 1000), 'Pset_Own', `P${i}`, i);
    assert.deepEqual(await write(() => { long.setProperty(1, 'Pset_Own', 'P', 'changed'); }), [1, 2, 3, 4, 5], 'a property after 100,000 edits');
  });

  for (const [what, change] of [['moved', () => place(50)], ['turned', () => turn(Math.PI / 2)]] as const) {
    it(`#14770 a ${name} is refused when the model is ${what} while the export waits for an earlier one`, async () => {
      await firstOpening();
      await reopen();
      assert.ok(await write(), 'in place, it is written');
      let finish = () => {};
      const running = withReleasedExportGeometry(() => new Promise<void>((resolve) => { finish = resolve; }), []);
      const refused = assert.rejects(write(), /The model changed while/);
      await pause(20);
      await change();
      finish();
      await running;
      await refused;
      assert.deepEqual(await write(), [1, 2, 3, 4, 5], 'the next one is written');
    });
  }
}

it('#14787 a KMZ is refused when the turn of its model is carried out while the engine starts', async () => {
  await firstOpening();
  await reopen();
  await assert.rejects(FILES.KMZ(() => turn(Math.PI / 2)), /The model changed while/);
  assert.deepEqual(await FILES.KMZ(), [1, 2, 3, 4, 5], 'the next one is written');
});

it('#14770 the world view is still built when an element is renamed meanwhile: nothing would build it again', async () => {
  await firstOpening();
  await reopen();
  const view = editable();
  const building = buildCesiumModelForView({ geometryResult: model().geometryResult, geometryContentVersion: 0, hiddenIds: null, isolatedIds: null,
    visibilityVersion: 0, ghostExceptIds: null, selectedIds: null, ghostVersion: 0 });
  view.setAttribute(1, 'Name', 'Renamed');
  assert.ok((await building).parts.length > 0);
});

/** Run `work` once the scene has really released its shapes; `occurrences` are the instanced ones that can be read back. */
async function released(occurrences: [number, number][], work: (scene: Awaited<ReturnType<typeof reopen>>) => Promise<void>): Promise<void> {
  await firstOpening();
  const scene = await reopen();
  await withReleasedScene(scene, occurrences, () => work(scene));
}
const exportedElements = () => withReleasedExportGeometry((context) =>
  withInstancedMeshes(model().geometryResult, instancedModelRangeOf(MODEL, state().models), context).meshes.map((mesh) => mesh.expressId).sort(), [MODEL]);

it('#14770 an export is whole after the scene released its shapes: the instanced ones that were read back count', async () => {
  await released([[3, 0], [4, 6], [5, -0.5]], async () => {
    assert.deepEqual(await exportedElements(), [1, 2, 3, 4, 5, 5]);
    for (const [name, write] of Object.entries(FILES)) assert.deepEqual(await write(), [1, 2, 3, 4, 5], name);
  });
});

it('#14770 an export is refused when an instanced shape is neither in the released scene nor read back', async () => {
  await released([[3, 0], [5, -0.5]], () => assert.rejects(exportedElements(), /“house” could not be read/));
});

it('#14770 a file is refused when its instanced shapes were read back during a drag that was cancelled', async () => {
  await released([[3, 0], [4, 6], [5, -0.5]], async (scene) => {
    let dragged = false, placed = 0;
    const placeSource = scene.placeAppearanceSource.bind(scene);
    Object.assign(scene, { placeAppearanceSource: (mesh: Parameters<typeof placeSource>[0]) => {
      if (dragged && placed++ === 0) { place(50); queueMicrotask(() => place(0)); } // Escape puts the model back exactly
      return placeSource(mesh);
    } });
    assert.ok(await FILES.GLB(), 'left alone, it is written');
    dragged = true;
    await assert.rejects(FILES.GLB(), /The model changed while/);
    assert.equal(placed, 3, 'the shapes were placed during the drag');
  });
});

/** What can happen to the model while its source file loads. */
const CHANGES: Record<string, () => void | Promise<void>> = {
  removed: () => useViewerStore.setState({ models: new Map() }),
  replaced: () => useViewerStore.setState({ models: new Map([[MODEL, { ...model(), ifcDataStore: { ...model().ifcDataStore }, geometryResult: { ...model().geometryResult, meshes: [] } }]]) }),
  turned: () => turn(Math.PI / 2),
  moved: () => place(50),
};
for (const [what, change] of Object.entries(CHANGES)) {
  it(`#14770 a GLB made from the source file is refused when the model is ${what} while the file loads`, async (t) => {
    t.after(() => mock.restoreAll());
    mock.method(GeometryProcessor.prototype, 'exportGlb', () => new Uint8Array(1));
    await firstOpening();
    await reopen();
    let during: () => void | Promise<void> = () => {};
    const sourceFile = Object.assign(new File(['ISO-10303-21;'], 'house.ifc'), { arrayBuffer: async () => { await during(); return new ArrayBuffer(8); } });
    useViewerStore.setState({ mergeLayers: false, models: new Map([[MODEL, { ...model(), sourceFile }]]) });
    const write = () => produceNativeGlb(MODEL, model(), { visibleOnly: false, includeMetadata: true, lit: true, colorSource: 'rendering' });
    const unchanged = await write();
    assert.deepEqual([unchanged.fromSourceBytes, unchanged.blob.size], [true, 1]);
    during = change;
    await assert.rejects(write(), /The model changed while/);
  });
}

it('#14770 an index built during an appearance preview has the element the preview replaces, also once it is cancelled', async () => {
  await firstOpening();
  const scene = await reopen();
  const preview = scene.retainInstancedOccurrence(4, 0);
  const found = () => [...model().ifcDataStore.spatialIndex?.queryAABB({ min: [6.1, 0.1, -0.9], max: [6.9, 0.9, 0.9] }) ?? []];
  assert.equal(await buildPlacedSpatialIndex(state(), MODEL), true);
  assert.deepEqual(found(), [4], 'without a preview');
  preview.setSuppressed(true);
  assert.equal(await buildPlacedSpatialIndex(state(), MODEL), true);
  assert.deepEqual(found(), [4], 'its box is where the element is');
  preview.setSuppressed(false);
  preview.release();
  assert.deepEqual(found(), [4]);
});

it('#14770 an index built during an appearance preview has a thin element far from the origin where it is', async () => {
  await firstOpening([[3, 0]]);
  const scene = await reopen(), device = getGlobalRenderer()?.getGPUDevice();
  assert.ok(device);
  scene.addInstancedShard(device, decodeInstancedShard(shard([[4, 0]], 0.05, 5_000_000.5)), 0); // an f32 has no value between its two sides
  const found = () => [...model().ifcDataStore.spatialIndex?.queryAABB({ min: [5_000_000.52, 0.1, -0.9], max: [5_000_000.53, 0.9, 0.9] }) ?? []];
  assert.equal(await buildPlacedSpatialIndex(state(), MODEL), true);
  assert.deepEqual(found(), [4], 'without a preview');
  const preview = scene.retainInstancedOccurrence(4, 0);
  preview.setSuppressed(true);
  assert.equal(await buildPlacedSpatialIndex(state(), MODEL), true);
  assert.deepEqual(found(), [4], 'during one');
  preview.release();
});

it('#14770 translated multipart owners leave no ghost pieces after replacement or deletion', async () => {
  // Wall 1 has pieces at 0 and 8, wall 2 at 0.5 and 6.5. Probe inside
  // each piece, between pieces, and inside an unaffected wall at 20.
  await firstOpening([], [wall(1, 8, [1, 0, 0, 1]), wall(2, 6.5, [0, 0, 1, 1])]);
  const spatial = createSpatialAdapter(useViewerStore);
  const read = async () => {
    assert.equal(await buildPlacedSpatialIndex(state(), MODEL), true);
    return [0.2, 1.2, 4.2, 6.7, 8.2, 20.2, 50.2, 51.2, 54.2, 56.7, 58.2, 70.2].map(x => {
      const hits = spatial.queryBounds(MODEL, { min: [x, 0.2, 0.2], max: [x + 0.1, 0.8, 0.8] });
      const ray = spatial.raycast(MODEL, [x, 0.5, -1], [0, 0, 1]);
      const ids = hits.map(hit => hit.expressId).sort();
      assert.deepEqual(ray.map(hit => hit.expressId).sort(), ids, `ray and box at x=${x}`);
      return ids;
    });
  };
  place(50);
  const cold = await read();
  assert.deepEqual(cold, [[], [], [], [], [], [], [1], [2], [], [2], [1], [5]]);
  place(0);
  await reopen();
  place(50);
  assert.deepEqual(await read(), cold, 'both owners moved once and their gap stayed empty');
  const view = editable();
  assert.ok(view.deleteEntity(2));
  state().replaceEntityMeshes(MODEL, new Map([[1, [wall(1, 4, [1, 0, 0, 1])]]]));
  assert.deepEqual(await read(), [[], [], [], [], [], [], [], [], [1], [], [], [5]],
    'only the replacement at x=54 and the untouched sibling at x=70 remain');
});
