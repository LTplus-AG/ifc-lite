/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: focusing a clash on a reopened model must still compute contact lines
 * when one or both operands keep their flat mesh in the browser's stored copy,
 * validate both models across async readback and solid computation, avoid letting
 * stale main-thread cache copies override live + stored geometry, and coalesce /
 * bound concurrent OPFS reads across rapid focus changes.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, before, beforeEach, it } from 'node:test';
import type { Clash } from '@ifc-lite/clash';
import { contactClusters } from '@ifc-lite/clash/contact';
import type { MeshData } from '@ifc-lite/geometry';
import { federationRegistry } from '@ifc-lite/renderer';
import { contactLineList } from '@/lib/clash/contact-lines';
import type { ClashIntersectionSolidResult } from '@/lib/clash/intersection-solid';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { emptyPlacementState, importPlacements } from '@/lib/model-placement/state';
import { getOpfsAnalysisBacking, setOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { useViewerStore } from '@/store';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { waitFor } from '@/test/render.js';
import { addStoredModel, disk, editable, firstOpening, installBrowser, MODEL, reopen, restoreBrowser, wall } from '@/test/reopened-model-fixture';
import { turnModel } from '@/test/reopened-model-control';
import { fixtureModel } from '@/test/store-fixture';
import { clashElementCache, clashElementIdentity } from './element-cache';
import { resolveClashElementOnDemand } from './clash-focus-resolve';
import { createClashFocus } from './clash-native-focus';

before(installBrowser);
after(restoreBrowser);
beforeEach(() => {
  discardInstancedShards();
  clashElementCache.current = new Map();
  useViewerStore.setState({
    mutationViews: new Map(),
    mutationVersion: 0,
    clashRawResult: null,
    clashResult: null,
    clashError: null,
    clashErrorKind: null,
    clashSelectedId: null,
    clashContactLines: null,
    clashOverlapBox: null,
    clashSolidStatus: 'none',
    clashSolidMesh: null,
  });
});

/** Wall 1 ([0..1, 0..1, 0..1]) and Wall 2 ([0.5..1.5, 0..1, 0..1]) overlap in flat storage. */
const flatClash: Clash = {
  id: 'clash-flat-1-2',
  rule: 'all',
  status: 'hard',
  severity: 'major',
  a: { model: MODEL, ref: 1, key: `${MODEL}:1`, tag: 'IfcWall' },
  b: { model: MODEL, ref: 2, key: `${MODEL}:2`, tag: 'IfcWall' },
  point: [0.75, 0.5, 0.5],
  bounds: { min: [0.5, 0, 0], max: [1, 1, 1] },
  distance: -0.5,
};

/** Wall 1 (flat [0..1]) and Wall 3 (instanced [0..1], template 0 offset 0) overlap. */
const mixedClash: Clash = {
  id: 'clash-mixed-1-3',
  rule: 'all',
  status: 'hard',
  severity: 'major',
  a: { model: MODEL, ref: 1, key: `${MODEL}:1`, tag: 'IfcWall' },
  b: { model: MODEL, ref: 3, key: `${MODEL}:3:inst:0:0`, tag: 'IfcWall' },
  point: [0.5, 0.5, 0.5],
  bounds: { min: [0, 0, 0], max: [1, 1, 1] },
  distance: -1,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const makeFocus = (extra?: { computeSolid?: (...args: Parameters<typeof import('./intersection-solid').computeClashIntersectionSolid>) => Promise<ClashIntersectionSolidResult> }) =>
  createClashFocus({
    installClashIsolation: () => {},
    installClashGhost: () => {},
    ...extra,
  });

const FAKE_SOLID: ClashIntersectionSolidResult = {
  isSolid: true,
  positions: new Float64Array([0.5, 0, 0, 1, 0, 0, 1, 1, 0]),
  indices: new Uint32Array([0, 1, 2]),
  volumeM3: 0.5,
};

it('#14770 focusing a clash between stored flat elements draws contact lines on a reopened model', async () => {
  await firstOpening();
  const focus = makeFocus();
  assert.equal(focus.focusClash(flatClash), true);
  const firstLines = useViewerStore.getState().clashContactLines;
  assert.ok(firstLines && firstLines.vertices.length >= 6, 'first opening draws contact lines synchronously');
  assert.equal(useViewerStore.getState().clashOverlapBox, null);

  await reopen();
  clashElementCache.current = new Map();
  assert.equal(focus.focusClash(flatClash), true);
  await waitFor(
    () => (useViewerStore.getState().clashContactLines?.vertices.length ?? 0) >= 6,
    'reopened model draws contact lines after reading stored shapes',
  );
  assert.deepEqual(useViewerStore.getState().clashContactLines, firstLines, 'reopened contact lines match first opening');
  assert.equal(useViewerStore.getState().clashOverlapBox, null);
  assert.equal(useViewerStore.getState().models.get(MODEL)?.geometryResult?.meshes.length, 0, 'stored shapes are not retained in memory');
});

it('#14770 focusing a clash between a stored flat element and a live instanced occurrence draws contact lines', async () => {
  await firstOpening();
  const focus = makeFocus();
  assert.equal(focus.focusClash(mixedClash), true);
  const firstLines = useViewerStore.getState().clashContactLines;
  assert.ok(firstLines && firstLines.vertices.length >= 6);

  await reopen();
  clashElementCache.current = new Map();
  assert.equal(focus.focusClash(mixedClash), true);
  await waitFor(
    () => (useViewerStore.getState().clashContactLines?.vertices.length ?? 0) >= 6,
    'mixed flat+instanced clash draws contact lines after reopen',
  );
  assert.deepEqual(useViewerStore.getState().clashContactLines, firstLines);
});

it('#14770 clearing or switching clash focus drops an in-flight stored-shape readback', async () => {
  await firstOpening();
  await reopen();
  clashElementCache.current = new Map();
  const focus = makeFocus();
  assert.equal(focus.focusClash(flatClash), true);
  focus.clearHighlight();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(useViewerStore.getState().clashContactLines, null, 'stale readback must not publish contact lines after clearHighlight');
  assert.equal(useViewerStore.getState().clashSelectedId, null);
});

it('#14787 focusing a clash on a turned reopened model draws the contact lines where a first opening does', async () => {
  const linesOnceTurned = async () => {
    await turnModel(MODEL, Math.PI / 2);
    clashElementCache.current = new Map();
    useViewerStore.setState({ clashContactLines: null });
    assert.equal(makeFocus().focusClash(flatClash), true);
    await waitFor(() => (useViewerStore.getState().clashContactLines?.vertices.length ?? 0) >= 6, 'contact lines of the turned model');
    const lines = useViewerStore.getState().clashContactLines;
    await waitFor(() => useViewerStore.getState().clashSolidStatus !== 'computing', 'the solid is worked out as well');
    assert.equal(useViewerStore.getState().clashErrorKind, null);
    return lines;
  };
  await firstOpening();
  const expected = await linesOnceTurned();
  modelRotationBaker.clear();
  await reopen();
  assert.deepEqual(await linesOnceTurned(), expected);
});

it('#14770 focusing a clash on an unreadable reopened model reports the refusal', async () => {
  await firstOpening();
  const focus = makeFocus();
  // Refuses cleanly instead of hanging in computing.
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  await reopen();
  clashElementCache.current = new Map();
  assert.equal(focus.focusClash(flatClash), true);
  await waitFor(
    () => useViewerStore.getState().clashSolidStatus === 'unavailable' && useViewerStore.getState().clashError !== null,
    'unreadable reopened model refuses clash focus',
  );
  assert.equal(useViewerStore.getState().clashContactLines, null);
  assert.match(useViewerStore.getState().clashError ?? '', /house/);
});

it('#14770 remeshing a resident partner during a deferred OPFS read aborts stale contact lines and solid', async () => {
  await firstOpening();
  await reopen();
  const baseModel = useViewerStore.getState().models.get(MODEL)!;
  const backing = getOpfsAnalysisBacking(baseModel.ifcDataStore!)!;
  const pendingRead = deferred<MeshData[]>();
  setOpfsAnalysisBacking(baseModel.ifcDataStore!, { ...backing, readMeshes: () => pendingRead.promise });

  // Add a second RESIDENT model B with wall 2 overlapping MODEL's stored wall 1.
  federationRegistry.registerModel(MODEL, 7);
  const residentOffset = federationRegistry.registerModel('resident-b', 7);
  const residentRef = 2 + residentOffset;
  const residentModel = {
    ...fixtureModel('resident-b', { idOffset: residentOffset }),
    ifcDataStore: { ...baseModel.ifcDataStore! },
    maxExpressId: 7,
    geometryResult: { ...baseModel.geometryResult!, meshes: [{ ...wall(residentRef, 0.5, [0, 0, 1, 1]) }] },
  };
  useViewerStore.setState(({ models }) => ({ models: new Map(models).set('resident-b', residentModel) }));

  const crossClash: Clash = {
    id: 'clash-stored-a-resident-b',
    rule: 'all',
    status: 'hard',
    severity: 'major',
    a: { model: MODEL, ref: 1, key: `${MODEL}:1`, tag: 'IfcWall' },
    b: { model: 'resident-b', ref: residentRef, key: `resident-b:${residentRef}`, tag: 'IfcWall' },
    point: [0.75, 0.5, 0.5],
    bounds: { min: [0.5, 0, 0], max: [1, 1, 1] },
    distance: -0.5,
  };

  let solidCalls = 0;
  const focus = makeFocus({
    computeSolid: async () => { solidCalls++; return FAKE_SOLID; },
  });
  assert.equal(focus.focusClash(crossClash), true);

  // Remesh resident model B while stored MODEL A's OPFS read is still pending.
  useViewerStore.setState(({ models }) => {
    const next = new Map(models);
    const cur = next.get('resident-b')!;
    next.set('resident-b', {
      ...cur,
      geometryResult: { ...cur.geometryResult!, meshes: [{ ...wall(residentRef, 5, [0, 0, 1, 1]) }] },
    });
    return { models: next };
  });

  pendingRead.resolve([wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1]), wall(5, 20, [1, 0, 0, 1])]);
  await waitFor(
    () => useViewerStore.getState().clashSolidStatus === 'unavailable' && useViewerStore.getState().clashError !== null,
    'remeshed resident partner invalidates deferred OPFS focus',
  );
  assert.equal(useViewerStore.getState().clashContactLines, null, 'stale contact lines must not publish');
  assert.equal(solidCalls, 0, 'solid computation must not start from stale syncB');
  assert.equal(useViewerStore.getState().clashErrorKind, 'stale');
});

