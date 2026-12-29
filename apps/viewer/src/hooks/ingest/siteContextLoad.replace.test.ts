/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #10481 review: one site context per scene holds on every path. A
 * site-context model of kind K that arrives (from the panel's fetch or from a
 * dropped GLB) replaces the loaded model of kind K, new model first; a failed
 * arrival keeps the old one. Driven through the real shared loader
 * (`loadSiteContextModel`) with real GLB bytes; `finalize` registers the
 * model in the store as the federation does.
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { encodeContextSnapshotGlb, encodeSiteContextGlb, type ContextSnapshot, type SiteContextDocument } from '@ifc-lite/site-context';
import { useViewerStore, type FederatedModel } from '@/store';
import { fixtureModel } from '@/test/store-fixture';
import { resolve } from '@/i18n/registry';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import { __setSiteContextWorkerFactoryForTest, type SiteContextWorkerLike } from '@/lib/site-context/site-context-client';
import type { SiteContextWorkerRequest, SiteContextWorkerResponse } from '@/lib/site-context/site-context-job';
import { loadSiteContext } from '@/lib/site-context/site-context-fetch';
import { modelProjectedCentre } from '@/lib/site-context/site-context-anchor';
import { convergeFederationRtcFrame } from './federationRtcRebase';
import type { ModelLoadOptions } from '../modelLoadOptions.js';
import { loadSiteContextModel } from './siteContextLoad';
import { expectSceneMatchesCategories } from '@/test/site-context-scene';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene';
import { contextBudgetLedger, markContextGpuOwnership } from '@/lib/site-context/context-budget-session';
import { clearSceneSupersedingReplays } from '@/components/viewer/geometry-rebuild';

const initial = useViewerStore.getState();

function terrainGlb(kind: 'terrain' | 'parcel' = 'terrain', complete = true): Uint8Array {
  const doc: SiteContextDocument = {
    crs: 'EPSG:2056', verticalCrs: 'EPSG:5728', origin: [2_600_000, 1_200_000, 500],
    layers: [{
      kind,
      features: [{
        id: `${kind}:r0c0`, ifcType: kind === 'parcel' ? 'IfcSite' : 'IfcGeographicElement', name: `${kind} r0c0`, origin: [2_600_000, 1_200_000, 500],
        mesh: { positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]) },
        attributes: { PredefinedType: 'TERRAIN' }, provenance: {},
      }],
      attribution: [], issues: [], complete,
    }],
  };
  return encodeSiteContextGlb(doc);
}

/** What `useIfc().addModel` → `loadFile` → the site-context branch does, with `finalize` registering the model. */
async function load(modelId: string, bytes: Uint8Array, options: Pick<ModelLoadOptions, 'siteContextArrival'> & { failFinalize?: boolean } = {}): Promise<string | null> {
  let registered = false;
  const errors: string[] = [];
  await loadSiteContextModel({
    buffer: bytes.slice().buffer, modelId, fileName: 'context.glb', fileSizeMB: 0, targetKind: 'federated', totalStartTime: 0, wasHidden: false,
    trace: NOOP_LOAD_TRACE, isStale: () => false, setProgress: () => {}, settleLoadUi: () => {}, onPrimary: () => {},
    finalize: async (dataStore, geometryResult) => {
      if (options.failFinalize) throw new Error('GPU upload failed');
      const model = { ...fixtureModel(modelId), name: 'context.glb', ifcDataStore: dataStore, geometryResult, loadedAt: Date.now() } as unknown as FederatedModel;
      useViewerStore.setState((s) => ({ models: new Map([...s.models, [modelId, model]]) }));
      markContextGpuOwnership(budgetScene.scene, geometryResult.meshes);
      budgetScene.scene.appendToBatches(geometryResult.meshes, budgetScene.device, budgetScene.pipeline, false);
      registered = true;
    },
    loadSibling: () => {}, onError: (_code, message) => { errors.push(message); },
    ...(options.siteContextArrival ? { arrival: options.siteContextArrival } : {}),
  });
  expectSceneMatchesCategories();
  return registered && errors.length === 0 ? modelId : null;
}

