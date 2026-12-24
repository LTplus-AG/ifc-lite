/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: site-context outline, appearance editing, re-meshing and "export
 * changes" on a model reopened from the browser's stored copy (OPFS).
 *
 * Imports only symbols that exist on main so the revert oracle can load and
 * execute this file against reverted production code.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, before, beforeEach, it } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import type { MapConversion } from '@ifc-lite/parser';
import type { ContextSnapshot, SiteContextLayer } from '@ifc-lite/site-context';
import { activeChangesJsonMutations, buildChangesJson } from '../components/viewer/export-changes-json.js';
import { canonicalRendererPlacement } from '../hooks/ingest/federationCanonicalReference.js';
import { ensureExactSourceGeometry } from '../lib/appearance/exact-source-geometry.js';
import { appearanceOwners } from '../lib/appearance/scope.js';
import { defaultBuildArtifactsDeps } from '../lib/export/changed-model-export.js';
import { buildChangedArtifacts } from '../lib/export/model-changes.js';
import { spatialReferenceFromIfc } from '../lib/geo/ifc-spatial-reference.js';
import { modelRotationBaker } from '../lib/model-placement/rotation-bake.js';
import { emptyPlacementState, importPlacements } from '../lib/model-placement/state.js';
import { requestRemesh } from '../lib/remesh/remesh-service.js';
import { getGlobalRenderer } from '../lib/renderer-ref.js';
import { resolveSiteContextAnchor } from '../lib/site-context/site-context-anchor.js';
import { modelFootprint } from '../lib/site-context/site-context-subject.js';
import { markWorldwideSubject } from '../lib/site-context/worldwide-context-subject.js';
import { useViewerStore } from '../store/index.js';
import { discardInstancedShards } from '../store/instancedShardQueue.js';
import {
  disk,
  editable,
  firstOpening,
  installBrowser,
  MODEL,
  OCCURRENCES,
  reopen,
  restoreBrowser,
  roomAndOpening,
} from '../test/reopened-model-fixture.js';
import { installScriptedMesher, triangleFor } from '../test/scripted-mesher.js';

before(installBrowser);
after(restoreBrowser);
beforeEach(() => {
  discardInstancedShards();
  modelRotationBaker.clear();
  useViewerStore.setState({
    mutationViews: new Map(),
    modelPlacement: emptyPlacementState(),
    georefMutations: new Map(),
    anchorModelIdOverride: null,
    undoStacks: new Map(),
    redoStacks: new Map(),
    mutationBatchTags: new Map(),
    pendingMeshEdits: null,
    pendingMeshRemovals: null,
    selectedEntityId: null,
    selectedEntityIds: new Set(),
  });
});

const state = () => useViewerStore.getState();
const model = () => {
  const found = state().models.get(MODEL);
  assert.ok(found?.ifcDataStore && found.geometryResult);
  return { ...found, ifcDataStore: found.ifcDataStore, geometryResult: found.geometryResult };
};

const SWISS_CONVERSION: MapConversion = {
  id: 1, sourceCRS: 2, targetCRS: 3, eastings: 2_600_000, northings: 1_200_000, orthogonalHeight: 400,
};
const DISPLACED = /“house” was turned, or moved to line up with another model/;
const UNREADABLE = /“house” could not be read/;

function georeferenceSwiss() {
  const current = model();
  const spatialReference = spatialReferenceFromIfc({
    mapConversion: SWISS_CONVERSION,
    projectedCRS: { id: 3, name: 'EPSG:2056', mapUnitScale: 1, verticalDatum: 'LN02' },
    lengthUnitScale: 1,
    coordinateInfo: current.geometryResult.coordinateInfo,
  });
  const updated = { ...current, spatialReference };
  useViewerStore.setState({ models: new Map([[MODEL, updated]]) });
  return {
    model: updated,
    frame: canonicalRendererPlacement({ spatialReference, coordinateInfo: current.geometryResult.coordinateInfo }),
  };
}

function rotateModel(angle: number): void {
  const scene = getGlobalRenderer()?.getScene();
  assert.ok(scene);
  useViewerStore.setState({
    modelPlacement: importPlacements(emptyPlacementState(), new Map([[MODEL, {
      translation: [0, 0, 0], rotation: { angle, pivot: [0, 0, 0] }, locked: false,
    }]])),
  });
  modelRotationBaker.reconcile(new Map([[MODEL, { geometry: model().geometryResult, rotation: { angle, pivot: [0, 0, 0] } }]]));
}

