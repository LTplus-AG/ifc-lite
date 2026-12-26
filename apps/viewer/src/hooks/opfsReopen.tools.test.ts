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
import { after, afterEach, before, beforeEach, it } from 'node:test';
import { act, createElement } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import type { MapConversion } from '@ifc-lite/parser';
import { federationRegistry, type Renderer } from '@ifc-lite/renderer';
import type { ContextSnapshot, SiteContextLayer } from '@ifc-lite/site-context';
import { dismiss, getToasts } from '../components/ui/toast-store.js';
import { activeChangesJsonMutations, buildChangesJson } from '../components/viewer/export-changes-json.js';
import { resetFitForNewGeometry } from '../components/viewer/sceneSnapshotOwnership.js';
import { useSiteContextAnchor } from '../components/viewer/site-context/SiteContextSection.js';
import { canonicalRendererPlacement } from '../hooks/ingest/federationCanonicalReference.js';
import { applyFederationOffsetToMesh } from '../hooks/ingest/federationOffset.js';
import { ensureExactSourceGeometry } from '../lib/appearance/exact-source-geometry.js';
import { appearanceOwners } from '../lib/appearance/scope.js';
import { defaultBuildArtifactsDeps } from '../lib/export/changed-model-export.js';
import { buildChangedArtifacts } from '../lib/export/changed-artifacts.js';
import { spatialReferenceFromIfc } from '../lib/geo/ifc-spatial-reference.js';
import { mergeStoredFlatMeshes, ModelShapesChangedError } from '../lib/geometry-backing/stored-flat-meshes.js';
import { storedSceneDrawn } from '../lib/geometry-backing/stored-scene-read.js';
import { modelIndices } from '../lib/model-placement/model-indices.js';
import { moveElementMesh } from '../lib/model-placement/move-element.js';
import { modelRotationBaker } from '../lib/model-placement/rotation-bake.js';
import { settleQueuedMoves } from '../lib/model-placement/settle-moves.js';
import { emptyPlacementState, importPlacements } from '../lib/model-placement/state.js';
import { requestRemesh, setRemeshClientFactory } from '../lib/remesh/remesh-service.js';
import { getGlobalRenderer } from '../lib/renderer-ref.js';
import { resolveSiteContextAnchor } from '../lib/site-context/site-context-anchor.js';
import { modelFootprint } from '../lib/site-context/site-context-subject.js';
import { markWorldwideSubject } from '../lib/site-context/worldwide-context-subject.js';
import { getOpfsAnalysisBacking, setOpfsAnalysisBacking } from '../services/opfs-cache/opfs-analysis-backing.js';
import { decodeOpfsCpuGeometry } from '../services/opfs-cache/opfs-cpu-geometry.js';
import { useViewerStore, type FederatedModel } from '../store/index.js';
import { discardInstancedShards } from '../store/instancedShardQueue.js';
import { cleanup, render, renderCommits, waitFor } from '../test/render.js';
import { fixtureModel } from '../test/store-fixture.js';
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
  wall,
} from '../test/reopened-model-fixture.js';
import { installScriptedMesher, triangleFor } from '../test/scripted-mesher.js';