const terrains = () => [...useViewerStore.getState().siteContextModels].filter(([, r]) => r.kind === 'terrain').map(([id]) => id);
const inScene = () => [...useViewerStore.getState().models.keys()];
const category = () => useViewerStore.getState().siteContextCategories.terrain;

/** A worker the test drives, sending one real terrain GLB. */
class FakeWorker implements SiteContextWorkerLike {
  onmessage: ((event: MessageEvent<SiteContextWorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  id = 0;
  postMessage(message: SiteContextWorkerRequest): void { this.id = message.id; }
  terminate(): void {}
  send(message: Omit<SiteContextWorkerResponse, 'id'>): void {
    this.onmessage?.({ data: { ...message, id: this.id } as SiteContextWorkerResponse } as MessageEvent<SiteContextWorkerResponse>);
  }
}
let worker: FakeWorker;
let budgetScene: ReturnType<typeof appearanceInstanceScene>;
beforeEach(() => { budgetScene = appearanceInstanceScene([]); worker = new FakeWorker(); __setSiteContextWorkerFactoryForTest(() => worker); });
afterEach(() => {
  __setSiteContextWorkerFactoryForTest(null);
  useViewerStore.setState(initial, true);
  clearSceneSupersedingReplays(budgetScene.scene);
});

let next = 0;
/** The panel: the real fetch orchestrator, its addModel the real shared loader. */
async function loadFromPanel(kind: 'terrain' | 'parcel' = 'terrain', anchorModelId = 'anchor', { gap = '', east = 2_600_000, whileLoading = () => {}, drapeImagery = undefined as (() => Promise<void>) | undefined } = {}): Promise<string> {
  const run = loadSiteContext({
    anchorModelId, centre: { x: east, y: 1_200_000 }, radius: 100, categories: [kind], imagery: drapeImagery !== undefined, ...(drapeImagery ? { drapeImagery } : {}),
    addModel: (_file, { name, siteContextArrival }) => load(`panel-${++next}`, terrainGlb(kind, !gap), { siteContextArrival }).then((id) => { if (id) useViewerStore.getState().updateModel(id, { name }); return id; }),
    removeModel: (id) => useViewerStore.getState().removeModel(id),
  });
  expectSceneMatchesCategories();
  whileLoading();
  worker.send({ type: 'category', kind, bytes: terrainGlb(kind), hasGeometry: true, complete: !gap, attribution: [], issues: gap ? [{ code: 'gap', severity: 'warning', message: gap }] : [] } as Omit<SiteContextWorkerResponse, 'id'>);
  worker.send({ type: 'complete', stats: { requests: 1, bytes: 1, cacheHits: 0 } } as Omit<SiteContextWorkerResponse, 'id'>);
  await run;
  expectSceneMatchesCategories();
  return [...useViewerStore.getState().siteContextModels].filter(([, r]) => r.kind === kind).map(([id]) => id).at(-1)!;
}


test('panel terrain, then a dropped terrain GLB: one terrain in the scene, and the category points at it', async () => {
  const fromPanel = await loadFromPanel();
  // Add before remove: when the panel terrain leaves the scene, the dropped one is already in it.
  let droppedWasIn: boolean | null = null;
  const stop = useViewerStore.subscribe((s) => { if (droppedWasIn === null && !s.models.has(fromPanel)) droppedWasIn = s.models.has('dropped'); });
  await load('dropped', terrainGlb());
  stop();
  assert.equal(droppedWasIn, true);
  assert.deepEqual(terrains(), ['dropped']);
  assert.equal(inScene().includes(fromPanel), false, 'the panel terrain left the scene');
  assert.equal(category()?.modelId, 'dropped');
  assert.equal(category()?.anchorModelId, undefined, 'a dropped file was not loaded around a model');
});

test('a dropped terrain GLB, then panel terrain: one terrain, loaded around the anchor', async () => {
  await load('dropped', terrainGlb());
  const fromPanel = await loadFromPanel();
  assert.deepEqual(terrains(), [fromPanel]);
  assert.equal(inScene().includes('dropped'), false);
  assert.equal(category()?.modelId, fromPanel);
  assert.equal(category()?.anchorModelId, 'anchor');
});

test('the same terrain GLB dropped twice: one terrain', async () => {
  await load('first', terrainGlb());
  await load('second', terrainGlb());
  assert.deepEqual(terrains(), ['second']);
  assert.deepEqual(inScene(), ['second']);
});

test('a dropped GLB that fails to load keeps the terrain that was there', async () => {
  await load('first', terrainGlb());
  assert.equal(await load('broken', terrainGlb(), { failFinalize: true }), null);
  assert.deepEqual(terrains(), ['first']);
  assert.deepEqual(inScene(), ['first']);
  assert.equal(category()?.modelId, 'first');
});

test('panel terrain loaded twice: the second replaces the first, new one in before the old one leaves', async () => {
  const first = await loadFromPanel();
  let secondWasIn: boolean | null = null;
  const stop = useViewerStore.subscribe((s) => { if (secondWasIn === null && !s.models.has(first)) secondWasIn = s.models.size > 0 && terrains().some((id) => id !== first); });
  const second = await loadFromPanel();
  stop();
  assert.deepEqual(terrains(), [second]);
  assert.equal(secondWasIn, true);
  assert.equal(category()?.modelId, second);
});

test('complete Swiss terrain stays when a reload of the same area comes back incomplete (#15385)', async () => {
  const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 12, z: 20 } };
  const coordinateInfo = { shiftedBounds: box, originalBounds: box, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false };
  const anchor: FederatedModel = {
    ...fixtureModel('anchor'), geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo },
    spatialReference: spatialReferenceFromIfc({
      coordinateInfo, lengthUnitScale: 1, projectedCRS: { id: 3, name: 'EPSG:2056', mapUnitScale: 1 },
      mapConversion: { id: 1, sourceCRS: 2, targetCRS: 3, eastings: 2_600_000, northings: 1_200_000, orthogonalHeight: 500, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
    }),
  };
  useViewerStore.setState({ models: new Map([['anchor', anchor]]) });
  const whole = await loadFromPanel();
  assert.equal(await loadFromPanel('terrain', 'anchor', { gap: 'tile 3 answered 503' }), whole);
  assert.deepEqual(inScene(), ['anchor', whole]);
  assert.deepEqual([category()?.status, category()?.modelId], ['error', whole]);
  assert.deepEqual(category()?.issues.map(issue => issue.message), [resolve('featureRefusal.site.completeKept'), 'tile 3 answered 503']);

  // Images that fail on the kept terrain are one more reason; the reload stays a failed one.
  assert.equal(await loadFromPanel('terrain', 'anchor', { gap: 'tile 3 answered 503', drapeImagery: async () => { throw new Error('no images'); } }), whole);
  assert.equal(category()?.status, 'error');
  assert.deepEqual(category()?.issues.map(issue => issue.code), ['site-context-load-failed', 'gap', 'imagery-failed']);

  // Another place is another area: there, part of the terrain is better than the old one.
  const elsewhere = await loadFromPanel('terrain', 'anchor', { gap: 'tile 3 answered 503', east: 2_600_050 });
  assert.notEqual(elsewhere, whole);
  assert.deepEqual(terrains(), [elsewhere]);
  assert.equal(category()?.status, 'partial');

  // What a reload brings after the project moved is for the old place: complete or not, it stays out.
  const again = await loadFromPanel();
  const shifted = { min: { x: 500, y: 0, z: 0 }, max: { x: 520, y: 12, z: 20 } };
  const moves = {
    georeference: () => useViewerStore.setState({ georefMutations: new Map([['anchor', { mapConversion: { eastings: 2_600_500 } }]]) }),
    'geometry alone': () => useViewerStore.getState().updateModel('anchor', {
      geometryResult: { ...anchor.geometryResult!, coordinateInfo: { ...coordinateInfo, shiftedBounds: shifted, originalBounds: shifted } },
    }),
    'the workspace': () => {
      const { openReposition, previewModelTranslation, applyModelTranslation } = useViewerStore.getState();
      openReposition(['anchor']);
      previewModelTranslation([500, 0, 0]);
      assert.notEqual(useViewerStore.getState().siteContextAbort, null, 'a move that is only being dragged does not count');
      applyModelTranslation();
    },
    'a turn': () => useViewerStore.getState().setModelRotation(['anchor'], { angle: Math.PI / 2, pivot: [500, 0, 0] }),
    'bounds rewritten in place': () => {
      // As the rotation bake does it: the store publishes nothing.
      const { geometryResult } = useViewerStore.getState().models.get('anchor')!;
      geometryResult!.coordinateInfo = { ...coordinateInfo, shiftedBounds: shifted };
    },
  };
  const unmoved = useViewerStore.getState().modelPlacement;
  for (const [by, whileLoading] of Object.entries(moves)) for (const gap of ['tile 3 answered 503', '']) {
    useViewerStore.setState({ georefMutations: new Map(), modelPlacement: unmoved });
    useViewerStore.getState().updateModel('anchor', { geometryResult: { ...anchor.geometryResult!, coordinateInfo } });
    assert.equal(await loadFromPanel('terrain', 'anchor', { gap, whileLoading }), again, by);
    assert.deepEqual(inScene(), ['anchor', again], by);
    assert.deepEqual([category()?.status, category()?.modelId], ['done', again], by);
    assert.equal(useViewerStore.getState().siteContextAbort, null, 'the run is over');
  }
});

