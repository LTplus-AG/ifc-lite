/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Neighbouring buildings in the viewer: roof and wall drawn in their own
 * colours while the building stays one entity; the model's own building, when
 * the core finds it, starts hidden and the card can show it again; the
 * swissBUILDINGS3D host is reachable and nothing beside it; the 3D Tiles
 * reader shares the IndexedDB cache.
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act } from 'react';
import type { ContextSnapshot, SiteContextFeature, SiteContextLayer } from '@ifc-lite/site-context';
import { federationRegistry } from '@ifc-lite/renderer/core';
import { cleanup, click, render } from '@/test/render';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { useViewerStore } from '@/store';
import { ensureMutationAuthoringRuntime } from '@/store/slices/mutationSlice.entry';
import { SiteContextCard } from '@/components/viewer/properties/SiteContextCard';
import { readPushPullTarget } from '@/lib/push-pull/push-pull-target';
import { PropertiesPanel } from '@/components/viewer/PropertiesPanel';
import { subjectOf } from '@/hooks/ingest/siteContextLoad';
import { applyInitialHiddenState } from '@/hooks/ingest/initialHiddenState';
import { siteContextViewerModel, siteContextModelName } from './site-context-model';
import { isAllowedSwisstopoUrl } from '@ifc-lite/site-context';
import { buildingsReadBudget } from './site-context-job';
import { hiddenContextBuildingCount, hideContextBuilding, restoreContextBuildings } from './building-visibility';
import { createSiteContextResponseCache, tilesCacheView } from './response-cache';

const initial = useViewerStore.getState();
afterEach(() => { cleanup(); useViewerStore.setState(initial, true); });

/** Two box-ish buildings: index ranges roof first, then wall, as the core writes them. */
function buildingsLayer(subjectIndex: number | null): SiteContextLayer {
  const building = (n: number): SiteContextFeature => ({
    id: `building:egid:${100 + n}`, ifcType: 'IfcBuilding', name: `Gebäude ${100 + n}`, origin: [2_680_900 + n * 30, 1_251_500, 528] as [number, number, number],
    mesh: {
      positions: new Float32Array([0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 0, 0, 8, 10, 0, 8, 10, 10, 8, 0, 10, 8]),
      normals: new Float32Array(24),
      indices: new Uint32Array([4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5]),
      parts: [{ name: 'roof', firstIndex: 0, indexCount: 6 }, { name: 'wall', firstIndex: 6, indexCount: 12 }],
    },
    attributes: { IfcLite_SiteContextBuilding: { EGID: `${100 + n}`, UUID: `uuid-${n}`, ObjectType: 'Gebaeude Einzelhaus', TotalHeight: 8, RoofMin: 8, RoofMax: 8, TerrainPoint: 528 } },
    provenance: n === subjectIndex ? { subjectMatch: { method: 'footprint', overlap: 0.83, threshold: 0.5 } } : { subjectMatch: null },
    ...(n === subjectIndex ? { subject: true as const } : {}),
  });
  return {
    kind: 'buildings', features: [building(0), building(1)],
    attribution: [{ datasetId: 'swissbuildings3d', text: '© swisstopo (swissBUILDINGS3D)', licence: 'OGD', termsUrl: 'https://example.invalid', restrictions: [], termsVerifiedOn: '2026-11-15' }],
    issues: [{ code: 'buildings-missing-egid', severity: 'info', message: '3 buildings carry no EGID', count: 3 }], complete: true,
  };
}
const DOC = { crs: 'EPSG:2056' as const, verticalCrs: 'EPSG:5728' as const, origin: [2_680_850, 1_251_440, 527] as [number, number, number] };

test('each building is drawn as a roof mesh and a wall mesh of one entity, with the core\'s index ranges', () => {
  const { geometryResult, dataStore } = siteContextViewerModel(DOC, buildingsLayer(null), new ArrayBuffer(0), 0);
  assert.equal(geometryResult.meshes.length, 4, 'two parts for each of two buildings');
  const [roof, wall] = geometryResult.meshes;
  assert.equal(roof.expressId, 1);
  assert.equal(wall.expressId, 1, 'one building, one entity');
  assert.deepEqual(Array.from(roof.indices), [4, 5, 6, 4, 6, 7]);
  assert.equal(wall.indices.length, 12);
  assert.notDeepEqual(roof.color, wall.color, 'roof and wall have their own colours');
  // Neutral massing: both nearly grey (a trace of warmth at most), the roof clearly darker than the wall.
  for (const c of [roof.color, wall.color]) assert.ok(Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]) <= 0.02, `desaturated: ${c.join(', ')}`);
  assert.ok(wall.color[0] - roof.color[0] >= 0.15, 'roof clearly darker than the wall');
  assert.ok(wall.color[0] < 0.8, 'wall held below white so sunlit faces keep form');
  assert.equal(roof.positions, wall.positions, 'parts share the building\'s vertices');
  assert.equal(dataStore.getEntitiesByType('IfcBuilding').length, 2);
  assert.equal(dataStore.properties.getPropertyValue(1, 'IfcLite_SiteContextBuilding', 'EGID'), '100');
  assert.equal(siteContextModelName('buildings'), 'Site context · Buildings');
});