it('#14770 editing a model during a deferred solid computation drops the stale solid', async () => {
  await firstOpening();
  const pendingSolid = deferred<ClashIntersectionSolidResult>();
  const focus = makeFocus({ computeSolid: () => pendingSolid.promise });
  assert.equal(focus.focusClash(flatClash), true);
  assert.equal(useViewerStore.getState().clashSolidStatus, 'computing');

  // Shape edit on the model while the solid computation is still in flight.
  const view = editable();
  assert.ok(view.deleteEntity(2));
  useViewerStore.setState((s) => ({ mutationVersion: s.mutationVersion + 1 }));

  pendingSolid.resolve(FAKE_SOLID);
  await waitFor(
    () => useViewerStore.getState().clashSolidStatus === 'unavailable' && useViewerStore.getState().clashError !== null,
    'shape edit during deferred solid drops publication',
  );
  assert.equal(useViewerStore.getState().clashSolidMesh, null, 'stale solid mesh must not publish');
  assert.equal(useViewerStore.getState().clashContactLines, null, 'stale contact lines cleared after shape edit');
  assert.equal(useViewerStore.getState().clashErrorKind, 'stale');
});

it('#14770 populated pair cache does not override an edited live operand paired with a stored partner', async () => {
  await firstOpening();
  await reopen();

  // Populate main-thread cache with the OLD detection copies (Wall 1 at x=0, Wall 2 at x=0.5).
  const oldWall1 = wall(1, 0, [1, 0, 0, 1]);
  const oldWall2 = wall(2, 0.5, [0, 0, 1, 1]);
  clashElementCache.current = new Map([
    [clashElementIdentity(flatClash.a), {
      ...flatClash.a,
      positions: oldWall1.positions.slice(),
      indices: oldWall1.indices.slice(),
      bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    }],
    [clashElementIdentity(flatClash.b), {
      ...flatClash.b,
      positions: oldWall2.positions.slice(),
      indices: oldWall2.indices.slice(),
      bounds: { min: [0.5, 0, 0], max: [1.5, 1, 1] },
    }],
  ]);

  // Edit/remesh Wall 1 into memory at x=0.25 while Wall 2 remains only on OPFS disk.
  const editedWall1 = wall(1, 0.25, [1, 0, 0, 1]);
  useViewerStore.setState(({ models }) => {
    const next = new Map(models);
    const cur = next.get(MODEL)!;
    next.set(MODEL, { ...cur, geometryResult: { ...cur.geometryResult!, meshes: [editedWall1] } });
    return { models: next };
  });

  const expected = contactLineList(contactClusters(
    { id: flatClash.a.key, positions: editedWall1.positions, indices: editedWall1.indices },
    { id: flatClash.b.key, positions: oldWall2.positions, indices: oldWall2.indices },
    { epsilon: Math.max(useViewerStore.getState().clashTolerance, 0.002) },
  ));
  const staleCached = contactLineList(contactClusters(
    { id: flatClash.a.key, positions: oldWall1.positions, indices: oldWall1.indices },
    { id: flatClash.b.key, positions: oldWall2.positions, indices: oldWall2.indices },
    { epsilon: Math.max(useViewerStore.getState().clashTolerance, 0.002) },
  ));
  assert.notDeepEqual(expected, staleCached, 'setup: edited wall 1 changes the contact lines');

  const focus = makeFocus();
  assert.equal(focus.focusClash(flatClash), true);
  await waitFor(
    () => (useViewerStore.getState().clashContactLines?.vertices.length ?? 0) >= 6,
    'live edited wall 1 + stored wall 2 resolves contact lines',
  );
  assert.deepEqual(useViewerStore.getState().clashContactLines?.vertices, expected, 'uses live edited operand + stored partner instead of old cache copies');
});