before(installBrowser);
after(restoreBrowser);
afterEach(() => { cleanup(); });
beforeEach(() => {
  discardInstancedShards();
  modelRotationBaker.clear();
  for (const item of getToasts()) dismiss(item.id);
  useViewerStore.setState({
    editEnabled: false,
    hiddenEntities: new Set(),
    mutationViews: new Map(),
    storeEditors: new Map(),
    dirtyModels: new Set(),
    mutationVersion: 0,
    removedMeshes: new Map(),
    removedNewEntities: new Map(),
    modelPlacement: emptyPlacementState(),
    georefMutations: new Map(),
    anchorModelIdOverride: null,
    siteContextModels: new Map(),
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

function translateModel(dx: number): void {
  useViewerStore.setState({
    modelPlacement: importPlacements(emptyPlacementState(), new Map([[MODEL, {
      translation: [dx, 0, 0], rotation: { angle: 0, pivot: [0, 0, 0] }, locked: false,
    }]])),
  });
}

function AnchorProbe({ modelId }: { modelId: string }) {
  const anchor = useSiteContextAnchor(modelId);
  return createElement('span', { 'data-anchor': JSON.stringify(anchor) });
}

function readProbeAnchor(container: HTMLElement) {
  const raw = container.querySelector('[data-anchor]')?.getAttribute('data-anchor');
  return raw ? JSON.parse(raw) as Awaited<ReturnType<typeof resolveSiteContextAnchor>> | null : null;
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

it('#14770 site-context anchor coalesces repeated moves into one stored read and does not block switching models', async () => {
  await firstOpening();
  await reopen();
  const ref = georeferenceSwiss();
  const backing = getOpfsAnalysisBacking(ref.model.ifcDataStore);
  assert.ok(backing);

  let readCalls = 0;
  let releaseRead!: () => void;
  const gate = new Promise<void>((resolve) => { releaseRead = resolve; });
  setOpfsAnalysisBacking(ref.model.ifcDataStore, {
    ...backing,
    async readMeshes() {
      readCalls++;
      await gate;
      return backing.readMeshes();
    },
  });

  const ui = renderCommits(createElement(AnchorProbe, { modelId: MODEL }), () => null);
  await waitFor(() => readCalls === 1, 'initial anchor resolution starts one stored read');

  // Repeated translation updates during a drag join the single in-flight read without starting new disk reads.
  act(() => { translateModel(1); });
  act(() => { translateModel(2); });
  act(() => { translateModel(3); });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(readCalls, 1, 'repeated moves join the in-flight stored read');

  releaseRead();
  await waitFor(() => {
    const anchor = readProbeAnchor(ui.container);
    return Boolean(anchor?.ok && anchor.subject?.footprint);
  }, 'anchor resolves for the latest translated position once the shared read finishes');
  assert.equal(readCalls, 1, 'all moves during the blocked read complete with one stored read in total');
  cleanup();

  // Blocking model A's stored read must never block resolving model B when the user switches models.
  await firstOpening();
  await reopen();
  const modelA = georeferenceSwiss().model;
  const backingA = getOpfsAnalysisBacking(modelA.ifcDataStore);
  assert.ok(backingA);
  let blockedA = false;
  let releaseA!: () => void;
  const gateA = new Promise<void>((resolve) => { releaseA = resolve; });
  setOpfsAnalysisBacking(modelA.ifcDataStore, {
    ...backingA,
    async readMeshes() {
      blockedA = true;
      await gateA;
      return backingA.readMeshes();
    },
  });
  const otherConversion: MapConversion = { ...SWISS_CONVERSION, eastings: 2_650_000, northings: 1_250_000 };
  const otherCoords = modelA.geometryResult.coordinateInfo;
  // Model B keeps its own geometry in memory (not OPFS-backed), while A is blocked reading from disk.
  const modelBResident = {
    ...fixtureModel('other'),
    ifcDataStore: undefined,
    spatialReference: spatialReferenceFromIfc({
      mapConversion: otherConversion,
      projectedCRS: { id: 3, name: 'EPSG:2056', mapUnitScale: 1, verticalDatum: 'LN02' },
      lengthUnitScale: 1,
      coordinateInfo: otherCoords,
    }),
    geometryResult: { meshes: [wall(1, 0, [1, 0, 0, 1])], totalVertices: 8, totalTriangles: 12, coordinateInfo: otherCoords },
  } as unknown as FederatedModel;
  useViewerStore.setState({ models: new Map([[MODEL, modelA], ['other', modelBResident]]) });

  const switchUi = renderCommits(createElement(AnchorProbe, { modelId: MODEL }), () => null);
  await waitFor(() => blockedA, 'model A is blocked on its stored read');

  switchUi.rerender(createElement(AnchorProbe, { modelId: 'other' }));
  await waitFor(() => {
    const anchor = readProbeAnchor(switchUi.container);
    return Boolean(anchor?.ok && anchor.centre.x >= 2_650_000);
  }, 'switching to model B resolves B immediately while model A is still blocked');

  releaseA();
  cleanup();

  // Direct concurrent modelFootprint calls on the same reopened model share one stored read.
  await firstOpening();
  await reopen();
  const freshRef = georeferenceSwiss();
  const freshBacking = getOpfsAnalysisBacking(freshRef.model.ifcDataStore);
  assert.ok(freshBacking);
  let sharedCalls = 0;
  let releaseShared!: () => void;
  const sharedGate = new Promise<void>((resolve) => { releaseShared = resolve; });
  setOpfsAnalysisBacking(freshRef.model.ifcDataStore, {
    ...freshBacking,
    async readMeshes() {
      sharedCalls++;
      await sharedGate;
      return freshBacking.readMeshes();
    },
  });
  const [p1, p2, p3] = [
    modelFootprint(freshRef.model, freshRef.frame),
    modelFootprint(freshRef.model, freshRef.frame),
    modelFootprint(freshRef.model, freshRef.frame),
  ];
  await waitFor(() => sharedCalls === 1, 'concurrent callers enter one shared stored read');
  releaseShared();
  const [f1, f2, f3] = await Promise.all([p1, p2, p3]);
  assert.equal(sharedCalls, 1, 'three concurrent footprint calls share one disk read');
  assert.ok(f1 && f1.length >= 3);
  assert.deepEqual(f2, f1);
  assert.deepEqual(f3, f1);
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

it('#14913/#14770 turning a wall in a reopened model hydrates stored shapes, meshes the turn, and repeats failure notices', async () => {
  await firstOpening();
  const scene = await reopen();
  attachWasmRtcFrame();
  assert.equal(scene.hasDirectSnapshot(), true, 'reopen starts on a direct GPU snapshot');

  const mesher = installScriptedMesher((request) =>
    [...request.targets].map((id) => ({ ...triangleFor(id), ifcType: 'IfcWall' })));
  try {
    const outcome = await requestRemesh(useViewerStore.getState, MODEL, [1], 'turned');
    assert.equal(outcome.status, 'applied');
    assert.equal(scene.hasDirectSnapshot(), false, 'direct snapshot flat batches are cleared after hydration');
    assert.equal(scene.isInstancedEntity(3), true, 'instanced templates survive hydration');
    assert.deepEqual(model().geometryResult.meshes.map((mesh) => mesh.expressId).sort((a, b) => a - b), [1, 2, 5]);
    assert.equal(model().geometryResult.totalTriangles, 25);
    assert.equal(mesher.requests.length, 1);
    assert.deepEqual([...mesher.requests[0].targets], [1]);

    // Unreadable stored copy: each failed turn posts a notice so the owner knows the picture did not update.
    await firstOpening();
    disk.files.set('cpu.bin', new ArrayBuffer(64));
    const corruptScene = await reopen();
    attachWasmRtcFrame();
    const latestSeq = () => Math.max(-1, ...getToasts().map(({ seq }) => seq));
    const beforeCorrupt = latestSeq();
    const first = await requestRemesh(useViewerStore.getState, MODEL, [1], 'turned');
    const afterFirst = latestSeq();
    const second = await requestRemesh(useViewerStore.getState, MODEL, [1], 'turned');
    const afterSecond = latestSeq();
    assert.equal(first.status, 'failed');
    assert.equal(second.status, 'failed');
    assert.equal(corruptScene.hasDirectSnapshot(), true);
    assert.ok(afterFirst > beforeCorrupt, 'first failed turn notifies on an unreadable stored copy');
    assert.ok(afterSecond > afterFirst, 'second failed turn notifies again on an unreadable stored copy');

    // Generic hydration error (onFailed callback): each failed turn notifies too.
    await firstOpening();
    await reopen();
    attachWasmRtcFrame();
    const backing = getOpfsAnalysisBacking(model().ifcDataStore);
    assert.ok(backing);
    setOpfsAnalysisBacking(model().ifcDataStore, {
      ...backing,
      async readMeshes() { throw new Error('disk busy'); },
    });
    const beforeGeneric = latestSeq();
    const g1 = await requestRemesh(useViewerStore.getState, MODEL, [1], 'turned');
    const afterG1 = latestSeq();
    const g2 = await requestRemesh(useViewerStore.getState, MODEL, [1], 'turned');
    const afterG2 = latestSeq();
    assert.equal(g1.status, 'failed');
    assert.equal(g2.status, 'failed');
    assert.ok(afterG1 > beforeGeneric, 'first failed turn notifies on a generic hydration error');
    assert.ok(afterG2 > afterG1, 'second failed turn notifies again on a generic hydration error');
  } finally {
    mesher.restore();
  }
});

it('#14770 re-meshing returns stale without posting a toast if the model is removed before a stored read rejects', async () => {
  await firstOpening();
  await reopen();
  attachWasmRtcFrame();
  const current = { ...model(), name: 'removed-house' };
  useViewerStore.setState({ models: new Map([[MODEL, current]]) });
  const backing = getOpfsAnalysisBacking(current.ifcDataStore);
  assert.ok(backing);

  let started = false;
  let rejectRead!: (error: Error) => void;
  setOpfsAnalysisBacking(current.ifcDataStore, {
    ...backing,
    readMeshes: () => {
      started = true;
      return new Promise<MeshData[]>((_resolve, reject) => { rejectRead = reject; });
    },
  });

  const pending = requestRemesh(useViewerStore.getState, MODEL, [1], 'shape');
  await waitFor(() => started, 're-mesh started reading stored shapes');

  useViewerStore.setState({ models: new Map(), geometryResult: null });
  rejectRead(new Error('disk closed'));

  assert.deepEqual(await pending, { status: 'stale' });
  assert.equal(getToasts().length, 0, 'no persistent toast is posted for a removed model');
});

it('#14770 appearance scope, multi-piece scene swap, and camera preservation work on a reopened model', async () => {
  // Give wall 1 two flat submeshes so partial scene arrival (1 of 2 pieces) is exercised.
  await firstOpening(OCCURRENCES, [wall(1, 10, [0, 1, 1, 1])]);
  useViewerStore.setState({ selectedEntityId: 1, selectedEntityIds: new Set([1]) });
  const firstOwners = appearanceOwners(state(), MODEL);
  assert.deepEqual(firstOwners.productIds, [1, 2, 5]);
  assert.deepEqual(firstOwners.selectedProductIds, [1]);

  const scene = await reopen();
  const renderer = getGlobalRenderer()!;
  const device = renderer.getGPUDevice()!;
  const pipeline = renderer.getPipeline()!;
  assert.equal(scene.hasDirectSnapshot(), true);
  useViewerStore.setState({ selectedEntityId: 1, selectedEntityIds: new Set([1]) });
  const reopenedOwners = appearanceOwners(state(), MODEL);
  for (const id of [1, 2, 5]) assert.ok(reopenedOwners.productIds.includes(id), `flat wall ${id} is in appearance scope after reopen`);
  assert.deepEqual(reopenedOwners.selectedProductIds, [1], 'selected flat wall 1 is eligible for appearance after reopen');

  const firstAbort = new AbortController();
  let firstDone = false;
  const firstPrep = ensureExactSourceGeometry(MODEL, [1], firstAbort.signal).then(() => { firstDone = true; });
  await waitFor(() => model().geometryResult.meshes.length === 4, 'hydration promotes all flat pieces into the store');
  assert.equal(scene.hasDirectSnapshot(), false, 'direct snapshot flat batches were retired');
  assert.equal(scene.isInstancedEntity(3), true, 'instanced templates stayed intact');

  // Real camera-preservation check: the viewport's new-geometry fit reset must keep the reopened camera.
  let cameraResets = 0;
  const fitRefs: Parameters<typeof resetFitForNewGeometry>[1] = {
    cameraFittedRef: { current: true },
    finalBoundsRefittedRef: { current: true },
    cameraSnapshotRef: { current: null },
    geometryBoundsRef: { current: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } } },
  };
  resetFitForNewGeometry(
    { getCamera: () => ({ reset() { cameraResets++; } }) as unknown as ReturnType<Renderer['getCamera']> },
    fitRefs,
  );
  assert.equal(cameraResets, 0, 'hydrating a direct snapshot does not reset the camera');
  assert.equal(fitRefs.cameraFittedRef.current, true);
  assert.equal(fitRefs.finalBoundsRefittedRef.current, true);

  // Upload only the first of wall 1's two pieces into the real scene: neither the initial run nor a
  // cancelled-and-retried run may return until the second piece arrives.
  const wall1Pieces = model().geometryResult.meshes.filter((mesh) => mesh.expressId === 1);
  assert.equal(wall1Pieces.length, 2);
  scene.appendToBatches([wall1Pieces[0]], device, pipeline, false);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(firstDone, false, 'preparation waits while only 1 of 2 pieces is in the scene');

  firstAbort.abort();
  await assert.rejects(() => firstPrep, { name: 'AbortError' });

  let retryDone = false;
  const retryPrep = ensureExactSourceGeometry(MODEL, [1], new AbortController().signal).then(() => { retryDone = true; });
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(retryDone, false, 'a retried preparation still waits for the second piece');

  scene.appendToBatches([wall1Pieces[1]], device, pipeline, false);
  await retryPrep;
  assert.equal(retryDone, true);
  assert.equal(scene.getMeshDataPieces(1)?.length, 2, 'both pieces are in the real scene before binding');

  // Unreadable stored copy refuses with the localized message instead of succeeding with empty meshes.
  await firstOpening();
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  await reopen();
  await assert.rejects(() => ensureExactSourceGeometry(MODEL, [1], new AbortController().signal), UNREADABLE);
});

it('#14770 export changes writes the same STEP file and JSON delta after reopening', async () => {
  const runChangesExport = async () => {
    const current = model();
    useViewerStore.setState({ models: new Map([[MODEL, { ...current, schemaVersion: 'IFC4' }]]) });
    const view = editable();
    view.setProperty(1, 'Pset_WallCommon', 'FireRating', 'EI60');
    const artifacts = await buildChangedArtifacts(state(), defaultBuildArtifactsDeps);
    const mutations = activeChangesJsonMutations(MODEL, view.getMutations(), useViewerStore);
    const delta = buildChangesJson(MODEL, 'house.ifc', mutations);
    const parsedDelta = JSON.parse(delta.content) as {
      version: number; modelId: string; modelName: string; exportedAt: string;
      mutations: Array<Record<string, unknown>>;
    };
    const normalizedDelta = {
      version: parsedDelta.version,
      modelId: parsedDelta.modelId,
      modelName: parsedDelta.modelName,
      mutations: parsedDelta.mutations.map(({ id: _id, timestamp: _ts, ...rest }) => rest),
    };
    const content = artifacts.files[0]?.content;
    const raw = typeof content === 'string' ? content : content instanceof Uint8Array ? new TextDecoder().decode(content) : '';
    const dataSection = raw
      .slice(raw.indexOf('DATA;'))
      .replace(/(IFCPROPERTYSET|IFCRELDEFINESBYPROPERTIES)\('[^']+'/g, "$1('<guid>'");
    return {
      skipped: artifacts.skipped,
      fileCount: artifacts.files.length,
      ext: artifacts.files[0]?.ext,
      dataSection,
      deltaFilename: delta.filename,
      delta: normalizedDelta,
    };
  };

  await firstOpening();
  const first = await runChangesExport();
  assert.deepEqual(first.skipped, []);
  assert.equal(first.fileCount, 1);
  assert.equal(first.ext, 'ifc');
  assert.equal(first.delta.mutations.length, 1);
  assert.match(first.dataSection, /EI60/);

  await reopen();
  const reopened = await runChangesExport();
  assert.deepEqual(reopened, first, 'export changes matches first opening on a reopened model');
});

it('#14770 deleting a wall, re-meshing another, and undoing twice restores the deleted wall mesh', async () => {
  await firstOpening();
  await reopen();
  attachWasmRtcFrame();
  useViewerStore.setState({ editEnabled: true });
  editable();

  assert.equal(state().removeEntity(MODEL, 1), true, 'deleting wall 1 on a reopened model succeeds');
  assert.equal(state().removedMeshes.size, 0, 'nothing was resident in memory to stash at delete time');
  assert.equal(state().hiddenEntities.has(1), true, 'wall 1 is hidden until hydration');

  state().setAttribute(MODEL, 2, 'Name', 'Moved Wall 2');
  const mesher = installScriptedMesher((request) =>
    [...request.targets].map((id) => ({ ...triangleFor(id), ifcType: 'IfcWall' })));
  try {
    const outcome = await requestRemesh(useViewerStore.getState, MODEL, [2], 'shape');
    assert.equal(outcome.status, 'applied');
  } finally {
    mesher.restore();
  }

  assert.deepEqual(
    model().geometryResult.meshes.map((mesh) => mesh.expressId).sort((a, b) => a - b),
    [2, 5],
    'deleted wall 1 is kept out of live geometryResult.meshes after hydration',
  );
  assert.equal(state().removedMeshes.get(`${MODEL}:1`)?.meshes.length, 1, 'deleted wall 1 was stashed during hydration');

  state().undo(MODEL);
  state().undo(MODEL);

  assert.deepEqual(
    model().geometryResult.meshes.map((mesh) => mesh.expressId).sort((a, b) => a - b),
    [1, 2, 5],
    'undoing twice restores wall 1 into geometryResult.meshes',
  );
  assert.equal(state().hiddenEntities.has(1), false, 'restored wall 1 is no longer hidden');
  assert.equal(state().removedMeshes.has(`${MODEL}:1`), false, 'stash entry is consumed on restore');
});

it('#14770 deleting a wall, preparing appearance on another, and undoing twice restores the deleted wall mesh', async () => {
  await firstOpening();
  const scene = await reopen();
  const renderer = getGlobalRenderer()!;
  const device = renderer.getGPUDevice()!;
  const pipeline = renderer.getPipeline()!;
  useViewerStore.setState({ editEnabled: true });
  editable();

  assert.equal(state().removeEntity(MODEL, 1), true);
  assert.equal(state().removedMeshes.size, 0);
  assert.equal(state().hiddenEntities.has(1), true);

  state().setAttribute(MODEL, 2, 'Name', 'Styled Wall 2');
  const prep = ensureExactSourceGeometry(MODEL, [2], new AbortController().signal);
  await waitFor(() => model().geometryResult.meshes.length === 2, 'hydration promotes remaining flat walls into the store');
  scene.appendToBatches(model().geometryResult.meshes.filter((mesh) => mesh.expressId === 2), device, pipeline, false);
  await prep;

  assert.deepEqual(
    model().geometryResult.meshes.map((mesh) => mesh.expressId).sort((a, b) => a - b),
    [2, 5],
    'deleted wall 1 is kept out of live geometryResult.meshes during appearance hydration',
  );
  assert.equal(state().removedMeshes.get(`${MODEL}:1`)?.meshes.length, 1, 'deleted wall 1 was stashed during appearance hydration');

  state().undo(MODEL);
  state().undo(MODEL);

  assert.deepEqual(
    model().geometryResult.meshes.map((mesh) => mesh.expressId).sort((a, b) => a - b),
    [1, 2, 5],
    'undoing twice restores wall 1 after an appearance-triggered hydration',
  );
  assert.equal(state().hiddenEntities.has(1), false);
  assert.equal(state().removedMeshes.has(`${MODEL}:1`), false);
});

it('#14770/#14752 site-context, appearance and remesh wait during storedSceneRead and match first opening after publish', async () => {
  await firstOpening(OCCURRENCES, roomAndOpening());
  georeferenceSwiss();
  const firstAnchor = await resolveSiteContextAnchor(MODEL);
  assert.ok(firstAnchor.ok && firstAnchor.subject?.footprint);

  const scene = await reopen();
  georeferenceSwiss();
  attachWasmRtcFrame();
  useViewerStore.setState({ editEnabled: true });
  editable();
  const reopenedModel = model();
  const renderer = getGlobalRenderer()!;
  const device = renderer.getGPUDevice()!;
  const pipeline = renderer.getPipeline()!;

  // Phase 1: site-context anchor & worldwide subject wait during storedSceneRead (read-only).
  useViewerStore.setState({
    models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
    ifcDataStore: null,
    geometryResult: null,
  });
  const endSiteRead = storedSceneDrawn({ id: MODEL, name: MODEL });
  try {
    let settledSite = 0;
    const worldwide = buildingLayerMatchingHouse();
    const anchorP = resolveSiteContextAnchor(MODEL).then((v) => { settledSite += 1; return v; });
    const worldwideP = markWorldwideSubject(worldwide.snapshot, worldwide.layer, MODEL).then(() => { settledSite += 1; });
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(settledSite, 0, 'site-context tools wait while storedSceneRead is active');

    useViewerStore.setState({
      models: new Map([[MODEL, reopenedModel]]),
      ifcDataStore: reopenedModel.ifcDataStore,
      geometryResult: reopenedModel.geometryResult,
    });
    endSiteRead(true);

    const [anchor] = await Promise.all([anchorP, worldwideP]);
    assert.deepEqual(anchor, firstAnchor, 'site-context anchor matches first opening after storedSceneRead publishes');
    assert.equal(worldwide.layer.features[0].subject, true, 'worldwide subject matches after storedSceneRead publishes');
  } finally {
    endSiteRead(true);
  }

  // Phase 2: remesh & appearance wait during storedSceneRead, then hydrate and apply cleanly.
  useViewerStore.setState({
    models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
    ifcDataStore: null,
    geometryResult: null,
  });
  const endEditRead = storedSceneDrawn({ id: MODEL, name: MODEL });
  const mesher = installScriptedMesher((request) =>
    [...request.targets].map((id) => ({ ...triangleFor(id), ifcType: 'IfcWall' })));
  try {
    let settledEdit = 0;
    const remeshP = requestRemesh(useViewerStore.getState, MODEL, [1], 'shape').then((v) => { settledEdit += 1; return v; });
    const appearanceP = ensureExactSourceGeometry(MODEL, [2], new AbortController().signal).then(() => { settledEdit += 1; });
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(settledEdit, 0, 'remesh and appearance wait while storedSceneRead is active');

    useViewerStore.setState({
      models: new Map([[MODEL, reopenedModel]]),
      ifcDataStore: reopenedModel.ifcDataStore,
      geometryResult: reopenedModel.geometryResult,
    });
    endEditRead(true);

    await waitFor(() => model().geometryResult.meshes.some((m) => m.expressId === 2), 'hydration promotes wall 2');
    scene.appendToBatches(model().geometryResult.meshes.filter((m) => m.expressId === 2), device, pipeline, false);

    const [remeshOutcome] = await Promise.all([remeshP, appearanceP]);
    assert.equal(remeshOutcome.status, 'applied', 'remesh succeeds after storedSceneRead publishes');
  } finally {
    endEditRead(true);
    mesher.restore();
  }
});

it('#14770/#14752 site-context, appearance and remesh stop cleanly when storedSceneRead is withdrawn or aborted', async () => {
  await firstOpening(OCCURRENCES, roomAndOpening());
  await reopen();
  georeferenceSwiss();
  attachWasmRtcFrame();
  useViewerStore.setState({ editEnabled: true });
  editable();
  const reopenedModel = model();

  useViewerStore.setState({
    models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
    ifcDataStore: null,
    geometryResult: null,
  });
  const endRead = storedSceneDrawn({ id: MODEL, name: MODEL });
  try {
    const abortAc = new AbortController();
    const abortedP = ensureExactSourceGeometry(MODEL, [2], abortAc.signal);
    abortAc.abort(new DOMException('cancelled', 'AbortError'));
    await assert.rejects(abortedP, { name: 'AbortError' });

    const worldwide = buildingLayerMatchingHouse();
    const anchorP = resolveSiteContextAnchor(MODEL);
    const worldwideP = markWorldwideSubject(worldwide.snapshot, worldwide.layer, MODEL);
    const remeshP = requestRemesh(useViewerStore.getState, MODEL, [1], 'shape');
    const appearanceP = ensureExactSourceGeometry(MODEL, [2], new AbortController().signal);

    endRead(false);

    const anchor = await anchorP;
    assert.deepEqual(anchor, { ok: false, reason: 'stale' });
    await worldwideP;
    assert.equal(Boolean(worldwide.layer.features[0].subject), false);
    assert.equal(worldwide.layer.issues.some((issue) => issue.code === 'context-subject-unreadable'), true);
    const remeshOutcome = await remeshP;
    assert.deepEqual(remeshOutcome, { status: 'stale' });
    assert.equal(getToasts().length, 0);
    await assert.rejects(appearanceP, ModelShapesChangedError);
  } finally {
    endRead(false);
  }
});

it('#14770/#15112 moved elements in a reopened model stay moved when another element is re-meshed', async () => {
  await firstOpening();
  const scene = await reopen();
  attachWasmRtcFrame();
  useViewerStore.setState({ editEnabled: true });
  editable();

  // Move instanced wall 3 and settle it into the live scene before hydration;
  // also queue moves on instanced wall 4 and flat wall 1 before hydration.
  moveElementMesh(state(), MODEL, 3, [5, 0, 0], 'own');
  settleQueuedMoves(MODEL);
  const wall3Moved = scene.getEntityBoundingBox(3);
  assert.ok(wall3Moved);
  assert.equal(Math.round(wall3Moved.min.x), 5, 'instanced wall 3 moved to x=5 before sibling remesh');
  assert.equal(Math.round(wall3Moved.max.x), 6);

  moveElementMesh(state(), MODEL, 4, [3, 0, 0], 'own');
  moveElementMesh(state(), MODEL, 1, [4, 0, 0], 'own');

  const mesher = installScriptedMesher((request) =>
    [...request.targets].map((id) => ({ ...triangleFor(id), ifcType: 'IfcWall' })));
  try {
    const outcome = await requestRemesh(useViewerStore.getState, MODEL, [2], 'shape');
    assert.equal(outcome.status, 'applied', 'sibling wall 2 re-mesh succeeds and hydrates flat shapes');
  } finally {
    mesher.restore();
  }

  assert.equal(scene.hasDirectSnapshot(), false, 'direct snapshot flat batches were retired on hydration');
  assert.deepEqual(
    model().geometryResult.meshes.map((mesh) => mesh.expressId).sort((a, b) => a - b),
    [1, 2, 5],
    'all flat walls are hydrated in live geometryResult.meshes',
  );

  // Settled instanced wall 3 must stay at [5..6] across OPFS hydration.
  const wall3After = scene.getEntityBoundingBox(3);
  assert.ok(wall3After);
  assert.equal(Math.round(wall3After.min.x), 5, 'moved instanced wall 3 stays at x=5 after hydration');
  assert.equal(Math.round(wall3After.max.x), 6);

  // Queued moves on sibling wall 4 (instanced) and wall 1 (flat) must survive wall 2's remesh and settle cleanly.
  assert.ok(state().pendingElementMoves?.has(4), 'queued move on instanced wall 4 was not dropped by wall 2 remesh');
  assert.ok(state().pendingElementMoves?.has(1), 'queued move on flat wall 1 was not dropped by wall 2 remesh');
  settleQueuedMoves(MODEL);
  const wall4After = scene.getEntityBoundingBox(4);
  assert.ok(wall4After);
  assert.equal(Math.round(wall4After.min.x), 9, 'queued move on instanced wall 4 settled from x=6 to x=9');
  assert.equal(Math.round(wall4After.max.x), 10);
  const wall1Mesh = model().geometryResult.meshes.find((mesh) => mesh.expressId === 1);
  assert.ok(wall1Mesh);
  let wall1MinX = Infinity;
  for (let i = 0; i < wall1Mesh.positions.length; i += 3) {
    if (wall1Mesh.positions[i] < wall1MinX) wall1MinX = wall1Mesh.positions[i];
  }
  assert.equal(Math.round(wall1MinX), 4, 'queued move on flat wall 1 landed on hydrated wall 1 mesh at x=4');
  state().clearPendingMeshTranslations();
});

it('#14770/#14752 resident model A posts synchronously and applies despite early-draw model B withdrawal, while early-draw target A waits past B withdrawal', async () => {
  // Phase 1: resident model A stays synchronous and applies even when unrelated early-draw model B is active and withdraws.
  await firstOpening(OCCURRENCES, roomAndOpening());
  georeferenceSwiss();
  attachWasmRtcFrame();
  useViewerStore.setState({ editEnabled: true });
  editable();

  let remeshPosts = 0;
  let releaseWorker: () => void = () => { throw new Error('remesh worker did not pause as expected'); };
  setRemeshClientFactory(async () => ({
    alive: true,
    setConfig: () => {},
    dispose: () => {},
    styleWire: async () => ({
      styleIds: new Uint32Array(), styleColors: new Uint8Array(),
      materialElementIds: new Uint32Array(), materialColorCounts: new Uint32Array(), materialColors: new Uint8Array(),
    }),
    remesh: (request) => {
      remeshPosts += 1;
      const meshes = [...request.targets].map((id) => ({ ...triangleFor(id), ifcType: 'IfcWall' }));
      if (remeshPosts === 1) return Promise.resolve({ meshes, csgFailures: 0, ms: { prepass: 0, produce: 0 } });
      return new Promise((resolve) => {
        releaseWorker = () => resolve({ meshes, csgFailures: 0, ms: { prepass: 0, produce: 0 } });
      });
    },
  }));
  try {
    // Warm worker + style wire once on resident model A.
    const warmup = await requestRemesh(useViewerStore.getState, MODEL, [1], 'shape');
    assert.equal(warmup.status, 'applied');
    assert.equal(remeshPosts, 1);

    const modelA = model();
    const earlyB = { ...fixtureModel('early-b', { idOffset: 100 }), ifcDataStore: null, geometryResult: null };
    useViewerStore.setState({ models: new Map<string, FederatedModel>([[MODEL, modelA], ['early-b', earlyB]]) });
    const endB = storedSceneDrawn({ id: 'early-b', name: 'early-b' });
    try {
      const remeshA = requestRemesh(useViewerStore.getState, MODEL, [2], 'shape');
      // Synchronous fast path: resident model A must post to the warm worker before any microtask yield.
      assert.equal(remeshPosts, 2, 'resident model A posted to remesh worker synchronously despite early-draw model B');

      // Withdraw unrelated model B while A is in flight; A must still apply rather than returning stale.
      endB(false);
      releaseWorker();
      const outcomeA = await remeshA;
      assert.equal(outcomeA.status, 'applied', 'resident model A applied despite unrelated model B withdrawal');

      // Site-context anchor for resident model A also succeeds while early-draw model B is active and withdraws.
      const endB2 = storedSceneDrawn({ id: 'early-b', name: 'early-b' });
      try {
        const anchorA = await resolveSiteContextAnchor(MODEL);
        assert.equal(anchorA.ok, true, 'resident model A site-context anchor does not stall on early-draw model B');
      } finally {
        endB2(false);
      }
    } finally {
      endB(false);
    }
  } finally {
    setRemeshClientFactory(null);
  }

  // Phase 2: target model A in early-draw waits past unrelated model B's withdrawal, then applies when A itself publishes.
  useViewerStore.setState({ editEnabled: false });
  await firstOpening(OCCURRENCES, roomAndOpening());
  await reopen();
  attachWasmRtcFrame();
  useViewerStore.setState({ editEnabled: true });
  editable();
  const reopenedA = model();
  const earlyB = { ...fixtureModel('early-b', { idOffset: 100 }), ifcDataStore: null, geometryResult: null };
  useViewerStore.setState({
    models: new Map([
      [MODEL, { ...reopenedA, ifcDataStore: null, geometryResult: null }],
      ['early-b', earlyB],
    ]),
    ifcDataStore: null,
    geometryResult: null,
  });
  const endA = storedSceneDrawn({ id: MODEL, name: MODEL });
  const endB = storedSceneDrawn({ id: 'early-b', name: 'early-b' });
  const mesher2 = installScriptedMesher((request) =>
    [...request.targets].map((id) => ({ ...triangleFor(id), ifcType: 'IfcWall' })));
  try {
    let settledA = false;
    const remeshA = requestRemesh(useViewerStore.getState, MODEL, [1], 'shape').then((outcome) => {
      settledA = true;
      return outcome;
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(settledA, false, 'early-draw target A waits before publishing');

    // Withdrawing unrelated model B must not turn target A stale.
    endB(false);
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(settledA, false, 'early-draw target A keeps waiting after unrelated model B withdraws');

    // Publishing target A lets target A hydrate and apply cleanly.
    useViewerStore.setState({
      models: new Map([[MODEL, reopenedA]]),
      ifcDataStore: reopenedA.ifcDataStore,
      geometryResult: reopenedA.geometryResult,
    });
    endA(true);
    const outcomeA = await remeshA;
    assert.equal(outcomeA.status, 'applied', 'early-draw target A applies after publishing despite earlier B withdrawal');
  } finally {
    endB(false);
    endA(true);
    mesher2.restore();
  }

  // Phase 3: with reads A (target), B, and C, withdrawing B then A synchronously while C stays pending
  // must settle A immediately as stale / ModelShapesChangedError without hanging on C or succeeding silently.
  const earlyC = { ...fixtureModel('early-c', { idOffset: 200 }), ifcDataStore: null, geometryResult: null };
  useViewerStore.setState({
    models: new Map([
      [MODEL, { ...reopenedA, ifcDataStore: null, geometryResult: null }],
      ['early-b', earlyB],
      ['early-c', earlyC],
    ]),
    ifcDataStore: null,
    geometryResult: null,
  });
  const endA3 = storedSceneDrawn({ id: MODEL, name: MODEL });
  const endB3 = storedSceneDrawn({ id: 'early-b', name: 'early-b' });
  const endC3 = storedSceneDrawn({ id: 'early-c', name: 'early-c' });
  try {
    const remeshA3 = requestRemesh(useViewerStore.getState, MODEL, [1], 'shape');
    const appearanceA3 = ensureExactSourceGeometry(MODEL, [2], new AbortController().signal);
    const anchorA3 = resolveSiteContextAnchor(MODEL);

    // Withdraw B then A synchronously while C stays pending.
    endB3(false);
    endA3(false);

    const [remeshRes, anchorRes] = await Promise.all([remeshA3, anchorA3]);
    assert.deepEqual(remeshRes, { status: 'stale' }, 'target A returns stale immediately while C stays pending');
    assert.deepEqual(anchorRes, { ok: false, reason: 'stale' }, 'target A site-context returns stale while C stays pending');
    await assert.rejects(appearanceA3, ModelShapesChangedError, 'target A appearance rejects while C stays pending');
  } finally {
    endB3(false);
    endA3(false);
    endC3(false);
  }
});

function sharedWallMesh(): MeshData {
  return {
    expressId: 1,
    ifcType: 'IfcWall',
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 2, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
    color: [0.6, 0.6, 0.6, 1],
    entityIds: new Uint32Array([1, 1, 1, 2, 2, 2]),
  };
}

function taggedDedicatedWallMesh(): MeshData {
  return {
    expressId: 1,
    ifcType: 'IfcWall',
    positions: new Float32Array([4, 0, 0, 5, 0, 0, 4, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color: [0.5, 0.5, 0.5, 1],
    entityIds: new Uint32Array([1, 1, 1]),
  };
}

it('#14770 hydration preserves shared colour-merged meshes when their host is deleted', async () => {
  // Real OPFS encodeOpfsCpuGeometry -> decodeOpfsCpuGeometry round trip (no post-decode injection).
  await firstOpening(OCCURRENCES, [...roomAndOpening(), sharedWallMesh()]);
  await reopen();
  attachWasmRtcFrame();
  useViewerStore.setState({ editEnabled: true });
  editable();

  const mesher = installScriptedMesher((request) =>
    [...request.targets].map((id) => ({ ...triangleFor(id), ifcType: 'IfcWall' })));
  try {
    assert.equal(state().removeEntity(MODEL, 1), true);
    const out = await requestRemesh(useViewerStore.getState, MODEL, [5], 'shape');
    assert.equal(out.status, 'applied', 're-meshing sibling wall 5 hydrates the reopened model');
    const keptShared = model().geometryResult.meshes.find((m) => m.expressId === 1 && m.entityIds);
    assert.ok(keptShared, 'shared colour-merged stored mesh survives OPFS round trip and hydration for live sibling 2');
    assert.deepEqual(Array.from(keptShared.entityIds!), [1, 1, 1, 2, 2, 2], 'per-vertex entityIds survive OPFS cpu.bin round trip');
    assert.equal(
      state().removedMeshes.get(`${MODEL}:1`)?.meshes.some((m) => Boolean(m.entityIds)),
      false,
      'shared mesh is kept rather than duplicated into removedMeshes',
    );
    // Remeshing secondary owner 2 of the surviving shared mesh must be refused rather than duplicating triangles.
    const secondary = await requestRemesh(useViewerStore.getState, MODEL, [2], 'shape');
    assert.deepEqual(
      secondary,
      { status: 'refused', reason: 'colourMerged' },
      're-meshing a secondary owner of a shared colour-merged mesh is refused as colourMerged',
    );
  } finally {
    mesher.restore();
  }
});

it('#14770 CPU readers filter deleted triangles from shared colour-merged meshes and keep live siblings under their own id', async () => {
  // Wall 1 owns an outlier triangle at x=100..101; live sibling wall 2 owns a triangle at x=2..3.
  const outlierShared: MeshData = {
    expressId: 1,
    ifcType: 'IfcWall',
    positions: new Float32Array([100, 0, 0, 101, 0, 0, 100, 0, 1, 2, 0, 0, 3, 0, 0, 2, 0, 1]),
    normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
    color: [0.6, 0.6, 0.6, 1],
    entityIds: new Uint32Array([1, 1, 1, 2, 2, 2]),
  };
  await firstOpening(OCCURRENCES, [...roomAndOpening(), outlierShared]);
  await reopen();
  attachWasmRtcFrame();
  const ref = georeferenceSwiss();
  useViewerStore.setState({ editEnabled: true });
  editable();

  const before = await modelFootprint(ref.model, ref.frame);
  assert.ok(before && Math.max(...before.map((p) => p[0])) >= 2_600_099, 'footprint includes wall 1 outlier before deletion');

  // Existing pre-v6 cpu.bin snapshots (which discarded entityIds) must be invalidated by the v6 format version bump.
  const priorVersionCpu = disk.files.get('cpu.bin')!.slice(0);
  new DataView(priorVersionCpu).setUint32(4, 5, true);
  await assert.rejects(() => decodeOpfsCpuGeometry(priorVersionCpu, 1), /Invalid OPFS CPU geometry frame/);

  assert.equal(state().removeEntity(MODEL, 1), true);
  const after = await modelFootprint(ref.model, ref.frame);
  assert.ok(after && after.length >= 3, 'footprint still resolves from remaining live geometry');
  assert.ok(
    Math.max(...after.map((p) => p[0])) < 2_600_050,
    'deleted owner 1 triangles in a shared colour-merged mesh do not inflate site-context footprint',
  );

  // CPU merge partitions surviving sibling 2 under its own expressId (not deleted host 1) for id-grouped readers like solar analysis.
  const stored = await getOpfsAnalysisBacking(model().ifcDataStore)!.readMeshes();
  const cpuMerged = mergeStoredFlatMeshes(state(), MODEL, stored, []);
  assert.equal(cpuMerged.some((m) => m.expressId === 1), false, 'deleted primary host 1 is absent from CPU-merged meshes');
  const siblingPart = cpuMerged.find((m) => m.expressId === 2 && m.indices.length === 3);
  assert.ok(siblingPart, 'surviving sibling 2 keeps its own triangle under expressId 2');
  assert.equal(siblingPart.entityIds, undefined, 'partitioned CPU sibling mesh is dedicated to its own owner');

  // After hydration promotes the intact shared mesh into resident geometry for renderer undo, CPU readers must STILL filter deleted owner 1.
  const mesher = installScriptedMesher((request) =>
    [...request.targets].map((id) => ({ ...triangleFor(id), ifcType: 'IfcWall' })));
  try {
    const out = await requestRemesh(useViewerStore.getState, MODEL, [5], 'shape');
    assert.equal(out.status, 'applied', 're-meshing sibling wall 5 hydrates the reopened model');
    assert.ok(
      model().geometryResult.meshes.some((m) => m.expressId === 1 && m.entityIds),
      'hydrated resident geometry retains intact shared mesh for renderer undo',
    );
    const afterHydration = await modelFootprint(model(), ref.frame);
    assert.ok(afterHydration && afterHydration.length >= 3, 'footprint resolves after hydration');
    assert.ok(
      Math.max(...afterHydration.map((p) => p[0])) < 2_600_050,
      'deleted owner 1 triangles do not return to site-context footprint after hydration',
    );
    const postHydrationCpu = mergeStoredFlatMeshes(state(), MODEL, [], model().geometryResult.meshes);
    assert.equal(postHydrationCpu.some((m) => m.expressId === 1), false, 'deleted primary host 1 stays absent from CPU reads after hydration');
    const postHydrationSibling = postHydrationCpu.find((m) => m.expressId === 2 && m.indices.length === 3);
    assert.ok(postHydrationSibling, 'surviving sibling 2 stays under expressId 2 after hydration');
    assert.equal(postHydrationSibling.entityIds, undefined);

    // Combined federated merge: a peer model's resident shared mesh passed alongside MODEL's stored meshes
    // must be partitioned under the peer's own mutation view and keep the peer's own modelIndex (1).
    const currentModel = model();
    useViewerStore.setState({ models: new Map() });
    modelIndices(new Map());
    federationRegistry.clear();
    federationRegistry.registerModel(MODEL, 7);
    const peerOffset = federationRegistry.registerModel('peer-b', 7);
    const peerModel: FederatedModel = {
      ...fixtureModel('peer-b', { idOffset: peerOffset }),
      maxExpressId: 7,
      ifcDataStore: currentModel.ifcDataStore,
    };
    useViewerStore.setState({
      models: new Map<string, FederatedModel>([[MODEL, currentModel], ['peer-b', peerModel]]),
    });
    const peerView = editable();
    useViewerStore.setState({
      mutationViews: new Map([['peer-b', peerView]]),
    });
    assert.equal(modelIndices(state().models).get(MODEL), 0);
    assert.equal(modelIndices(state().models).get('peer-b'), 1);
    assert.equal(peerView.deleteEntity(1), true);
    const peerG1 = state().toGlobalId('peer-b', 1);
    const peerG2 = state().toGlobalId('peer-b', 2);
    const peerShared: MeshData = {
      ...outlierShared,
      expressId: 1,
      modelIndex: 1,
      entityIds: new Uint32Array([1, 1, 1, 2, 2, 2]),
    };
    applyFederationOffsetToMesh(peerShared, peerOffset);
    assert.deepEqual(Array.from(peerShared.entityIds!), [peerG1, peerG1, peerG1, peerG2, peerG2, peerG2]);
    const combined = mergeStoredFlatMeshes(state(), MODEL, [], [peerShared]);
    assert.equal(combined.some((m) => m.expressId === peerG1), false, 'peer deleted owner is filtered using peer mutation view');
    const peerSibling = combined.find((m) => m.expressId === peerG2);
    assert.ok(peerSibling, 'peer live sibling survives combined federated merge');
    assert.equal(peerSibling.modelIndex, 1, 'peer live sibling preserves peer modelIndex (1), not MODEL index (0)');
  } finally {
    mesher.restore();
    federationRegistry.clear();
    useViewerStore.setState({ models: new Map() });
    modelIndices(new Map());
  }
});

it('#14770 hydration stamps current modelIndex on stashed undo meshes', async () => {
  // Real OPFS round trip with both a shared colour-merged mesh and a dedicated mesh carrying single-entity entityIds.
  await firstOpening(OCCURRENCES, [...roomAndOpening(), sharedWallMesh(), taggedDedicatedWallMesh()]);
  await reopen();
  attachWasmRtcFrame();
  const current = model();
  useViewerStore.setState({ models: new Map() });
  modelIndices(new Map());
  federationRegistry.clear();
  federationRegistry.registerModel('peer-before', 7);
  const idOffset = federationRegistry.registerModel(MODEL, 7);
  const peerBefore = fixtureModel('peer-before', { idOffset: 0 });
  const shiftedModel: FederatedModel = { ...current, idOffset };
  useViewerStore.setState({
    models: new Map<string, FederatedModel>([['peer-before', peerBefore], [MODEL, shiftedModel]]),
    editEnabled: true,
  });
  assert.equal(modelIndices(state().models).get(MODEL), 1, 'reopened model holds current modelIndex 1 behind peer-before');
  editable();

  const mesher = installScriptedMesher((request) =>
    [...request.targets].map((id) => ({ ...triangleFor(id), ifcType: 'IfcWall' })));
  try {
    const g1 = state().toGlobalId(MODEL, 1);
    const g2 = state().toGlobalId(MODEL, 2);
    assert.ok(g1 > 1 && g2 > 2, 'second federated model has shifted global ids');
    assert.equal(state().removeEntity(MODEL, 1), true);
    const out = await requestRemesh(useViewerStore.getState, MODEL, [5], 'shape');
    assert.equal(out.status, 'applied', 're-meshing sibling wall 5 hydrates the shifted reopened model');

    const keptShared = model().geometryResult.meshes.find((m) => m.expressId === g1 && m.entityIds);
    assert.ok(keptShared, 'shared colour-merged mesh survives shifted federation hydration');
    assert.equal(keptShared.modelIndex, 1, 'shared colour-merged mesh carries current modelIndex (1)');
    assert.deepEqual(
      Array.from(keptShared.entityIds!),
      [g1, g1, g1, g2, g2, g2],
      'shared colour-merged mesh per-vertex entityIds are remapped to federated global ids',
    );

    const stashed = state().removedMeshes.get(`${MODEL}:1`);
    assert.equal(stashed?.meshes.length, 2, 'both dedicated meshes for deleted wall 1 were stashed for undo');
    for (const mesh of stashed.meshes) {
      assert.equal(mesh.expressId, g1, 'stashed mesh carries current global id');
      assert.equal(mesh.modelIndex, 1, 'stashed mesh carries current modelIndex (1), not stale saved 0');
    }
    const stashedTagged = stashed.meshes.find((m) => m.entityIds);
    assert.ok(stashedTagged, 'dedicated deleted mesh with single-entity entityIds was stashed');
    assert.deepEqual(
      Array.from(stashedTagged.entityIds!),
      [g1, g1, g1],
      'stashed dedicated mesh per-vertex entityIds are remapped to federated global ids',
    );
  } finally {
    mesher.restore();
    federationRegistry.clear();
    useViewerStore.setState({ models: new Map() });
    modelIndices(new Map());
  }
});

it('#14770 useSiteContextAnchor ignores lock toggles and unrelated peer moves', async () => {
  await firstOpening(OCCURRENCES, roomAndOpening());
  await reopen();
  georeferenceSwiss();

  const store = model().ifcDataStore;
  const origBacking = getOpfsAnalysisBacking(store)!;
  let reads = 0;
  setOpfsAnalysisBacking(store, {
    ...origBacking,
    readMeshes: async () => {
      reads += 1;
      return origBacking.readMeshes();
    },
  });

  const container = render(createElement(AnchorProbe, { modelId: MODEL }));
  await waitFor(() => readProbeAnchor(container)?.ok === true, 'initial site-context anchor resolves');
  assert.equal(reads, 1);

  await act(async () => {
    state().setModelPositionLocked(MODEL, true);
    useViewerStore.setState({
      modelPlacement: importPlacements(state().modelPlacement, new Map([
        ['unrelated-peer', { translation: [5, 0, 0], locked: false }],
      ])),
    });
  });
  assert.equal(readProbeAnchor(container)?.ok, true, 'anchor stays resolved after lock toggle and unrelated move');
  assert.equal(reads, 1, 'no extra OPFS read on lock toggle or unrelated model move');
});

it('#14770 useSiteContextAnchor restarts and recovers after a mid-read shape deletion', async () => {
  await firstOpening(OCCURRENCES, roomAndOpening());
  await reopen();
  georeferenceSwiss();
  useViewerStore.setState({ editEnabled: true });
  editable();

  const store = model().ifcDataStore;
  const origBacking = getOpfsAnalysisBacking(store)!;
  let reads = 0;
  let holdSecondRead = false;
  let releaseHeldRead: () => void = () => {};
  let heldReadStarted: () => void = () => {};
  const waitForHeldRead = new Promise<void>((resolve) => { heldReadStarted = resolve; });
  setOpfsAnalysisBacking(store, {
    ...origBacking,
    readMeshes: async () => {
      reads += 1;
      if (holdSecondRead && reads === 2) {
        heldReadStarted();
        await new Promise<void>((resolve) => { releaseHeldRead = resolve; });
      }
      return origBacking.readMeshes();
    },
  });

  try {
    const container = render(createElement(AnchorProbe, { modelId: MODEL }));
    await waitFor(() => readProbeAnchor(container)?.ok === true, 'initial site-context anchor resolves');
    assert.equal(reads, 1);

    holdSecondRead = true;
    await act(async () => {
      translateModel(2);
    });
    await waitForHeldRead;
    await act(async () => {
      assert.equal(state().removeEntity(MODEL, 1), true);
    });
    releaseHeldRead();
    await waitFor(() => {
      const anchor = readProbeAnchor(container);
      return Boolean(anchor && anchor.ok && anchor.subject?.footprint);
    }, 'anchor restarted and recovered after mid-read wall deletion', 2_000);
  } finally {
    releaseHeldRead();
  }
});