test('a new render frame for the model during a load is no move (#15385)', async () => {
  const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 12, z: 20 } };
  const info = () => ({ shiftedBounds: structuredClone(box), originalBounds: structuredClone(box), originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false });
  const spatialReference = spatialReferenceFromIfc({
    coordinateInfo: info(), lengthUnitScale: 1, projectedCRS: { id: 3, name: 'EPSG:2056', mapUnitScale: 1 },
    mapConversion: { id: 1, sourceCRS: 2, targetCRS: 3, eastings: 2_600_000, northings: 1_200_000, orthogonalHeight: 500, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1 },
  });
  assert.ok(spatialReference);
  const mesh = (): MeshData => ({ expressId: 1, positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1], origin: [0, 0, 0] });
  const geometry = (coordinateInfo: CoordinateInfo) => ({ meshes: [mesh()], totalVertices: 3, totalTriangles: 1, coordinateInfo });
  // Aligned to a reference in the same system; the model added below brings the first RTC offset.
  const anchor = { ...fixtureModel('anchor'), loadState: 'complete', loadedAt: 1, geometryResult: geometry(info()),
    spatialReference, alignmentReference: { spatialReference, coordinateInfo: info() } } as FederatedModel;
  const far = { ...fixtureModel('far'), ifcDataStore: null, loadState: 'complete', loadedAt: 2,
    geometryResult: geometry({ ...info(), wasmRtcOffset: { x: 500, y: -300, z: 20 } }) } as FederatedModel;
  useViewerStore.setState({ models: new Map([['anchor', anchor]]) });
  const before = modelProjectedCentre('anchor');
  const runs: Array<AbortController | null> = [];
  const loaded = await loadFromPanel('terrain', 'anchor', { whileLoading: () => {
    runs.push(useViewerStore.getState().siteContextAbort);
    useViewerStore.setState(s => ({ models: new Map([...s.models, ['far', far]]) }));
    convergeFederationRtcFrame();
    const { shiftedBounds, wasmRtcOffset } = useViewerStore.getState().models.get('anchor')!.geometryResult!.coordinateInfo;
    assert.deepEqual(wasmRtcOffset, { x: 500, y: -300, z: 20 }, 'the frame has changed');
    assert.equal(shiftedBounds.min.x, -500);
    assert.deepEqual(modelProjectedCentre('anchor'), before, 'and the place has not');
  } });
  assert.deepEqual(runs.map(run => run?.signal.aborted), [false]);
  assert.deepEqual(terrains(), [loaded]);
  assert.equal(category()?.status, 'done');
});