it('#14770 rapid focus clicks coalesce in-flight reads per model generation and bound concurrency across models', async () => {
  await firstOpening();
  await reopen();
  const baseStore = useViewerStore.getState().models.get(MODEL)!.ifcDataStore!;
  const backing = getOpfsAnalysisBacking(baseStore)!;
  const read1 = deferred<MeshData[]>();
  let model1Reads = 0;
  setOpfsAnalysisBacking(baseStore, {
    ...backing,
    readMeshes: () => {
      model1Reads++;
      return read1.promise;
    },
  });

  const focus = makeFocus();
  assert.equal(focus.focusClash(flatClash), true);
  assert.equal(focus.focusClash(mixedClash), true);
  assert.equal(model1Reads, 1, 'rapid clicks on the same model generation share one in-flight read');

  read1.resolve([wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1]), wall(5, 20, [1, 0, 0, 1])]);
  await waitFor(
    () => (useViewerStore.getState().clashContactLines?.vertices.length ?? 0) >= 6,
    'latest focus publishes after coalesced read resolves',
  );
  assert.equal(useViewerStore.getState().clashSelectedId, mixedClash.id);

  // Bounded concurrency across distinct stored models: superseded queued model B is skipped without reading disk.
  const m1Deferred = deferred<MeshData[]>();
  const m3Deferred = deferred<MeshData[]>();
  let inFlight = 0;
  let maxInFlight = 0;
  let m2Reads = 0;
  let m3Reads = 0;

  const track = <T,>(fn: () => Promise<T>): Promise<T> => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    return fn().finally(() => { inFlight--; });
  };

  setOpfsAnalysisBacking(baseStore, {
    ...backing,
    readMeshes: () => track(() => m1Deferred.promise),
  });
  addStoredModel('m2', [wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1])]);
  addStoredModel('m3', [wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1])]);

  const m2Model = useViewerStore.getState().models.get('m2')!;
  const m3Model = useViewerStore.getState().models.get('m3')!;
  setOpfsAnalysisBacking(m2Model.ifcDataStore!, {
    ...getOpfsAnalysisBacking(m2Model.ifcDataStore!)!,
    readMeshes: () => track(async () => { m2Reads++; return [wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1])]; }),
  });
  setOpfsAnalysisBacking(m3Model.ifcDataStore!, {
    ...getOpfsAnalysisBacking(m3Model.ifcDataStore!)!,
    readMeshes: () => track(() => { m3Reads++; return m3Deferred.promise; }),
  });

  const clashFor = (id: string, modelId: string, offset: number): Clash => ({
    id,
    rule: 'all',
    status: 'hard',
    severity: 'major',
    a: { model: modelId, ref: 1 + offset, key: `${modelId}:${1 + offset}`, tag: 'IfcWall' },
    b: { model: modelId, ref: 2 + offset, key: `${modelId}:${2 + offset}`, tag: 'IfcWall' },
    point: [0.75, 0.5, 0.5],
    bounds: { min: [0.5, 0, 0], max: [1, 1, 1] },
    distance: -0.5,
  });

  assert.equal(focus.focusClash(flatClash), true);
  assert.equal(focus.focusClash(clashFor('clash-m2', 'm2', m2Model.idOffset ?? 0)), true);
  assert.equal(focus.focusClash(clashFor('clash-m3', 'm3', m3Model.idOffset ?? 0)), true);

  assert.equal(maxInFlight, 1, 'only one stored model read runs at a time');
  assert.equal(m2Reads, 0);
  assert.equal(m3Reads, 0);

  m1Deferred.resolve([wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1]), wall(5, 20, [1, 0, 0, 1])]);
  await waitFor(() => m3Reads === 1, 'queued latest focus m3 starts after m1 finishes');
  assert.equal(m2Reads, 0, 'superseded queued model m2 is skipped without reading disk');
  assert.equal(maxInFlight, 1, 'concurrency stayed bounded to 1');

  m3Deferred.resolve([wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1])]);
  await waitFor(
    () => (useViewerStore.getState().clashContactLines?.vertices.length ?? 0) >= 6,
    'm3 publishes contact lines after its read resolves',
  );
  assert.equal(useViewerStore.getState().clashSelectedId, 'clash-m3');

  // Queued model m2 remeshed while waiting behind m1 WITHOUT changing focus: skipped without reading disk.
  const m1Block = deferred<MeshData[]>();
  let m2RemeshReads = 0;
  setOpfsAnalysisBacking(baseStore, { ...backing, readMeshes: () => m1Block.promise });
  setOpfsAnalysisBacking(m2Model.ifcDataStore!, {
    ...getOpfsAnalysisBacking(m2Model.ifcDataStore!)!,
    readMeshes: async () => { m2RemeshReads++; return [wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1])]; },
  });
  assert.equal(focus.focusClash(flatClash), true);
  assert.equal(focus.focusClash(clashFor('clash-m2-remesh', 'm2', m2Model.idOffset ?? 0)), true);
  // Remesh m2 while it waits in the read queue, keeping clash-m2-remesh selected.
  useViewerStore.setState(({ models }) => {
    const next = new Map(models);
    const cur = next.get('m2')!;
    next.set('m2', { ...cur, geometryResult: { ...cur.geometryResult!, meshes: [wall(1 + (cur.idOffset ?? 0), 9, [1, 0, 0, 1])] } });
    return { models: next };
  });
  m1Block.resolve([wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1]), wall(5, 20, [1, 0, 0, 1])]);
  await waitFor(
    () => useViewerStore.getState().clashSolidStatus === 'unavailable' && useViewerStore.getState().clashErrorKind === 'stale',
    'queued model remeshed while waiting rejects without reading disk',
  );
  assert.equal(m2RemeshReads, 0, 'obsolete queued model must not be read from disk');
});

