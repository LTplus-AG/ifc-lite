/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import * as context from '@ifc-lite/site-context';
import type { ContextSnapshot } from '@ifc-lite/site-context';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import type { ModelSpatialReference } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { fixtureModel } from '@/test/store-fixture';
import { cleanup, render } from '@/test/render';
import { SiteContextCard } from '@/components/viewer/properties/SiteContextCard';
import { loadSiteContextModel, type SiteContextLoadOptions } from '@/hooks/ingest/siteContextLoad';
import { alignGeometryToReference } from '@/hooks/ingest/federationAlign';
import { ifcUnknownVerticalPolicy } from '@/hooks/ingest/ifcGeorefAssumptions';
import { siteContextViewerModel, SITE_CONTEXT_PROVENANCE_PSET } from './site-context-model';

// Discussion #13091: a non-Swiss metre frame survives canonical viewer admission.
// Independent invariant: world ENU = [500000,6400000,100] + local ENU;
// viewer axes must be [east, up, -north], without relabeling either CRS.
function snapshot(): ContextSnapshot {
  return {
    frame: { crs: 'EPSG:3006', verticalCrs: 'EPSG:5613', origin: [500000, 6400000, 100], axes: 'east-north-up', unit: 'metre' },
    requiredCapabilities: ['source-provenance', 'usage-policy'],
    sources: [{
      id: 'control', providerId: 'synthetic-controls', datasetId: 'CC0-control-plane', release: 'v1',
      frame: { crs: 'EPSG:3006', verticalCrs: 'EPSG:5613', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east', 'north', 'up'] },
      operation: { kind: 'identity', description: 'Synthetic control plane in its authored frame.', accuracyMetres: null },
      rights: { display: 'allow', analysis: 'unknown', export: 'unknown', offline: 'allow', cache: 'allow' }, provenance: {},
    }],
    layers: [{ kind: 'terrain', complete: true, attribution: [], issues: [],
      coverage: { status: 'partial', requestedExtent: [500000, 6400000, 500040, 6400040], receivedExtent: [500000, 6400000, 500020, 6400020], reasons: ['Only the control plane is present.'] },
      features: [{ id: 'plane', sourceId: 'control', sourceObjectId: 'CP1-CP3', name: 'Control terrain', ifcType: 'IfcGeographicElement',
        origin: [500000, 6400000, 100], attributes: { Name: 'Control terrain' }, provenance: {},
        mesh: { positions: new Float32Array([0, 0, 0, 20, 0, 1, 0, 20, 2]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]), uvs: new Float32Array([0, 0, 1, 0, 0, 1]) },
      }],
    }],
  };
}

const initial = useViewerStore.getState();
afterEach(() => { cleanup(); useViewerStore.setState(initial, true); });

async function load(doc: ContextSnapshot, overrides: Partial<SiteContextLoadOptions> = {}) {
  const errors: string[] = [];
  const siblings: File[] = [];
  let finalized = false;
  await loadSiteContextModel({
    buffer: (await context.encodeContextSnapshotGlb(doc)).slice().buffer,
    modelId: 'context', fileName: 'control.glb', fileSizeMB: 0, targetKind: 'primary', totalStartTime: 0, wasHidden: false,
    trace: NOOP_LOAD_TRACE, isStale: () => false, setProgress: () => {}, settleLoadUi: () => {}, onPrimary: () => {},
    finalize: async (ifcDataStore, geometryResult, _schema, patch) => {
      finalized = true;
      const model = { ...fixtureModel('context'), ifcDataStore, geometryResult, spatialReference: patch.spatialReference, name: 'control.glb', loadedAt: Date.now() };
      useViewerStore.setState({ models: new Map([['context', model]]) });
    },
    loadSibling: (file) => { siblings.push(file); }, onError: (_code, message) => { errors.push(message); },
    ...overrides,
  });
  return { errors, siblings, finalized };
}