test('only the arriving kind is replaced: a loaded parcel stays when terrain arrives', async () => {
  useViewerStore.setState((s) => ({ models: new Map([...s.models, ['parcel-model', fixtureModel('parcel-model')]]) }));
  useViewerStore.getState().registerSiteContextModel('parcel-model', { kind: 'parcel', attribution: [], issues: [], complete: true, origin: [0, 0, 0] });
  useViewerStore.getState().recordArrivedSiteContextCategory('parcel', { status: 'done', modelId: 'parcel-model' });
  await load('dropped', terrainGlb());
  assert.equal(useViewerStore.getState().siteContextModels.get('parcel-model')?.kind, 'parcel');
  assert.ok(inScene().includes('parcel-model'));
});

test('a terrain-only load around model B leaves the parcel loaded around model A, with its record and note', async () => {
  const parcel = await loadFromPanel('parcel', 'A');
  await loadFromPanel('terrain', 'B');
  const state = useViewerStore.getState();
  assert.ok(state.models.has(parcel), 'the parcel is still in the scene');
  assert.equal(state.siteContextCategories.parcel?.modelId, parcel, 'and its category record still points at it');
  assert.equal(state.siteContextCategories.parcel?.anchorModelId, 'A', 'loaded around A');
  assert.equal(state.siteContextCategories.terrain?.anchorModelId, 'B');
  expectSceneMatchesCategories();
});