test('source data reads as properties: members by name, lists as text, no record id as a name', () => {
  const layer = buildingsLayer(null);
  Object.assign(layer.features[0], {
    name: 'e1c66433-fa2d-41e3-aa96-6e00f10ec797',
    attributes: { FootprintPreview: { Parents: ['a', 'b'], Children: [], Attributes: { source_coordinates: { origin: [1, 2] }, source: { height: 12, source_wkb_hex: '0103', sources: [{ dataset: 'OpenStreetMap' }] } } } },
    provenance: { format: 'FootprintPreview', surfaces: { columns: ['name'], rows: [['roof']] } },
  });
  const { dataStore } = siteContextViewerModel(DOC, layer, new ArrayBuffer(0), 0);
  const values = Object.fromEntries(dataStore.properties.getForEntity(1).flatMap((pset) => pset.properties.map((p) => [`${pset.name}/${p.name}`, p.value])));
  assert.deepEqual(values, {
    'IfcLite_SiteContext/Id': layer.features[0].id,
    'FootprintPreview/Parents': 'a, b', 'FootprintPreview/source.height': 12, 'FootprintPreview/source.sources.1.dataset': 'OpenStreetMap',
    'IfcLite_SiteContextProvenance/format': 'FootprintPreview',
  });
  assert.equal(dataStore.entities.getName(1), '');
  assert.equal(dataStore.entities.getName(2), 'Gebäude 101');
});

test('two source values that would read as the same name are both found by name', () => {
  const layer = buildingsLayer(null);
  const attributes = { CityJSON: { source: { height: 12 }, 'source.height': 13 } };
  layer.features.forEach(feature => Object.assign(feature, { attributes }));
  const { properties } = siteContextViewerModel(DOC, layer, new ArrayBuffer(0), 0).dataStore;
  for (const id of [1, 2]) {
    assert.equal(properties.getPropertyValue(id, 'CityJSON', 'source.height'), 12);
    assert.equal(properties.getPropertyValue(id, 'CityJSON', 'source.height (2)'), 13);
  }
});

test('the building the core marks as the model\'s own is found, and none is when nothing matched', () => {
  assert.deepEqual(subjectOf(buildingsLayer(1)), { expressIds: [2], name: 'Gebäude 101', method: 'footprint', overlap: 0.83 });
  assert.equal(subjectOf(buildingsLayer(null)), null, 'no match: nothing to hide');
});

test('the hidden subject is listed on the card and can be shown and hidden again', () => {
  const model = fixtureModel('buildings', { idOffset: 1000 });
  useViewerStore.setState({ ...fixtureModels(model) });
  const subject = subjectOf(buildingsLayer(1))!;
  act(() => {
    useViewerStore.getState().registerSiteContextModel('buildings', {
      kind: 'buildings', attribution: buildingsLayer(1).attribution, issues: buildingsLayer(1).issues, complete: true, origin: DOC.origin, hiddenSubject: subject,
    });
    applyInitialHiddenState('buildings', subject.expressIds);
  });
  const globalId = useViewerStore.getState().toGlobalId('buildings', 2);
  assert.ok(useViewerStore.getState().hiddenEntities.has(globalId), 'starts hidden');
  const host = render(<SiteContextCard model={model} />);
  const notice = host.querySelector('[data-testid="site-context-subject"]');
  assert.ok(notice);
  assert.match(notice.textContent ?? '', /Gebäude 101/);
  assert.match(notice.textContent ?? '', /83 %/);
  assert.match(host.textContent ?? '', /3 buildings carry no EGID/, 'layer issues on the card');
  assert.match(host.textContent ?? '', /swissBUILDINGS3D/, 'layer attribution on the card');
  click(notice.querySelector('button')!);
  assert.equal(useViewerStore.getState().hiddenEntities.has(globalId), false, 'shown again');
  click(notice.querySelector('button')!);
  assert.ok(useViewerStore.getState().hiddenEntities.has(globalId), 'and hidden again');
});