it('#14770 deleting stored A with an unchanged live B keeps the cached pair, while editing B rejects it', async () => {
  await firstOpening();
  await reopen();
  const baseModel = useViewerStore.getState().models.get(MODEL)!;
  const oldWall1 = wall(1, 0, [1, 0, 0, 1]);
  const liveWall3 = resolveClashElementOnDemand(mixedClash.b);
  assert.ok(liveWall3, 'setup: live instanced wall 3 resolves on demand');
  clashElementCache.current = new Map([
    [clashElementIdentity(mixedClash.a), {
      ...mixedClash.a,
      positions: oldWall1.positions.slice(),
      indices: oldWall1.indices.slice(),
      bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    }],
    [clashElementIdentity(mixedClash.b), {
      ...mixedClash.b,
      positions: liveWall3.positions.slice(),
      indices: liveWall3.indices.slice(),
      bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    }],
  ]);

  // Delete stored wall 1 while live instanced wall 3 is unchanged -> cached pair still draws.
  const view = editable();
  assert.ok(view.deleteEntity(1));
  useViewerStore.setState((s) => ({ mutationVersion: s.mutationVersion + 1 }));
  const focus = makeFocus({ computeSolid: async () => FAKE_SOLID });
  assert.equal(focus.focusClash(mixedClash), true);
  assert.ok((useViewerStore.getState().clashContactLines?.vertices.length ?? 0) >= 6, 'deleted stored A + unchanged live B uses cached pair');

  // Now pair deleted stored wall 1 with an EDITED resident partner B -> stale cache is rejected.
  federationRegistry.registerModel(MODEL, 7);
  const residentOffset = federationRegistry.registerModel('resident-edit', 7);
  const residentRef = 2 + residentOffset;
  const oldB = wall(residentRef, 0.5, [0, 0, 1, 1]);
  const editedB = wall(residentRef, 0.75, [0, 0, 1, 1]);
  useViewerStore.setState(({ models }) => ({
    models: new Map(models).set('resident-edit', {
      ...fixtureModel('resident-edit', { idOffset: residentOffset }),
      ifcDataStore: { ...baseModel.ifcDataStore! },
      maxExpressId: 7,
      geometryResult: { ...baseModel.geometryResult!, meshes: [editedB] },
    }),
  }));
  const editedPairClash: Clash = {
    id: 'clash-deleted-a-edited-b',
    rule: 'all',
    status: 'hard',
    severity: 'major',
    a: { model: MODEL, ref: 1, key: `${MODEL}:1`, tag: 'IfcWall' },
    b: { model: 'resident-edit', ref: residentRef, key: `resident-edit:${residentRef}`, tag: 'IfcWall' },
    point: [0.75, 0.5, 0.5],
    bounds: { min: [0.5, 0, 0], max: [1, 1, 1] },
    distance: -0.5,
  };
  clashElementCache.current = new Map([
    [clashElementIdentity(editedPairClash.a), {
      ...editedPairClash.a,
      positions: oldWall1.positions.slice(),
      indices: oldWall1.indices.slice(),
      bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    }],
    [clashElementIdentity(editedPairClash.b), {
      ...editedPairClash.b,
      positions: oldB.positions.slice(),
      indices: oldB.indices.slice(),
      bounds: { min: [0.5, 0, 0], max: [1.5, 1, 1] },
    }],
  ]);
  assert.equal(focus.focusClash(editedPairClash), true);
  await waitFor(() => useViewerStore.getState().clashSolidStatus === 'unavailable', 'edited B rejects stale cached pair when stored A is deleted');
  assert.equal(useViewerStore.getState().clashContactLines, null, 'stale cache copies must not draw when live B was edited');
});