test('v2 non-Swiss loader preserves axes, feature/source properties and partial query coverage', async () => {
  const result = await load(snapshot());
  assert.deepEqual(result.errors, []);
  assert.ok(result.finalized);
  const model = useViewerStore.getState().models.get('context')!;
  assert.equal(model.spatialReference?.horizontal?.id, 'EPSG:3006');
  assert.equal(model.spatialReference?.vertical?.id, 'EPSG:5613');
  assert.equal(model.spatialReference?.sourceMetadata?.format, 'context-snapshot');
  assert.deepEqual(Array.from(model.geometryResult!.meshes[0].positions), [0, 0, -0, 20, 1, -0, 0, 2, -20]);
  const info = useViewerStore.getState().siteContextModels.get('context')!;
  assert.equal(info.complete, true);
  assert.equal(info.snapshot?.coverage.status, 'partial');
  assert.equal(info.planBox, undefined, 'generic UVs never authorize Swiss WMS requests');
  assert.equal(model.ifcDataStore!.properties.getPropertyValue(1, SITE_CONTEXT_PROVENANCE_PSET, 'SourceId'), 'control');
  assert.equal(model.ifcDataStore!.properties.getPropertyValue(1, SITE_CONTEXT_PROVENANCE_PSET, 'SourceObjectId'), 'CP1-CP3');
  const ui = render(<SiteContextCard model={model} />);
  assert.match(ui.textContent!, /EPSG:3006 \/ EPSG:5613/);
  assert.match(ui.textContent!, /Query coverage: partial/);
  assert.match(ui.textContent!, /Unknown rights do not grant permission/);
  assert.doesNotMatch(ui.textContent!, /LV95|LN02|Drape aerial imagery/);
});

test('split v2 categories retain original sources, rights, frame and each query coverage', async () => {
  const doc = snapshot();
  doc.layers.push({ ...doc.layers[0], kind: 'buildings', features: doc.layers[0].features.map((f) => ({ ...f, id: 'building', sourceObjectId: 'building-control', ifcType: 'IfcBuilding' })), coverage: { status: 'unknown', requestedExtent: null, receivedExtent: null, reasons: ['Buildings query not certified.'] } });
  const result = await load(doc);
  assert.deepEqual(result.errors, []);
  assert.equal(result.siblings.length, 1);
  const sibling = await context.decodeContextSnapshotGlb(new Uint8Array(await result.siblings[0].arrayBuffer()));
  assert.deepEqual(sibling.sources, doc.sources);
  assert.deepEqual(sibling.frame, doc.frame);
  assert.deepEqual(sibling.layers[0].coverage, doc.layers[1].coverage);
  const own = useViewerStore.getState().models.get('context')!.ifcDataStore!.source;
  assert.ok(own);
  const ownSnapshot = await context.decodeContextSnapshotGlb(own.materialize());
  assert.equal(ownSnapshot.layers.length, 1);
  assert.equal(ownSnapshot.layers[0].kind, 'terrain');
});

for (const use of ['display', 'analysis', 'export', 'offline', 'cache'] as const) {
  test(`an explicit ${use} denial refuses admission before finalizing or replacing a model`, async () => {
    const doc = snapshot(); doc.sources[0].rights[use] = 'deny';
    useViewerStore.setState({ models: new Map([['previous', fixtureModel('previous')]]) });
    const result = await load(doc);
    assert.equal(result.finalized, false);
    assert.match(result.errors[0], new RegExp(`denies ${use}`));
    assert.ok(useViewerStore.getState().models.has('previous'));
    assert.deepEqual(result.siblings, []);
  });
}

function anchor(vertical?: string): ModelSpatialReference {
  return {
    source: { axes: ['east', 'up', 'south'], horizontalUnitToMetres: 1, verticalUnitToMetres: 1 },
    horizontal: { id: 'EPSG:3006', provenance: {} }, ...(vertical ? { vertical: { id: vertical, provenance: {} } } : {}),
    localToProjected: { kind: 'local-projected-affine', eastings: 500005, northings: 6400007, orthogonalHeight: 98, xAxisAbscissa: 1, xAxisOrdinate: 0, scaleX: 1, scaleY: 1, scaleZ: 1 },
    confidence: 'declared', sourceMetadata: { format: 'ifc' },
  };
}

