/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A whole category loaded around a project must be placed in that project's frame. When the
 * federation could not place it, the shared loader takes it out again and says so, and the
 * layer it would have replaced stays. A placed one is recorded with the project position it
 * was fetched for from the moment it is registered. Real loader and GLB bytes; `finalize`
 * registers the model with the alignment result the federation reports.
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { contextSnapshotFromCityModel, encodeContextSnapshotGlb, encodeSiteContextGlb } from '@ifc-lite/site-context';
import { useViewerStore, type FederatedModel } from '@/store';
import { clearSceneSupersedingReplays } from '@/components/viewer/geometry-rebuild';
import { contextBudgetLedger, markContextGpuOwnership } from '@/lib/site-context/context-budget-session';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene';
import { expectSceneMatchesCategories } from '@/test/site-context-scene';
import { fixtureModel } from '@/test/store-fixture';
import type { SiteContextArrival } from '../modelLoadOptions.js';
import { loadSiteContextModel } from './siteContextLoad';

type Alignment = FederatedModel['federationAlignmentStatus'];

const initial = useViewerStore.getState();
let gpu: ReturnType<typeof appearanceInstanceScene>;
beforeEach(() => {
  gpu = appearanceInstanceScene([]);
  useViewerStore.setState({ models: new Map([['project', fixtureModel('project')]]) });
});
afterEach(() => {
  useViewerStore.setState(initial, true);
  clearSceneSupersedingReplays(gpu.scene);
});

const terrainGlb = () => encodeSiteContextGlb({
  crs: 'EPSG:2056', verticalCrs: 'EPSG:5728', origin: [2_600_000, 1_200_000, 500],
  layers: [{
    kind: 'terrain',
    features: [{
      id: 'terrain:r0c0', ifcType: 'IfcGeographicElement', name: 'terrain r0c0', origin: [2_600_000, 1_200_000, 500],
      mesh: {
        positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
      },
      attributes: { PredefinedType: 'TERRAIN' }, provenance: {},
    }],
    attribution: [], issues: [], complete: true,
  }],
});

/** Start a worldwide run for one category, as the panel does. */
function startRun(options: Partial<SiteContextArrival> = {}, kind: 'terrain' | 'buildings' = 'terrain'): SiteContextArrival {
  const run = new AbortController();
  useViewerStore.getState().beginSiteContextRequest({
    anchorModelId: 'project', centre: { x: 7.4, y: 46.9, crs: 'EPSG:4326' }, radius: 100,
    categories: [kind], imagery: false, startedAt: 0,
  }, run);
  return {
    run, anchorModelId: 'project', wholeCategory: true, worldwideAnchor: { modelId: 'project', declaration: 'position 1', radius: 100, approximate: true },
    isCurrent: () => useViewerStore.getState().siteContextAbort === run && !run.signal.aborted,
    ...options,
  };
}

/** Load the terrain, or another category, through the shared loader; the federation ends with `alignment`. Returns the errors it reported. */
async function load(
  modelId: string, alignment: Alignment, arrival?: SiteContextArrival, glb = terrainGlb(),
): Promise<Array<{ code: string; message: string }>> {
  const errors: Array<{ code: string; message: string }> = [];
  let settled = 0;
  await loadSiteContextModel({
    buffer: glb.slice().buffer, modelId, fileName: 'context.glb', fileSizeMB: 0, targetKind: 'federated',
    totalStartTime: 0, wasHidden: false, trace: NOOP_LOAD_TRACE,
    isStale: () => false, setProgress: () => {}, settleLoadUi: () => { settled++; }, onPrimary: () => {}, loadSibling: () => {},
    finalize: async (dataStore, geometryResult) => {
      const model: FederatedModel = { ...fixtureModel(modelId), ifcDataStore: dataStore, geometryResult, federationAlignmentStatus: alignment };
      useViewerStore.setState(state => ({ models: new Map([...state.models, [modelId, model]]) }));
      markContextGpuOwnership(gpu.scene, geometryResult.meshes);
      gpu.scene.appendToBatches(geometryResult.meshes, gpu.device, gpu.pipeline, false);
    },
    onError: (code, message) => { errors.push({ code, message }); },
    ...(arrival ? { arrival } : {}),
  });
  assert.equal(settled, 1, 'the load ends once');
  expectSceneMatchesCategories();
  return errors;
}

const loaded = () => [...useViewerStore.getState().models.keys()];
const terrain = () => useViewerStore.getState().siteContextCategories.terrain;

for (const alignment of ['same-crs', 'reprojected', 'identity'] as const) {
  test(`a whole category placed as "${alignment}" is kept`, async () => {
    assert.deepEqual(await load('city', alignment, startRun()), []);
    assert.deepEqual(loaded(), ['project', 'city']);
    assert.deepEqual([terrain()?.status, terrain()?.modelId], ['done', 'city']);
  });
}

for (const alignment of ['failed', 'none', 'anchor', undefined] as const) {
  test(`a whole category the federation left as "${alignment}" is taken out and refused`, async () => {
    const used = contextBudgetLedger.snapshot().used;
    const errors = await load('city', alignment, startRun());
    assert.deepEqual(errors.map(error => error.code), ['site-context-placement']);
    assert.ok(errors[0].message, 'the panel lists a reason');
    assert.deepEqual(loaded(), ['project']);
    assert.equal(useViewerStore.getState().siteContextModels.size, 0, 'it was never registered as site context');
    assert.equal(terrain()?.modelId, undefined);
    clearSceneSupersedingReplays(gpu.scene);
    assert.deepEqual(contextBudgetLedger.snapshot().used, used, 'its share of the context budget is free again');
  });
}