test('worldwide context can hide a duplicate building without restoring other hidden buildings (#14163)', async (t) => {
  const layer = buildingsLayer(1);
  const { geometryResult, dataStore } = siteContextViewerModel(DOC, layer, new ArrayBuffer(0), 0);
  // Hiding clears the entity selection and renders model metadata.
  const file = { loadedAt: Date.UTC(2026, 0, 1), fileSize: 0 };
  const anchor = { ...fixtureModel('project', {
    idOffset: federationRegistry.registerModel('project', 1),
    entities: [{ expressId: 1, type: 'IfcBuilding' }],
  }), ...file, ifcDataStore: { ...dataStore } };
  const maxExpressId = Math.max(...dataStore.entities.expressId);
  const buildings = {
    ...fixtureModel('context', { idOffset: federationRegistry.registerModel('context', maxExpressId) }),
    ...file, geometryResult, ifcDataStore: dataStore, maxExpressId,
  };
  t.after(() => {
    federationRegistry.unregisterModel(buildings.id);
    federationRegistry.unregisterModel(anchor.id);
  });
  const state = useViewerStore.getState();
  useViewerStore.setState(fixtureModels(anchor, buildings));
  state.registerSiteContextModel(buildings.id, {
    kind: 'buildings', attribution: layer.attribution, issues: layer.issues, complete: true, origin: DOC.origin,
    worldwideAnchor: { modelId: anchor.id, declaration: 'placement', radius: 100, bounds: [2.36, 48.85, 2.37, 48.86], approximate: true },
  });
  const current = useViewerStore.getState();
  assert.equal(readPushPullTarget(current, buildings.id, 1), null);
  assert.ok(!useViewerStore.getState().mutationViews.has(buildings.id), 'the context model has no edits');
  const duplicate = state.toGlobalId(buildings.id, 1);
  // The real federated renderer stores global mesh IDs, while the inspector
  // receives the model-local EXPRESS id.
  for (const mesh of geometryResult.meshes) mesh.expressId = state.toGlobalId(buildings.id, mesh.expressId);
  const hiddenSubject = state.toGlobalId(buildings.id, 2);
  applyInitialHiddenState(buildings.id, [2]);
  state.setSelectedEntityId(duplicate);
  state.setSelectedEntity({ modelId: buildings.id, expressId: 1 });
  const pick = render(<PropertiesPanel />);
  const hide = [...pick.querySelectorAll('button')].find(button => button.textContent === 'Hide context building');
  assert.ok(hide, 'selecting source geometry offers the action in Properties');
  assert.equal(useViewerStore.getState().mutationViews.has(buildings.id), false, 'inspecting context building in Properties must not allocate a mutation view');
  click(hide);
  assert.equal(useViewerStore.getState().mutationViews.has(buildings.id), false, 'hiding context building must not allocate a mutation view');
  assert.deepEqual(useViewerStore.getState().hiddenEntities, new Set([hiddenSubject, duplicate]));
  cleanup();

  // Control: selecting a regular IFC entity in Properties still creates its mutation view and allows regular IFC property edits.
  await ensureMutationAuthoringRuntime();
  const anchorGlobal = state.toGlobalId(anchor.id, 1);
  act(() => {
    useViewerStore.setState({ editEnabled: true });
    useViewerStore.getState().setSelectedEntityId(anchorGlobal);
    useViewerStore.getState().setSelectedEntity({ modelId: anchor.id, expressId: 1 });
  });
  render(<PropertiesPanel />);
  assert.equal(useViewerStore.getState().mutationViews.has(anchor.id), true, 'inspecting regular IFC entity still creates its mutation view');
  act(() => {
    useViewerStore.getState().setProperty(anchor.id, 1, 'Pset_BuildingCommon', 'Reference', 'Edited-A1');
  });
  assert.equal(
    useViewerStore.getState().getMutationView(anchor.id)?.getPropertyValue(1, 'Pset_BuildingCommon', 'Reference'),
    'Edited-A1',
    'regular IFC property editing still works',
  );
  cleanup();

  const settings = render(<SiteContextCard model={buildings} />);
  const restore = () => [...settings.querySelectorAll('button')].find(button => button.textContent === 'Restore hidden context buildings (1)');
  const button = restore();
  assert.ok(button, 'hidden buildings can be restored');
  click(button);
  assert.deepEqual(useViewerStore.getState().hiddenEntities, new Set([hiddenSubject]));
  assert.equal(restore() === undefined, true, 'nothing is left to restore');
});