test('generic snapshot placement uses ordinary strict vertical policy, never the Swiss IFC assumption', async () => {
  const doc = snapshot();
  const payload = siteContextViewerModel({ ...doc.frame }, doc.layers[0], new ArrayBuffer(0), 0, {}, doc);
  const target = anchor('EPSG:5613');
  const policy = ifcUnknownVerticalPolicy(payload.spatialReference, target, false);
  assert.equal(policy, 'refuse');
  const status = await alignGeometryToReference(payload.geometryResult, { spatialReference: payload.spatialReference }, { spatialReference: target }, { unknownVertical: policy });
  assert.equal(status, 'same-crs');
  const mesh = payload.geometryResult.meshes[0];
  const offset = mesh.origin ?? [0, 0, 0];
  assert.deepEqual([mesh.positions[3] + offset[0], mesh.positions[4] + offset[1], mesh.positions[5] + offset[2]], [15, 3, 7]);
  assert.equal(ifcUnknownVerticalPolicy(payload.spatialReference, anchor(), true), 'refuse');
  assert.equal(ifcUnknownVerticalPolicy(anchor(), payload.spatialReference, true), 'refuse', 'load order never enables an IFC height assumption for v2');
});

for (const vertical of ['EPSG:5728', undefined]) {
  test(`generic loader refuses anchor with ${vertical ?? 'unknown heights'}`, async () => {
    const doc = snapshot();
    const base = siteContextViewerModel({ ...doc.frame }, doc.layers[0], new ArrayBuffer(0), 0, {}, doc);
    const reference = { ...fixtureModel('anchor'), spatialReference: anchor(vertical), geometryResult: base.geometryResult, loadedAt: 0 };
    useViewerStore.setState({ models: new Map([['anchor', reference]]) });
    const result = await load(doc);
    assert.equal(result.finalized, false);
    assert.match(result.errors[0], /vertical CRSs|No vertical conversion/);
  });
}

test('cancellation after async decoding never finalizes or starts sibling loads', async () => {
  const result = await load(snapshot(), { isStale: () => true });
  assert.equal(result.finalized, false);
  assert.deepEqual(result.siblings, []);
  assert.deepEqual(result.errors, []);
});

for (const kind of ['assumed', 'unknown'] as const) {
  test(`a ${kind} operation refuses standalone viewer admission until preview is implemented`, async () => {
    const doc = snapshot(); doc.sources[0].operation.kind = kind;
    const result = await load(doc);
    assert.equal(result.finalized, false);
    assert.match(result.errors[0], /assumed or unknown source operation/);
  });
}

test('an unlocated local snapshot stays unlocated when opened alone', async () => {
  const doc = snapshot();
  doc.frame.crs = null; doc.frame.verticalCrs = null;
  doc.sources[0].frame.crs = null; doc.sources[0].frame.verticalCrs = null;
  const result = await load(doc);
  assert.deepEqual(result.errors, []);
  const model = useViewerStore.getState().models.get('context')!;
  assert.equal(model.spatialReference?.horizontal, undefined);
  assert.equal(model.spatialReference?.vertical, undefined);
  assert.equal(useViewerStore.getState().siteContextModels.get('context')?.snapshot?.frame.crs, null);
});

test('an allowed terrain source cannot authorize a display-only building in the same imported GLB', async () => {
  const doc = snapshot();
  const allowed = doc.sources[0];
  allowed.rights.analysis = 'allow';
  doc.sources.push({
    ...allowed, id: 'repaired-roofs', datasetId: 'display-roof-repair',
    rights: { ...allowed.rights, analysis: 'deny' }, provenance: { geometryUse: 'display-only' },
  });
  doc.layers.push({
    ...doc.layers[0], kind: 'buildings',
    features: doc.layers[0].features.map(feature => ({
      ...feature, id: 'roof', ifcType: 'IfcBuilding', sourceId: 'repaired-roofs',
    })),
  });
  const result = await load(doc);
  assert.equal(result.finalized, false);
  assert.deepEqual(result.siblings, []);
  assert.match(result.errors[0], /repaired-roofs denies analysis.*Load a snapshot/);
  assert.equal(useViewerStore.getState().siteContextModels.size, 0);
});