/** One Swiss category with a given number of triangles, no vertices shared, split over its features. */
function swissLayer(kind: 'terrain' | 'buildings', features: number, triangles: number): Uint8Array {
  const each = Math.ceil(triangles / features);
  const positions = new Float32Array(each * 9);
  const normals = new Float32Array(each * 9);
  for (let i = 0; i < each; i++) {
    positions.set([i % 100, 0, 0, (i % 100) + 1, 0, 0, i % 100, 1, 0], i * 9);
    normals.set([0, 0, 1, 0, 0, 1, 0, 0, 1], i * 9);
  }
  const mesh = { positions, normals, indices: Uint32Array.from({ length: each * 3 }, (_, i) => i) };
  return encodeSiteContextGlb({
    crs: 'EPSG:2056', verticalCrs: 'EPSG:5728', origin: [2_600_000, 1_200_000, 500],
    layers: [{
      kind, attribution: [], issues: [], complete: true,
      features: Array.from({ length: features }, (_, i) => ({
        id: `${kind}:${i}`, ifcType: kind === 'terrain' ? 'IfcGeographicElement' : 'IfcBuilding', name: `${kind} ${i}`,
        origin: [2_600_000, 1_200_000, 500] as [number, number, number], mesh, attributes: {}, provenance: {},
      })),
    }],
  });
}

// Triangle counts measured in central Zurich.
for (const { radius, terrain, buildings } of [
  { radius: 200, terrain: 492_000, buildings: 66_000 },
  { radius: 500, terrain: 504_000, buildings: 539_000 },
]) {
  test(`#14395 Swiss terrain and buildings at ${radius} m load, and load again with the same settings`, async () => {
    const layers = { terrain: swissLayer('terrain', 16, terrain), buildings: swissLayer('buildings', 126, buildings) };
    for (const round of ['first', 'second']) {
      for (const [kind, bytes] of Object.entries(layers)) {
        assert.equal(await load(`${kind}-${round}`, bytes), `${kind}-${round}`, `${kind}, ${round} load`);
      }
    }
    assert.deepEqual(inScene().sort(), ['buildings-second', 'terrain-second']);
  });
}