test('worldwide context building hide/restore also supports IfcBuildingElementProxy (3DBAG / CityGML / England)', (t) => {
  const base = buildingsLayer(null);
  const layer: SiteContextLayer = {
    ...base,
    features: base.features.map(feature => ({ ...feature, ifcType: 'IfcBuildingElementProxy' })),
  };
  const { geometryResult, dataStore } = siteContextViewerModel(DOC, layer, new ArrayBuffer(0), 0);
  const file = { loadedAt: Date.UTC(2026, 0, 1), fileSize: 0 };
  const anchor = { ...fixtureModel('project-proxy', {
    idOffset: federationRegistry.registerModel('project-proxy', 1),
    entities: [{ expressId: 1, type: 'IfcBuilding' }],
  }), ...file };
  const maxExpressId = Math.max(...dataStore.entities.expressId);
  const buildings = {
    ...fixtureModel('context-proxy', { idOffset: federationRegistry.registerModel('context-proxy', maxExpressId) }),
    ...file, geometryResult, ifcDataStore: dataStore, maxExpressId,
  };
  t.after(() => {
    federationRegistry.unregisterModel(buildings.id);
    federationRegistry.unregisterModel(anchor.id);
  });
  const state = useViewerStore.getState();
  useViewerStore.setState(fixtureModels(anchor, buildings));
  state.registerSiteContextModel(buildings.id, {
    kind: 'buildings', attribution: layer.attribution, issues: layer.issues, complete: true, origin: DOC.origin,
    worldwideAnchor: { modelId: anchor.id, declaration: 'placement', radius: 100, bounds: [2.36, 48.85, 2.37, 48.86], approximate: true },
  });
  const targetGlobal = state.toGlobalId(buildings.id, 1);
  for (const mesh of geometryResult.meshes) mesh.expressId = state.toGlobalId(buildings.id, mesh.expressId);
  state.setSelectedEntityId(targetGlobal);
  state.setSelectedEntity({ modelId: buildings.id, expressId: 1 });
  const pick = render(<PropertiesPanel />);
  const hide = [...pick.querySelectorAll('button')].find(button => button.textContent === 'Hide context building');
  assert.ok(hide, 'IfcBuildingElementProxy context building offers Hide context building in Properties');
  click(hide);
  assert.deepEqual(useViewerStore.getState().hiddenEntities, new Set([targetGlobal]));
  assert.equal(readPushPullTarget(useViewerStore.getState(), buildings.id, 1), null);
  cleanup();

  const settings = render(<SiteContextCard model={buildings} />);
  const restoreBtn = [...settings.querySelectorAll('button')].find(button => button.textContent === 'Restore hidden context buildings (1)');
  assert.ok(restoreBtn, 'hidden buildings can be restored');
  click(restoreBtn);
  assert.equal(useViewerStore.getState().hiddenEntities.size, 0);
});