it('#14770 two live GPU occurrences in a turned reopened model still draw contact lines and solid', async () => {
  await firstOpening([[3, 0], [4, 0.5]]);
  await reopen();
  // Turn the reopened model (which still has unrelated stored flat walls 1, 2, 5).
  useViewerStore.setState({
    modelPlacement: importPlacements(emptyPlacementState(), new Map([
      [MODEL, { translation: [0, 0, 0], rotation: { angle: Math.PI / 2, pivot: [0, 0, 0] }, locked: false }],
    ])),
  });
  const instancedClash: Clash = {
    id: 'clash-inst-3-4',
    rule: 'all',
    status: 'hard',
    severity: 'major',
    a: { model: MODEL, ref: 3, key: `${MODEL}:3:inst:0:0`, tag: 'IfcWall' },
    b: { model: MODEL, ref: 4, key: `${MODEL}:4:inst:0:88`, tag: 'IfcWall' },
    point: [0.75, 0.5, 0.5],
    bounds: { min: [0.5, 0, 0], max: [1, 1, 1] },
    distance: -0.5,
  };
  const focus = makeFocus({ computeSolid: async () => FAKE_SOLID });
  assert.equal(focus.focusClash(instancedClash), true);
  assert.ok((useViewerStore.getState().clashContactLines?.vertices.length ?? 0) >= 6, 'live GPU occurrences draw contact lines when turned');
  await waitFor(() => useViewerStore.getState().clashSolidStatus === 'solid', 'solid settles without false stored-shape displacement refusal');
  assert.equal(useViewerStore.getState().clashError, null);
  assert.ok(useViewerStore.getState().clashSolidMesh);

  // Turning AGAIN while a deferred solid is in flight still triggers the frame-change guard.
  const pendingSolid = deferred<ClashIntersectionSolidResult>();
  const guardedFocus = makeFocus({ computeSolid: () => pendingSolid.promise });
  assert.equal(guardedFocus.focusClash(instancedClash), true);
  useViewerStore.setState({
    modelPlacement: importPlacements(emptyPlacementState(), new Map([
      [MODEL, { translation: [0, 0, 0], rotation: { angle: Math.PI, pivot: [0, 0, 0] }, locked: false }],
    ])),
  });
  pendingSolid.resolve(FAKE_SOLID);
  await waitFor(
    () => useViewerStore.getState().clashSolidStatus === 'unavailable' && useViewerStore.getState().clashErrorKind === 'stale',
    'frame change during deferred solid still drops stale solid for live GPU occurrences',
  );
  assert.equal(useViewerStore.getState().clashSolidMesh, null);
});