test('multi-layer context snapshot scopes persistent entityIds to plan.here without double-counting siblings', async () => {
  const origin: [number, number, number] = [500_000, 6_400_000, 100];
  const extent: [number, number, number, number] = [500_000, 6_400_000, 500_010, 6_400_010];
  const layer = (kind: 'terrain' | 'buildings', count: number): ContextSnapshot['layers'][number] => ({
    kind, complete: true, attribution: [], issues: [],
    coverage: { status: 'complete', requestedExtent: extent, receivedExtent: extent, reasons: [] },
    features: Array.from({ length: count }, (_, i) => ({
      id: `${kind}:${i}`, sourceId: 'control', sourceObjectId: `${i}`, name: `${kind} ${i}`,
      ifcType: kind === 'terrain' ? 'IfcGeographicElement' : 'IfcBuilding', origin, attributes: {}, provenance: {},
      mesh: {
        positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
      },
    })),
  });
  const multiBytes = await encodeContextSnapshotGlb({
    frame: { crs: 'EPSG:3006', verticalCrs: 'EPSG:5613', origin, axes: 'east-north-up', unit: 'metre' },
    requiredCapabilities: ['source-provenance', 'usage-policy'],
    sources: [{
      id: 'control', providerId: 'synthetic-controls', datasetId: 'control-plane', release: 'v1',
      frame: { crs: 'EPSG:3006', verticalCrs: 'EPSG:5613', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
      operation: { kind: 'identity', description: 'Synthetic control plane in its authored frame.', accuracyMetres: null },
      rights: { display: 'allow', analysis: 'unknown', export: 'unknown', offline: 'allow', cache: 'allow' }, provenance: {},
    }],
    layers: [layer('terrain', 1), layer('buildings', 10)],
  });
  const siblingFiles: File[] = [];
  const beforeIds = contextBudgetLedger.snapshot().used.entityIds;
  await loadSiteContextModel({
    buffer: multiBytes.slice().buffer,
    modelId: 'multi-terrain',
    fileName: 'multi.glb',
    fileSizeMB: 0,
    targetKind: 'federated',
    totalStartTime: 0,
    wasHidden: false,
    trace: NOOP_LOAD_TRACE,
    isStale: () => false,
    setProgress: () => {},
    settleLoadUi: () => {},
    onPrimary: () => {},
    finalize: async (dataStore, geometryResult) => {
      const model = { ...fixtureModel('multi-terrain'), name: 'multi.glb', ifcDataStore: dataStore, geometryResult, loadedAt: Date.now() } as unknown as FederatedModel;
      useViewerStore.setState((s) => ({ models: new Map([...s.models, ['multi-terrain', model]]) }));
      markContextGpuOwnership(budgetScene.scene, geometryResult.meshes);
      budgetScene.scene.appendToBatches(geometryResult.meshes, budgetScene.device, budgetScene.pipeline, false);
    },
    loadSibling: (file) => { siblingFiles.push(file); },
    onError: (_code, msg) => { throw new Error(`unexpected error: ${msg}`); },
  });
  assert.equal(siblingFiles.length, 1);
  const afterTerrainIds = contextBudgetLedger.snapshot().used.entityIds - beforeIds;
  // Terrain layer has 1 feature (+2 overhead = 3 entityIds), NOT terrain + 10 buildings (13).
  assert.equal(afterTerrainIds, 3);
  const siblingBytes = new Uint8Array(await siblingFiles[0]!.arrayBuffer());
  assert.equal(await load('multi-buildings', siblingBytes), 'multi-buildings');
  const totalIds = contextBudgetLedger.snapshot().used.entityIds - beforeIds;
  // Total entityIds across both models equals 3 (terrain) + 12 (10 buildings + 2) = 15, zero double counting.
  assert.equal(totalIds, 15);
});