test('worldwide buildings: the card shows no record id as a name and claims no Swiss heights (#14151)', () => {
  const layer = buildingsLayer(1);
  const id = 'e1c66433-fa2d-41e3-aa96-6e00f10ec797';
  Object.assign(layer.features[1], { name: id, sourceId: 'overture', sourceObjectId: id });
  const model = fixtureModel('buildings', { idOffset: 1000 });
  useViewerStore.setState({ ...fixtureModels(model) });
  const info = { kind: 'buildings' as const, attribution: [], issues: [], complete: true, origin: DOC.origin, heightAssumed: true, hiddenSubject: subjectOf(layer)! };
  const snapshot = {
    frame: { crs: 'EPSG:32618', verticalCrs: null, origin: DOC.origin, axes: 'east-north-up' as const, unit: 'metre' as const }, sources: [],
    coverage: { status: 'unknown' as const, requestedExtent: null, receivedExtent: null, reasons: [] },
  };
  act(() => { useViewerStore.getState().registerSiteContextModel('buildings', { ...info, snapshot }); });
  const host = render(<SiteContextCard model={model} />);
  assert.match(host.querySelector('[data-testid="site-context-subject"]')?.textContent ?? '', /own building was found among the neighbours \(.*83 %/);
  assert.doesNotMatch(host.textContent ?? '', /e1c66433|LN02/);
  act(() => { useViewerStore.getState().registerSiteContextModel('buildings', { ...info, legacySwiss: true }); });
  assert.match(host.textContent ?? '', /LN02/, 'the Swiss context still says so');
});

test('hiding one part of a split context building hides the whole building and counts it once', (t) => {
  const base = buildingsLayer(null);
  const [whole, partA] = base.features;
  const source = { sourceId: 'overture', ifcType: 'IfcBuildingElementProxy' };
  const features = [
    { ...whole, ...source, sourceObjectId: 'tower' },
    { ...partA, ...source, sourceObjectId: 'a', parentSourceObjectIds: ['tower'] },
    { ...partA, ...source, id: 'b', sourceObjectId: 'b', parentSourceObjectIds: ['tower'] },
    { ...partA, ...source, id: 'neighbour', sourceObjectId: 'neighbour' },
  ];
  const layer = { ...base, features } as unknown as ContextSnapshot['layers'][number];
  const { dataStore } = siteContextViewerModel(DOC, layer, new ArrayBuffer(0), 0, {}, { layers: [layer] } as unknown as ContextSnapshot);
  const maxExpressId = Math.max(...dataStore.entities.expressId);
  const buildings = {
    ...fixtureModel('context-parts', { idOffset: federationRegistry.registerModel('context-parts', maxExpressId) }),
    ifcDataStore: dataStore, maxExpressId,
  };
  t.after(() => federationRegistry.unregisterModel(buildings.id));
  useViewerStore.setState(fixtureModels(buildings));
  const state = useViewerStore.getState();
  state.registerSiteContextModel(buildings.id, {
    kind: 'buildings', attribution: layer.attribution, issues: layer.issues, complete: true, origin: DOC.origin,
    worldwideAnchor: { modelId: 'project', declaration: 'placement', radius: 100, bounds: [2.36, 48.85, 2.37, 48.86], approximate: true },
  });
  const ids = (...local: number[]) => new Set(local.map(id => state.toGlobalId(buildings.id, id)));
  applyInitialHiddenState(buildings.id, [3]);

  hideContextBuilding(buildings.id, 2);
  assert.deepEqual(useViewerStore.getState().hiddenEntities, ids(3, 1, 2), 'the neighbour stays');
  assert.equal(hiddenContextBuildingCount(useViewerStore.getState(), buildings.id), 1, 'one building, not its parts');
  restoreContextBuildings(buildings.id);
  assert.deepEqual(useViewerStore.getState().hiddenEntities, ids(3), 'what was hidden before stays hidden');
});

test('swissBUILDINGS3D\'s host is allowed, look-alikes and other hosts are not', () => {
  assert.ok(isAllowedSwisstopoUrl('https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/tileset.json'));
  assert.ok(isAllowedSwisstopoUrl('https://data.geo.admin.ch/api/stac/v1/collections'));
  for (const url of ['http://3d.geo.admin.ch/x', 'https://3d.geo.admin.ch.evil.example/x', 'https://cdn.example.com/tileset.json', 'https://3d.geo.admin.ch:8443/x', 'not a url']) {
    assert.equal(isAllowedSwisstopoUrl(url), false, url);
  }
});

test('the 3D Tiles reader reads back through the shared IndexedDB cache, apart from the geodata keys', async () => {
  const cache = createSiteContextResponseCache();
  const tiles = tilesCacheView(cache);
  const url = 'https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/tileset.json';
  await tiles.set(url, new Uint8Array([7, 8, 9]));
  assert.deepEqual(Array.from((await tiles.get(url))!), [7, 8, 9]);
  assert.equal(await cache.get(url), undefined, 'a geodata lookup of the same URL is a different key');
  assert.equal(cache.hits, 1);
});

test('the 3D Tiles read budget grows with the site area and keeps the preset at 300 m', () => {
  assert.deepEqual(buildingsReadBudget(300), { maxRequests: 64, maxBytes: 32 * 1024 * 1024 });
  assert.deepEqual(buildingsReadBudget(100), { maxRequests: 64, maxBytes: 32 * 1024 * 1024 }, 'never below the preset');
  assert.equal(buildingsReadBudget(500).maxRequests, 178);
  assert.equal(buildingsReadBudget(5000).maxBytes, 128 * 1024 * 1024, 'bytes capped');
});