it('#14770 unrelated model updates during deferred read and solid do not interrupt an unchanged clash pair', async () => {
  await firstOpening();
  await reopen();
  const baseStore = useViewerStore.getState().models.get(MODEL)!.ifcDataStore!;
  const backing = getOpfsAnalysisBacking(baseStore)!;
  const pendingRead = deferred<MeshData[]>();
  setOpfsAnalysisBacking(baseStore, { ...backing, readMeshes: () => pendingRead.promise });

  // Add an unrelated model C whose updates bump shared store counters while MODEL is focused.
  addStoredModel('unrelated-c', [wall(1, 50, [1, 1, 0, 1])]);
  const unrelatedStore = useViewerStore.getState().models.get('unrelated-c')!.ifcDataStore!;
  // Seed MODEL with an initial level-offset entry so we also verify that rebuilding
  // MODEL's entry object with identical offsets (as useLevelDisplayEffect does when C changes)
  // does not falsely invalidate focus.
  useViewerStore.setState({
    appliedEntityLevelOffsets: new Map([
      [MODEL, { store: baseStore, offsets: new Map([[3, 2]]), geometryRefs: new Map() }],
    ]),
  });

  const pendingSolid = deferred<ClashIntersectionSolidResult>();
  const focus = makeFocus({ computeSolid: () => pendingSolid.promise });
  assert.equal(focus.focusClash(mixedClash), true);

  // Unrelated model C bumps geometryContentVersion and rebuilds appliedEntityLevelOffsets
  // (fresh entry object for MODEL with identical offsets + new entry for unrelated-c) while read is pending.
  useViewerStore.setState((s) => ({
    geometryContentVersion: s.geometryContentVersion + 1,
    appliedEntityLevelOffsets: new Map([
      [MODEL, { store: baseStore, offsets: new Map([[3, 2]]), geometryRefs: new Map() }],
      ['unrelated-c', { store: unrelatedStore, offsets: new Map([[1, 3]]), geometryRefs: new Map() }],
    ]),
  }));

  pendingRead.resolve([wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1]), wall(5, 20, [1, 0, 0, 1])]);
  await waitFor(
    () => (useViewerStore.getState().clashContactLines?.vertices.length ?? 0) >= 6,
    'unrelated model update during OPFS read must not block contact lines',
  );

  // Another unrelated model C update (and fresh equal-offset entry for MODEL) while solid computation is pending.
  useViewerStore.setState((s) => ({
    geometryContentVersion: s.geometryContentVersion + 1,
    appliedEntityLevelOffsets: new Map([
      [MODEL, { store: baseStore, offsets: new Map([[3, 2]]), geometryRefs: new Map() }],
      ['unrelated-c', { store: unrelatedStore, offsets: new Map([[1, 6]]), geometryRefs: new Map() }],
    ]),
  }));

  pendingSolid.resolve(FAKE_SOLID);
  await waitFor(
    () => useViewerStore.getState().clashSolidStatus === 'solid',
    'unrelated model update during deferred solid must not drop solid publication',
  );
  assert.equal(useViewerStore.getState().clashError, null);
  assert.ok(useViewerStore.getState().clashSolidMesh);
  useViewerStore.setState({ appliedEntityLevelOffsets: new Map() });
});