test('a refused whole category leaves the loaded one of its kind in place', async () => {
  await load('first', 'same-crs', startRun());
  const errors = await load('second', 'failed', startRun());
  assert.equal(errors.length, 1);
  assert.deepEqual(loaded(), ['project', 'first']);
  assert.deepEqual([...useViewerStore.getState().siteContextModels.keys()], ['first']);
  assert.equal(terrain()?.modelId, 'first');
});

test('a site context file dropped on the viewer is still shown when it cannot be placed', async () => {
  assert.deepEqual(await load('dropped', 'failed'), []);
  assert.deepEqual(loaded(), ['project', 'dropped']);
  assert.equal(terrain()?.modelId, 'dropped');
});

test('the project position is on the record in the same step that registers the model', async () => {
  const seen: unknown[] = [];
  const stop = useViewerStore.subscribe(state => {
    const record = state.siteContextModels.get('city');
    if (record) seen.push(record.worldwideAnchor);
  });
  await load('city', 'same-crs', startRun());
  stop();
  assert.ok(seen.length > 0);
  assert.deepEqual(seen[0], { modelId: 'project', declaration: 'position 1', radius: 100, approximate: true });
  assert.deepEqual(new Set(seen).size, 1, 'and no later step changes it');
});

test('a run without a project position records none', async () => {
  await load('city', 'same-crs', startRun({ worldwideAnchor: undefined }));
  const record = useViewerStore.getState().siteContextModels.get('city');
  assert.ok(record);
  assert.equal('worldwideAnchor' in record, false);
});

test('a lost part of the area comes before the remarks on single buildings', async () => {
  const lost = 'Berlin LoD2 tile 392_5819 omitted: HTTP 503';
  const remarks = Array.from({ length: 12 }, (_, i) => ({ code: 'surface_refused', object_id: `building-${i}`, message: 'surface has no area' }));
  const snapshot = await contextSnapshotFromCityModel({
    version: '1.0', metadata: { referenceSystem: 'EPSG:25833' }, complete: false, diagnostics: remarks,
    features: [{
      id: 'building', object_type: 'Building', parents: [], children: [], attributes: {}, origin: [391_844, 5_819_714, 36],
      mesh: { positions: [0, 0, 0, 10, 0, 0, 0, 10, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2],
        parts: [{ name: 'RoofSurface', first_index: 0, index_count: 3, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '2', semantic: null }] },
    }],
  }, { id: 'berlin', name: 'Berlin LoD2', rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' } });
  // As the area readers do: the remarks of each page first, what is missing at the end.
  const [layer] = snapshot.layers;
  layer.coverage = { ...layer.coverage, status: 'partial', reasons: [lost] };
  layer.issues.push({ code: 'berlin-lod2-gap', severity: 'warning', message: lost });

  assert.deepEqual(await load('city', 'same-crs', startRun({}, 'buildings'), await encodeContextSnapshotGlb(snapshot)), []);
  const { siteContextCategories, siteContextModels } = useViewerStore.getState();
  for (const issues of [siteContextCategories.buildings?.issues, siteContextModels.get('city')?.issues]) {
    assert.equal(issues?.[0].message, lost);
    assert.equal(issues?.length, 13, 'nothing is left out');
  }
});

test('an incomplete layer the panel declines never reaches the scene; a complete one is not asked about (#15339)', async () => {
  const cityOf = async (gap: string | null) => {
    const snapshot = await contextSnapshotFromCityModel({
      version: '2.0', metadata: { referenceSystem: 'EPSG:28992' }, complete: true, diagnostics: [],
      features: [{
        id: 'building', object_type: 'Building', parents: [], children: [], attributes: {}, origin: [121_350, 487_350, 2],
        mesh: { positions: [0, 0, 0, 10, 0, 0, 0, 10, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2],
          parts: [{ name: 'RoofSurface', first_index: 0, index_count: 3, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '2.2', semantic: null }] },
      }],
    }, { id: '3dbag:area', name: '3DBAG', rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' } });
    const [layer] = snapshot.layers;
    layer.complete = gap === null;
    if (gap) layer.coverage = { ...layer.coverage, status: 'partial', reasons: [gap] };
    if (gap) layer.issues.push({ code: '3dbag-area-partial', severity: 'warning', message: gap });
    return encodeContextSnapshotGlb(snapshot);
  };
  const asked: string[] = [];
  const onIncompleteLayer: SiteContextArrival['onIncompleteLayer'] = issues => { asked.push(issues[0]?.message ?? ''); return true; };
  assert.deepEqual(await load('whole', 'same-crs', startRun({ onIncompleteLayer }, 'buildings'), await cityOf(null)), []);
  assert.deepEqual(asked, []);
  const used = contextBudgetLedger.snapshot().used;
  assert.deepEqual(await load('part', 'same-crs', startRun({ onIncompleteLayer }, 'buildings'), await cityOf('HTTP 503 on page 3')), [], 'the panel reports it, not the global error');
  assert.deepEqual(asked, ['HTTP 503 on page 3']);
  assert.deepEqual(loaded(), ['project', 'whole']);
  assert.deepEqual(contextBudgetLedger.snapshot().used, used);

  // Not declined, as for a wider area: the part replaces the whole one.
  assert.deepEqual(await load('part', 'same-crs', startRun({ onIncompleteLayer: () => false }, 'buildings'), await cityOf('HTTP 503 on page 3')), []);
  assert.deepEqual(loaded(), ['project', 'part']);
  assert.equal(useViewerStore.getState().siteContextCategories.buildings?.status, 'partial');
});