function buildingLayerMatchingHouse(): { snapshot: ContextSnapshot; layer: SiteContextLayer } {
  const layer: SiteContextLayer = {
    kind: 'buildings',
    complete: true,
    attribution: [],
    issues: [],
    features: [{
      id: 'building:house-match',
      ifcType: 'IfcBuilding',
      name: 'House',
      origin: [2_600_000, 1_199_999, 400],
      mesh: {
        positions: new Float32Array([0, 0, 0, 21, 0, 0, 21, 1, 0, 0, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      },
      attributes: {},
      provenance: {},
    }],
  };
  const snapshot = { frame: { crs: 'EPSG:2056' } } as unknown as ContextSnapshot;
  return { snapshot, layer };
}

function attachWasmRtcFrame(): void {
  const current = model();
  const coordinateInfo = { ...current.geometryResult.coordinateInfo, wasmRtcFrame: { x: 0, y: 0, z: 0, needsShift: false } };
  const geometryResult = { ...current.geometryResult, coordinateInfo };
  useViewerStore.setState({
    models: new Map([[MODEL, { ...current, geometryResult }]]),
    geometryResult,
  });
}

it('#14770 site-context outline and subject match are the same when the file is opened again', async () => {
  await firstOpening(OCCURRENCES, roomAndOpening());
  const firstRef = georeferenceSwiss();
  const firstFootprint = await modelFootprint(firstRef.model, firstRef.frame);
  assert.ok(firstFootprint && firstFootprint.length >= 3, 'first opening produces a building outline');
  const firstAnchor = await resolveSiteContextAnchor(MODEL);
  assert.ok(firstAnchor.ok && firstAnchor.subject?.footprint, 'first opening resolves a Swiss subject footprint');
  const firstWorldwide = buildingLayerMatchingHouse();
  await markWorldwideSubject(firstWorldwide.snapshot, firstWorldwide.layer, MODEL);
  assert.equal(firstWorldwide.layer.features[0].subject, true, 'first opening matches the worldwide building');

  await reopen();
  const reopenedRef = georeferenceSwiss();
  const reopenedFootprint = await modelFootprint(reopenedRef.model, reopenedRef.frame);
  assert.deepEqual(reopenedFootprint, firstFootprint, 'reopened outline matches first opening (excluding spaces and openings)');

  const reopenedAnchor = await resolveSiteContextAnchor(MODEL);
  assert.deepEqual(reopenedAnchor, firstAnchor, 'Swiss site-context anchor carries the same subject footprint after reopen');

  const reopenedWorldwide = buildingLayerMatchingHouse();
  await markWorldwideSubject(reopenedWorldwide.snapshot, reopenedWorldwide.layer, MODEL);
  assert.equal(reopenedWorldwide.layer.features[0].subject, true, 'worldwide subject matching marks the own building after reopen');
});

it('#14770 site-context outline refuses cleanly when stored shapes are unreadable or displaced', async () => {
  await firstOpening();
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  await reopen();
  const unreadable = georeferenceSwiss();
  await assert.rejects(() => modelFootprint(unreadable.model, unreadable.frame), UNREADABLE);
  const unreadableAnchor = await resolveSiteContextAnchor(MODEL);
  assert.equal(unreadableAnchor.ok, false);
  if (!unreadableAnchor.ok) {
    assert.equal(unreadableAnchor.reason, 'shapes-unreadable');
    assert.match(unreadableAnchor.detail ?? '', UNREADABLE);
  }
  const unreadableWorldwide = buildingLayerMatchingHouse();
  await markWorldwideSubject(unreadableWorldwide.snapshot, unreadableWorldwide.layer, MODEL);
  assert.equal(unreadableWorldwide.layer.features[0].subject, undefined);
  assert.equal(unreadableWorldwide.layer.issues[0]?.code, 'context-subject-unreadable');
  assert.match(unreadableWorldwide.layer.issues[0]?.message ?? '', UNREADABLE);

  await firstOpening();
  await reopen();
  const displaced = georeferenceSwiss();
  rotateModel(Math.PI / 4);
  await assert.rejects(() => modelFootprint(displaced.model, displaced.frame), DISPLACED);
  const displacedAnchor = await resolveSiteContextAnchor(MODEL);
  assert.equal(displacedAnchor.ok, false);
  if (!displacedAnchor.ok) {
    assert.equal(displacedAnchor.reason, 'shapes-unreadable');
    assert.match(displacedAnchor.detail ?? '', DISPLACED);
  }
});

it('#14770 re-meshing a reopened model hydrates flat shapes, retires the direct snapshot, and keeps instanced shapes', async () => {
  await firstOpening();
  const scene = await reopen();
  attachWasmRtcFrame();
  assert.equal(scene.hasDirectSnapshot(), true, 'reopen starts on a direct GPU snapshot');
  assert.equal(scene.isInstancedEntity(3), true, 'instanced wall 3 is drawn');

  const mesher = installScriptedMesher((request) =>
    [...request.targets].map((id) => ({ ...triangleFor(id), ifcType: 'IfcWall' })));
  try {
    const outcome = await requestRemesh(useViewerStore.getState, MODEL, [1], 'shape');
    assert.equal(outcome.status, 'applied');
    assert.equal(scene.hasDirectSnapshot(), false, 'direct snapshot flat batches are cleared so no ghost wall remains');
    assert.equal(scene.isInstancedEntity(3), true, 'instanced templates survive hydration');
    assert.equal(scene.isInstancedEntity(4), true);

    const ids = model().geometryResult.meshes.map((mesh) => mesh.expressId).sort((a, b) => a - b);
    assert.deepEqual(ids, [1, 2, 5], 'the re-meshed wall and all sibling flat walls are resident');
    // Wall 1 became a 1-triangle replacement; walls 2 and 5 keep their 12-triangle stored boxes.
    assert.equal(model().geometryResult.totalTriangles, 25, 'totalTriangles reflects the replacement without double-counting');
  } finally {
    mesher.restore();
  }
});

it('#14770 re-meshing refuses when a reopened model cannot read its stored copy or was turned', async () => {
  await firstOpening();
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  const corruptScene = await reopen();
  attachWasmRtcFrame();
  const mesher = installScriptedMesher();
  try {
    const corrupt = await requestRemesh(useViewerStore.getState, MODEL, [1], 'shape');
    assert.equal(corrupt.status, 'failed');
    if (corrupt.status === 'failed') assert.match(corrupt.message, UNREADABLE);
    assert.equal(corruptScene.hasDirectSnapshot(), true, 'a refused hydration leaves the current scene intact');
    assert.equal(mesher.requests.length, 0, 'the worker was not invoked');

    await firstOpening();
    await reopen();
    attachWasmRtcFrame();
    rotateModel(Math.PI / 6);
    const turned = await requestRemesh(useViewerStore.getState, MODEL, [1], 'shape');
    assert.equal(turned.status, 'failed');
    if (turned.status === 'failed') assert.match(turned.message, DISPLACED);
    assert.equal(mesher.requests.length, 0);
  } finally {
    mesher.restore();
  }
});

it('#14770 appearance scope and preparation include flat shapes on a reopened model and wait for the scene swap', async () => {
  await firstOpening();
  useViewerStore.setState({ selectedEntityId: 1, selectedEntityIds: new Set([1]) });
  const firstOwners = appearanceOwners(state(), MODEL);
  assert.deepEqual(firstOwners.productIds, [1, 2, 5]);
  assert.deepEqual(firstOwners.selectedProductIds, [1]);

  const scene = await reopen();
  assert.equal(scene.hasDirectSnapshot(), true);
  useViewerStore.setState({ selectedEntityId: 1, selectedEntityIds: new Set([1]) });
  const reopenedOwners = appearanceOwners(state(), MODEL);
  for (const id of [1, 2, 5]) assert.ok(reopenedOwners.productIds.includes(id), `flat wall ${id} is in appearance scope after reopen`);
  assert.deepEqual(reopenedOwners.selectedProductIds, [1], 'selected flat wall 1 is eligible for appearance after reopen');

  // Mirror how Viewport's geometry effect publishes hydrated store meshes into the scene on a later commit.
  let polls = 0;
  const origGetPieces = scene.getMeshDataPieces.bind(scene);
  scene.getMeshDataPieces = (id: number): MeshData[] | undefined => {
    const resident = model().geometryResult.meshes.filter((mesh) => mesh.expressId === id);
    if (resident.length === 0) return undefined;
    return ++polls > 2 ? resident : undefined;
  };
  try {
    await ensureExactSourceGeometry(MODEL, [1], new AbortController().signal);
  } finally {
    scene.getMeshDataPieces = origGetPieces;
  }
  assert.ok(polls > 2, 'waited until the hydrated flat wall entered the scene');
  assert.equal(scene.hasDirectSnapshot(), false, 'direct snapshot flat batches were retired');
  assert.equal(scene.isInstancedEntity(3), true, 'instanced templates stayed intact');
  assert.deepEqual(
    model().geometryResult.meshes.map((mesh) => mesh.expressId).sort((a, b) => a - b),
    [1, 2, 5],
    'all flat shapes of the model are resident for preview binding and companions',
  );

  // Unreadable stored copy refuses with the localized message instead of succeeding with empty meshes.
  await firstOpening();
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  await reopen();
  await assert.rejects(() => ensureExactSourceGeometry(MODEL, [1], new AbortController().signal), UNREADABLE);
});

it('#14770 export changes writes the same STEP file and JSON delta after reopening', async () => {
  const runChangesExport = async () => {
    const view = editable();
    view.setProperty(1, 'Pset_WallCommon', 'FireRating', 'EI60');
    const artifacts = await buildChangedArtifacts(state(), defaultBuildArtifactsDeps);
    const mutations = activeChangesJsonMutations(MODEL, view.getMutations(), useViewerStore);
    const delta = buildChangesJson(MODEL, 'house.ifc', mutations);
    const raw = typeof artifacts.files[0]?.content === 'string' ? artifacts.files[0].content : '';
    const dataSection = raw.slice(raw.indexOf('DATA;'));
    return {
      skipped: artifacts.skipped,
      fileCount: artifacts.files.length,
      ext: artifacts.files[0]?.ext,
      dataSection,
      mutationCount: mutations.length,
      deltaHasEdit: delta.content.includes('EI60'),
    };
  };

  await firstOpening();
  const first = await runChangesExport();
  assert.equal(first.skipped.length, 0);
  assert.equal(first.fileCount, 1);
  assert.equal(first.ext, 'ifc');
  assert.equal(first.deltaHasEdit, true);
  assert.match(first.dataSection, /EI60/);

  await reopen();
  const reopened = await runChangesExport();
  assert.deepEqual(reopened, first, 'export changes matches first opening on a reopened model');
});
