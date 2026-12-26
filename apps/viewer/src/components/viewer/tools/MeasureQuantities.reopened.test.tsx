/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14770: triangulated mesh areas in selection quantities on a model reopened
 * from the browser's stored copy (OPFS). Flat meshes stay in OPFS on reopen, so
 * they must be read on demand only when a non-resident flat element is selected,
 * cached as per-entity areas without retaining MeshData[], and handle re-meshed,
 * deleted, rotated, aligned/rescaled, loading, and unreadable cases honestly.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, it } from 'node:test';
import { act } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import { seedSharedMeshedIds } from '@/lib/object-count';
import { storedSceneDrawn } from '@/lib/geometry-backing/stored-scene-read';
import { emptyPlacementState, importPlacements } from '@/lib/model-placement/state';
import { getOpfsAnalysisBacking, setOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { useViewerStore } from '@/store';
import { entityRefToString, type EntityRef } from '@/store/types';
import { discardInstancedShards } from '@/store/instancedShardQueue';
import { cleanup, render, waitFor } from '@/test/render.js';
import {
  addStoredModel,
  disk,
  editable,
  firstOpening,
  installBrowser,
  MODEL,
  OCCURRENCES,
  reopen,
  restoreBrowser,
  wall,
} from '@/test/reopened-model-fixture';
import { MeasureQuantities } from './MeasureQuantities';
import { useSelectionQuantitySummary } from './measure-modes/use-selection-quantity-summary';

before(installBrowser);
after(restoreBrowser);
beforeEach(() => {
  discardInstancedShards();
  useViewerStore.setState({
    selectedEntity: null,
    selectedEntitiesSet: new Set(),
    mutationViews: new Map(),
    mutationVersion: 0,
    modelPlacement: emptyPlacementState(),
  });
});
afterEach(() => { cleanup(); });

const select = (...refs: EntityRef[]) => act(() => {
  if (refs.length === 0) {
    useViewerStore.setState({ selectedEntity: null, selectedEntitiesSet: new Set() });
  } else if (refs.length === 1) {
    useViewerStore.setState({ selectedEntity: refs[0], selectedEntitiesSet: new Set() });
  } else {
    useViewerStore.setState({
      selectedEntity: refs[0],
      selectedEntitiesSet: new Set(refs.map(entityRefToString)),
    });
  }
});

/** Wrap the model's OPFS analysis backing `readMeshes` to count reads (and optionally defer or fail). */
function spyReadMeshes(modelId = MODEL, intercept?: (orig: () => Promise<MeshData[]>) => Promise<MeshData[]>): { count: () => number } {
  const store = useViewerStore.getState().models.get(modelId)?.ifcDataStore;
  assert.ok(store, `model ${modelId} has ifcDataStore`);
  const backing = getOpfsAnalysisBacking(store);
  assert.ok(backing, `model ${modelId} has OPFS analysis backing`);
  const orig = backing.readMeshes.bind(backing);
  let reads = 0;
  setOpfsAnalysisBacking(store, {
    ...backing,
    readMeshes: () => {
      reads += 1;
      return intercept ? intercept(orig) : orig();
    },
  });
  return { count: () => reads };
}

/** A 2x1x1 wall mesh whose total surface area is 10 m² (2*(2*1 + 2*1 + 1*1)). */
function wideWall(expressId: number): MeshData {
  const base = wall(expressId, 0, [1, 0, 0, 1]);
  const positions = new Float32Array(base.positions);
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] *= 2;
  }
  return { ...base, positions };
}

let latest: ReturnType<typeof useSelectionQuantitySummary> | null = null;
function Probe() {
  latest = useSelectionQuantitySummary();
  return <MeasureQuantities />;
}

it('#14770 reopened model computes the same mesh areas as first opening, lazily and cached per store', async () => {
  await firstOpening();
  select({ modelId: MODEL, expressId: 1 });
  let root = render(<Probe />);
  assert.equal(latest?.summary?.meshArea.total, 6);
  assert.equal(latest?.summary?.meshArea.withMesh, 1);
  assert.equal(latest?.summary?.meshArea.withoutMesh, 0);
  select(
    { modelId: MODEL, expressId: 1 },
    { modelId: MODEL, expressId: 2 },
    { modelId: MODEL, expressId: 5 },
  );
  assert.equal(latest?.summary?.meshArea.total, 18);
  assert.equal(latest?.summary?.meshArea.withMesh, 3);
  cleanup();

  await reopen();
  select();
  const spy = spyReadMeshes();
  root = render(<Probe />);
  assert.equal(spy.count(), 0, 'no OPFS read at reopen or with empty selection');

  // Selecting an instanced-only wall (Wall 3) must not read OPFS flat meshes and matches first opening.
  select({ modelId: MODEL, expressId: 3 });
  assert.equal(spy.count(), 0, 'instanced-only selection triggers no OPFS read');
  assert.equal(latest?.summary?.meshArea.withMesh, 0);
  assert.equal(latest?.summary?.meshArea.withoutMesh, 1);

  // Selecting flat Wall 1 reads OPFS once and reports 6 m².
  select({ modelId: MODEL, expressId: 1 });
  await waitFor(() => latest?.summary?.meshArea.withMesh === 1, 'stored flat mesh area resolves', 2500);
  assert.equal(spy.count(), 1, 'OPFS read ran once');
  assert.equal(latest?.summary?.meshArea.total, 6);
  assert.equal(latest?.summary?.meshArea.withoutMesh, 0);
  assert.match(root.textContent ?? '', /6\s*m²/);

  // Selecting Wall 2 hits the per-store area cache synchronously without re-reading OPFS.
  select({ modelId: MODEL, expressId: 2 });
  assert.equal(spy.count(), 1, 'cached areas reused without second OPFS read');
  assert.equal(latest?.summary?.meshArea.total, 6);
  assert.equal(latest?.summary?.meshArea.withMesh, 1);

  // Multi-selection of flat walls matches first opening; mixed flat + instanced shows partial count.
  select(
    { modelId: MODEL, expressId: 1 },
    { modelId: MODEL, expressId: 2 },
    { modelId: MODEL, expressId: 5 },
  );
  assert.equal(latest?.summary?.meshArea.total, 18);
  assert.equal(latest?.summary?.meshArea.withMesh, 3);
  assert.equal(latest?.summary?.meshArea.withoutMesh, 0);

  select({ modelId: MODEL, expressId: 1 }, { modelId: MODEL, expressId: 3 });
  assert.equal(latest?.summary?.meshArea.total, 6);
  assert.equal(latest?.summary?.meshArea.withMesh, 1);
  assert.equal(latest?.summary?.meshArea.withoutMesh, 1);
  assert.match(root.textContent ?? '', /1\/2/);
  assert.equal(spy.count(), 1);
});

it('#14770 resident re-meshed elements override stored area and avoid reading OPFS when selected alone', async () => {
  await firstOpening();
  await reopen();
  const spy = spyReadMeshes();
  useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[1, [wideWall(1)]]]), undefined, 'own');

  select({ modelId: MODEL, expressId: 1 });
  render(<Probe />);
  assert.equal(spy.count(), 0, 'resident-only selection never reads OPFS');
  assert.equal(latest?.summary?.meshArea.total, 10);
  assert.equal(latest?.summary?.meshArea.withMesh, 1);

  // Adding stored Wall 2 reads OPFS for Wall 2 (6 m²) while keeping resident Wall 1 (10 m²).
  select({ modelId: MODEL, expressId: 1 }, { modelId: MODEL, expressId: 2 });
  await waitFor(() => latest?.summary?.meshArea.withMesh === 2, 'stored sibling resolves beside resident', 2500);
  assert.equal(spy.count(), 1);
  assert.equal(latest?.summary?.meshArea.total, 16);
  assert.equal(latest?.summary?.meshArea.withoutMesh, 0);
});

it('#14770 deleted stored elements report no mesh area and restore on undo', async () => {
  await firstOpening();
  await reopen();
  const spy = spyReadMeshes();
  const view = editable();
  assert.ok(view.deleteEntity(1));
  useViewerStore.setState({ mutationVersion: 1 });

  select({ modelId: MODEL, expressId: 1 });
  render(<Probe />);
  assert.equal(spy.count(), 0, 'deleted stored element does not trigger OPFS read');
  assert.equal(latest?.summary?.meshArea.withMesh, 0);
  assert.equal(latest?.summary?.meshArea.withoutMesh, 1);

  act(() => {
    assert.ok(view.restoreFromTombstone(1));
    useViewerStore.setState({ mutationVersion: 2 });
  });
  await waitFor(() => latest?.summary?.meshArea.withMesh === 1, 'restored element reads stored area', 2500);
  assert.equal(latest?.summary?.meshArea.total, 6);
  assert.equal(spy.count(), 1);
});

it('#14770 loading state shows running and never renders 0 m² before stored readback settles', async () => {
  await firstOpening();
  await reopen();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  spyReadMeshes(MODEL, async (orig) => {
    await gate;
    return orig();
  });

  select({ modelId: MODEL, expressId: 1 });
  const root = render(<Probe />);
  assert.equal(latest?.summary?.meshArea.withMesh, 0);
  assert.equal(latest?.summary?.meshArea.withoutMesh, 0, 'loading element is not miscounted as withoutMesh');
  assert.ok(root.querySelector('[data-status="running"]'), 'shows running status while reading stored meshes');
  assert.doesNotMatch(root.textContent ?? '', /\b0\s*m²/, 'never reports 0 m² while loading');
  assert.doesNotMatch(root.textContent ?? '', /no triangulated mesh to measure/);

  release();
  await waitFor(() => latest?.summary?.meshArea.withMesh === 1, 'area appears once readback finishes', 2500);
  assert.equal(latest?.summary?.meshArea.total, 6);
  assert.match(root.textContent ?? '', /6\s*m²/);
});

it('#14770 unreadable stored copy never reports 0 m² and surfaces an honest incomplete notice', async () => {
  await firstOpening();
  disk.files.set('cpu.bin', new ArrayBuffer(64));
  await reopen();

  select({ modelId: MODEL, expressId: 1 });
  const root = render(<Probe />);
  await waitFor(
    () => !root.querySelector('[data-status="running"]') && /“house” could not be read/.test(root.textContent ?? ''),
    'unreadable stored copy surfaces error notice',
    2500,
  );
  assert.equal(latest?.summary?.meshArea.withMesh, 0);
  assert.equal(latest?.summary?.meshArea.withoutMesh, 0, 'unreadable copy is not misreported as instanced-only');
  assert.ok(root.querySelector('[data-status="partial"]'), 'coverage is partial');
  assert.doesNotMatch(root.textContent ?? '', /\b0\s*m²/, 'never reports 0 m² on failure');
  assert.doesNotMatch(root.textContent ?? '', /no triangulated mesh to measure/);

  // Mixed federation: one readable reopened model + one unreadable reopened model.
  cleanup();
  await firstOpening();
  await reopen();
  addStoredModel('annex', null, true);
  select({ modelId: MODEL, expressId: 1 }, { modelId: 'annex', expressId: 1 });
  const mixed = render(<Probe />);
  await waitFor(
    () => latest?.summary?.meshArea.withMesh === 1 && /“annex” could not be read/.test(mixed.textContent ?? ''),
    'mixed federation keeps readable area and flags unreadable sibling',
    2500,
  );
  assert.equal(latest?.summary?.meshArea.total, 6);
  assert.match(mixed.textContent ?? '', /1\/2/, 'partial coverage count shown when sibling failed');
});

it('#14770 rigid rotation preserves stored mesh area while federation alignment rescaling withholds stored area only', async () => {
  await firstOpening();
  await reopen();
  useViewerStore.setState({
    modelPlacement: importPlacements(emptyPlacementState(), new Map([
      [MODEL, { translation: [5, 0, 0], rotation: { angle: Math.PI / 2, pivot: [0, 0, 0] }, locked: false }],
    ])),
  });

  select({ modelId: MODEL, expressId: 1 });
  render(<Probe />);
  await waitFor(() => latest?.summary?.meshArea.withMesh === 1, 'rotated model still reports invariant stored area', 2500);
  assert.equal(latest?.summary?.meshArea.total, 6);
  cleanup();

  // Federation alignment ('same-crs' / 'reprojected') scales resident geometry in place without updating OPFS.
  await reopen();
  const spy = spyReadMeshes();
  const current = useViewerStore.getState().models.get(MODEL)!;
  useViewerStore.setState(({ models }) => ({
    models: new Map(models).set(MODEL, { ...current, federationAlignmentStatus: 'same-crs' }),
  }));
  // Re-mesh Wall 2 into resident memory (alignment re-bakes resident positions).
  useViewerStore.getState().replaceEntityMeshes(MODEL, new Map([[2, [wideWall(2)]]]), undefined, 'own');

  select({ modelId: MODEL, expressId: 1 });
  const rescaledRoot = render(<Probe />);
  assert.equal(spy.count(), 0, 'rescaled model does not read stale pre-alignment OPFS copy');
  assert.equal(latest?.summary?.meshArea.withMesh, 0);
  assert.doesNotMatch(rescaledRoot.textContent ?? '', /\b0\s*m²/);
  assert.ok(rescaledRoot.querySelector('[data-status="partial"]'));

  select({ modelId: MODEL, expressId: 2 });
  assert.equal(latest?.summary?.meshArea.withMesh, 1, 'resident mesh on aligned model is still measured');
  assert.equal(latest?.summary?.meshArea.total, 10);
});

it('#14770 federated reopened model with non-zero idOffset resolves stored mesh areas', async () => {
  await firstOpening();
  await reopen();
  addStoredModel('annex', [wall(1, 0, [1, 0, 0, 1])], true);
  assert.ok((useViewerStore.getState().models.get('annex')?.idOffset ?? 0) > 0, 'annex has non-zero idOffset');

  select({ modelId: 'annex', expressId: 1 });
  const root = render(<Probe />);
  await waitFor(() => latest?.summary?.meshArea.withMesh === 1, 'federated reopened model resolves stored area', 2500);
  assert.equal(latest?.summary?.meshArea.total, 6);
  assert.match(root.textContent ?? '', /6\s*m²/);
});

it('#14770 rapid selection changes deduplicate in-flight OPFS reads and ignore stale completions', async () => {
  await firstOpening();
  await reopen();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const spy = spyReadMeshes(MODEL, async (orig) => {
    await gate;
    return orig();
  });

  select({ modelId: MODEL, expressId: 1 });
  const root = render(<Probe />);
  assert.equal(spy.count(), 1);
  assert.ok(root.querySelector('[data-status="running"]'));

  // Switch to another stored wall in the same model while readback is still in flight.
  select({ modelId: MODEL, expressId: 2 });
  assert.equal(spy.count(), 1, 'in-flight read for same store is deduplicated');

  release();
  await waitFor(() => latest?.summary?.meshArea.withMesh === 1, 'deduplicated read settles for latest selection', 2500);
  assert.equal(latest?.summary?.meshArea.total, 6);
  assert.equal(spy.count(), 1);
});

it('#14770 seeded snapshot with missing OPFS backing reports unreadable instead of 0 m²', async () => {
  await firstOpening();
  await reopen();
  const current = useViewerStore.getState().models.get(MODEL)!;
  const orphanedStore = { ...current.ifcDataStore! };
  const orphanedGeometry = { ...current.geometryResult!, meshes: [] };
  seedSharedMeshedIds(orphanedGeometry, new Set([1]));
  useViewerStore.setState(({ models }) => ({
    models: new Map(models).set(MODEL, {
      ...current,
      ifcDataStore: orphanedStore,
      geometryResult: orphanedGeometry,
    }),
  }));

  select({ modelId: MODEL, expressId: 1 });
  const root = render(<Probe />);
  await waitFor(
    () => !root.querySelector('[data-status="running"]') && /“house” could not be read/.test(root.textContent ?? ''),
    'missing backing reports unreadable',
    2500,
  );
  assert.equal(latest?.summary?.meshArea.withMesh, 0);
  assert.equal(latest?.summary?.meshArea.withoutMesh, 0);
  assert.doesNotMatch(root.textContent ?? '', /\b0\s*m²/);
});

it('#14770/#14752 selection mesh areas show loading during storedSceneRead and resolve after publish', async () => {
  await firstOpening();
  await reopen();
  const reopenedModel = useViewerStore.getState().models.get(MODEL)!;

  useViewerStore.setState({
    models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
    ifcDataStore: null,
    geometryResult: null,
  });
  const endRead = storedSceneDrawn({ id: MODEL, name: MODEL });
  try {
    select({ modelId: MODEL, expressId: 1 });
    const root = render(<Probe />);
    assert.equal(latest?.summary?.meshAreaLoading, 1);
    assert.equal(latest?.summary?.meshArea.withoutMesh, 0);
    assert.ok(root.querySelector('[data-status="running"]'));

    act(() => {
      useViewerStore.setState({
        models: new Map([[MODEL, reopenedModel]]),
        ifcDataStore: reopenedModel.ifcDataStore,
        geometryResult: reopenedModel.geometryResult,
      });
      endRead(true);
    });

    await waitFor(() => latest?.summary?.meshArea.withMesh === 1, 'mesh area resolves after storedSceneRead publishes', 2500);
    assert.equal(latest?.summary?.meshArea.total, 6);
    assert.match(root.textContent ?? '', /6\s*m²/);
  } finally {
    endRead(true);
  }
});

it('#14770/#14752 selection mesh areas clear loading cleanly when storedSceneRead is withdrawn', async () => {
  await firstOpening();
  await reopen();
  const reopenedModel = useViewerStore.getState().models.get(MODEL)!;

  useViewerStore.setState({
    models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
    ifcDataStore: null,
    geometryResult: null,
  });
  const endRead = storedSceneDrawn({ id: MODEL, name: MODEL });
  try {
    select({ modelId: MODEL, expressId: 1 });
    const root = render(<Probe />);
    assert.equal(latest?.summary?.meshAreaLoading, 1);
    assert.ok(root.querySelector('[data-status="running"]'));

    act(() => { endRead(false); });
    await waitFor(() => !root.querySelector('[data-status="running"]'), 'loading clears when storedSceneRead is withdrawn', 1000);
    assert.equal(latest?.summary?.meshAreaLoading, 0);
    assert.equal(latest?.summary?.meshArea.withMesh, 0);
    assert.doesNotMatch(root.textContent ?? '', /\b0\s*m²/);
  } finally {
    endRead(false);
  }
});

it('#14770 transient OPFS read failure does not loop on the same selection and retries cleanly on reselection', async () => {
  await firstOpening();
  await reopen();
  let attempt = 0;
  const spy = spyReadMeshes(MODEL, async (orig) => {
    attempt += 1;
    if (attempt === 1) throw new Error('transient OPFS lock failure');
    return orig();
  });

  select({ modelId: MODEL, expressId: 1 });
  const root = render(<Probe />);
  await waitFor(
    () => !root.querySelector('[data-status="running"]') && /“house” could not be read/.test(root.textContent ?? ''),
    'transient failure reports unreadable',
    2500,
  );
  assert.equal(spy.count(), 1, 'failed once without retrying on the same selection');
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(spy.count(), 1, 'no retry loop while selection stays unchanged');

  // Reselecting creates a new request and retries cleanly without a backing-lifetime error cache.
  select({ modelId: MODEL, expressId: 2 });
  await waitFor(() => latest?.summary?.meshArea.withMesh === 1, 'reselection retries and resolves', 2500);
  assert.equal(spy.count(), 2, 'single retry on reselection');
  assert.equal(latest?.summary?.meshArea.total, 6);
  assert.match(root.textContent ?? '', /6\s*m²/);
});

it('#14770 late settlement from a superseded backing never overwrites newer success, clears newer error, or forces reread', async () => {
  // 1. Backing B succeeds while backing A is still in flight; late A resolve must leave B intact without reread.
  await firstOpening();
  await reopen();
  const store1 = useViewerStore.getState().models.get(MODEL)!.ifcDataStore!;
  const orig1 = getOpfsAnalysisBacking(store1)!;
  let resolveA1!: (meshes: MeshData[]) => void;
  let readsA1 = 0;
  setOpfsAnalysisBacking(store1, {
    ...orig1,
    readMeshes: () => {
      readsA1 += 1;
      return new Promise<MeshData[]>((resolve) => { resolveA1 = resolve; });
    },
  });

  select({ modelId: MODEL, expressId: 1 });
  render(<Probe />);
  await waitFor(() => readsA1 === 1, 'backing A read started', 1500);
  assert.equal(latest?.summary?.meshAreaLoading, 1);

  let readsB1 = 0;
  setOpfsAnalysisBacking(store1, {
    ...orig1,
    readMeshes: async () => {
      readsB1 += 1;
      return [wideWall(1), wideWall(2), wideWall(5)];
    },
  });
  select({ modelId: MODEL, expressId: 2 });
  await waitFor(() => latest?.summary?.meshArea.total === 10, 'backing B resolves with 10 m²', 2500);
  assert.equal(readsB1, 1);

  // Late A resolves with stale 6 m² meshes: must not overwrite B's 10 m² cache or trigger reread.
  await act(async () => {
    resolveA1([wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1]), wall(5, 20, [1, 0, 0, 1])]);
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
  assert.equal(latest?.summary?.meshArea.total, 10, 'late A did not overwrite B cached areas');
  assert.equal(readsB1, 1, 'late A did not trigger a reread of B');
  select({ modelId: MODEL, expressId: 1 });
  assert.equal(latest?.summary?.meshArea.total, 10, 'reselecting Wall 1 still serves B cached areas');
  assert.equal(readsB1, 1, 'still no reread of B');
  cleanup();

  // 2. Backing B fails while backing A is still in flight; late A resolve must not clear B's error or seed stale cache.
  await firstOpening();
  await reopen();
  const store2 = useViewerStore.getState().models.get(MODEL)!.ifcDataStore!;
  const orig2 = getOpfsAnalysisBacking(store2)!;
  let resolveA2!: (meshes: MeshData[]) => void;
  let readsA2 = 0;
  setOpfsAnalysisBacking(store2, {
    ...orig2,
    readMeshes: () => {
      readsA2 += 1;
      return new Promise<MeshData[]>((resolve) => { resolveA2 = resolve; });
    },
  });

  select({ modelId: MODEL, expressId: 1 });
  const root2 = render(<Probe />);
  await waitFor(() => readsA2 === 1, 'second backing A read started', 1500);

  let readsB2 = 0;
  setOpfsAnalysisBacking(store2, {
    ...orig2,
    readMeshes: async () => {
      readsB2 += 1;
      throw new Error('backing B unreadable');
    },
  });
  select({ modelId: MODEL, expressId: 2 });
  await waitFor(
    () => !root2.querySelector('[data-status="running"]') && /“house” could not be read/.test(root2.textContent ?? ''),
    'backing B reports unreadable',
    2500,
  );
  assert.equal(readsB2, 1);

  await act(async () => {
    resolveA2([wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1]), wall(5, 20, [1, 0, 0, 1])]);
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
  assert.match(root2.textContent ?? '', /“house” could not be read/, 'late A did not clear B error');
  assert.equal(latest?.summary?.meshArea.withMesh, 0, 'late A did not seed stale areas under B');
  assert.equal(readsB2, 1, 'late A did not trigger a reread of B');
});

/** Merge two dedicated meshes into a single colour-merged mesh carrying per-vertex entityIds. */
function colourMergedMesh(primary: MeshData, secondary: MeshData): MeshData {
  const vA = primary.positions.length / 3;
  const vB = secondary.positions.length / 3;
  const positions = new Float32Array(primary.positions.length + secondary.positions.length);
  positions.set(primary.positions, 0);
  positions.set(secondary.positions, primary.positions.length);
  const normals = new Float32Array(primary.normals.length + secondary.normals.length);
  normals.set(primary.normals, 0);
  normals.set(secondary.normals, primary.normals.length);
  const indices = new Uint32Array(primary.indices.length + secondary.indices.length);
  indices.set(primary.indices, 0);
  for (let i = 0; i < secondary.indices.length; i++) indices[primary.indices.length + i] = secondary.indices[i] + vA;
  const entityIds = new Uint32Array(vA + vB);
  entityIds.fill(primary.expressId, 0, vA);
  entityIds.fill(secondary.expressId, vA, vA + vB);
  return { ...primary, positions, normals, indices, entityIds };
}

it('#14770 colour-merged meshes attribute triangulated surface area per entity owner for both resident and stored shapes', async () => {
  const merged = colourMergedMesh(wall(1, 0, [1, 0, 0, 1]), wideWall(2));

  // 1. Resident colour-merged mesh: primary Wall 1 = 6 m², secondary Wall 2 = 10 m², together = 16 m².
  await firstOpening();
  const current = useViewerStore.getState().models.get(MODEL)!;
  useViewerStore.setState({
    models: new Map([[MODEL, { ...current, geometryResult: { ...current.geometryResult!, meshes: [merged] } }]]),
  });

  select({ modelId: MODEL, expressId: 1 });
  render(<Probe />);
  assert.equal(latest?.summary?.meshArea.withMesh, 1);
  assert.equal(latest?.summary?.meshArea.total, 6, 'primary owner gets only its own triangles');

  select({ modelId: MODEL, expressId: 2 });
  assert.equal(latest?.summary?.meshArea.withMesh, 1, 'secondary owner is resolved from resident colour-merged mesh');
  assert.equal(latest?.summary?.meshArea.total, 10, 'secondary owner gets its own 10 m²');

  select({ modelId: MODEL, expressId: 1 }, { modelId: MODEL, expressId: 2 });
  assert.equal(latest?.summary?.meshArea.withMesh, 2);
  assert.equal(latest?.summary?.meshArea.total, 16);
  cleanup();

  // 2. Stored OPFS colour-merged mesh: lazy readback partitions areas per entityIds owner too.
  await firstOpening();
  await reopen();
  const storedModel = useViewerStore.getState().models.get(MODEL)!;
  const origBacking = getOpfsAnalysisBacking(storedModel.ifcDataStore!)!;
  let storedReads = 0;
  setOpfsAnalysisBacking(storedModel.ifcDataStore!, {
    ...origBacking,
    flatEvidence: [{ expressId: 1 }, { expressId: 5 }],
    readMeshes: async () => {
      storedReads += 1;
      return [merged, wall(5, 20, [1, 0, 0, 1])];
    },
  });

  // Instanced-only Wall 3 still triggers zero OPFS reads.
  select({ modelId: MODEL, expressId: 3 });
  render(<Probe />);
  assert.equal(storedReads, 0, 'instanced-only Wall 3 still triggers no OPFS read');

  select({ modelId: MODEL, expressId: 2 });
  await waitFor(() => latest?.summary?.meshArea.withMesh === 1, 'stored secondary owner area resolves', 2500);
  assert.equal(storedReads, 1);
  assert.equal(latest?.summary?.meshArea.total, 10, 'stored secondary owner gets its own 10 m²');

  select({ modelId: MODEL, expressId: 1 });
  assert.equal(latest?.summary?.meshArea.withMesh, 1);
  assert.equal(latest?.summary?.meshArea.total, 6, 'stored primary owner gets its own 6 m² from cache');
  assert.equal(storedReads, 1);
});

it('#14770/#14752 unrelated model B storedSceneRead does not mark incomplete target model A as loading', async () => {
  await firstOpening();
  await reopen();
  const reopenedModel = useViewerStore.getState().models.get(MODEL)!;
  useViewerStore.setState({
    models: new Map([[MODEL, { ...reopenedModel, ifcDataStore: null, geometryResult: null }]]),
    ifcDataStore: null,
    geometryResult: null,
  });

  const endOtherRead = storedSceneDrawn({ id: 'unrelated-model-b', name: 'Other' });
  try {
    select({ modelId: MODEL, expressId: 1 });
    const root = render(<Probe />);
    assert.equal(latest?.summary?.meshAreaLoading, 0, 'unrelated model B pending read must not mark model A loading');
    assert.equal(root.querySelector('[data-status="running"]'), null);
  } finally {
    endOtherRead(true);
  }
});

it('#14770 reopened secondary owner of a colour-merged flat mesh keeps its flat area even when it also has an instanced part', async () => {
  // Wall 4 has an instanced occurrence ([4, 6]) AND is a secondary owner in a colour-merged flat mesh [1+4].
  await firstOpening(OCCURRENCES, [colourMergedMesh(wall(1, 0, [1, 0, 0, 1]), wideWall(4))]);
  await reopen();
  const spy = spyReadMeshes(MODEL);

  // Instanced-only Wall 3 still triggers zero OPFS reads.
  select({ modelId: MODEL, expressId: 3 });
  render(<Probe />);
  assert.equal(spy.count(), 0, 'instanced-only Wall 3 triggers no OPFS read');
  assert.equal(latest?.summary?.meshArea.withMesh, 0);

  // Selecting Wall 4 must read OPFS and report its 10 m² flat triangles despite also having an instanced part.
  select({ modelId: MODEL, expressId: 4 });
  await waitFor(() => latest?.summary?.meshArea.withMesh === 1, 'secondary flat owner with instanced part resolves flat area', 500);
  assert.equal(spy.count(), 1, 'Wall 4 triggered one OPFS read');
  assert.equal(latest?.summary?.meshArea.total, 10, 'Wall 4 gets its 10 m² flat triangles from colour-merged mesh');
  cleanup();

  // Even on an older/incomplete OPFS cache without sharedFlatOwners, selecting mixed Wall 4 FIRST still resolves its 10 m² flat area.
  await firstOpening();
  await reopen();
  const storedModel = useViewerStore.getState().models.get(MODEL)!;
  const origBacking = getOpfsAnalysisBacking(storedModel.ifcDataStore!)!;
  let legacyReads = 0;
  setOpfsAnalysisBacking(storedModel.ifcDataStore!, {
    coordinateInfo: origBacking.coordinateInfo,
    flatEvidence: [{ expressId: 1 }, { expressId: 5 }],
    readMeshes: async () => {
      legacyReads += 1;
      return [colourMergedMesh(wall(1, 0, [1, 0, 0, 1]), wideWall(4)), wall(5, 20, [1, 0, 0, 1])];
    },
  });

  select({ modelId: MODEL, expressId: 4 });
  render(<Probe />);
  await waitFor(() => latest?.summary?.meshArea.withMesh === 1, 'mixed Wall 4 selected FIRST on older incomplete backing resolves flat area', 1000);
  assert.equal(legacyReads, 1);
  assert.equal(latest?.summary?.meshArea.total, 10);
  cleanup();

  // Selecting Wall 4 under a complete backing with empty targets (0 reads), then replacing with a backing that lists Wall 4, re-plans and loads it.
  await firstOpening();
  await reopen();
  const storeEmpty = useViewerStore.getState().models.get(MODEL)!.ifcDataStore!;
  const origEmpty = getOpfsAnalysisBacking(storeEmpty)!;
  let emptyReads = 0;
  setOpfsAnalysisBacking(storeEmpty, {
    coordinateInfo: origEmpty.coordinateInfo,
    flatEvidence: [],
    sharedFlatOwners: [],
    readMeshes: async () => {
      emptyReads += 1;
      return [];
    },
  });

  select({ modelId: MODEL, expressId: 4 });
  render(<Probe />);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(emptyReads, 0, 'empty complete backing has empty targets and triggers 0 reads');
  assert.equal(latest?.summary?.meshArea.withMesh, 0);

  let replacedReads = 0;
  setOpfsAnalysisBacking(storeEmpty, {
    coordinateInfo: origEmpty.coordinateInfo,
    flatEvidence: [{ expressId: 1 }, { expressId: 5 }],
    sharedFlatOwners: [4],
    readMeshes: async () => {
      replacedReads += 1;
      return [colourMergedMesh(wall(1, 0, [1, 0, 0, 1]), wideWall(4)), wall(5, 20, [1, 0, 0, 1])];
    },
  });
  await waitFor(() => latest?.summary?.meshArea.total === 10, 'replacing empty backing re-plans selected Wall 4 and loads 10 m²', 1000);
  assert.equal(replacedReads, 1);
});

it('#14770 replacing the OPFS analysis backing while selection stays fixed loads the new backing automatically', async () => {
  await firstOpening();
  await reopen();
  const store = useViewerStore.getState().models.get(MODEL)!.ifcDataStore!;
  const orig = getOpfsAnalysisBacking(store)!;
  let resolveA!: (meshes: MeshData[]) => void;
  let readsA = 0;
  setOpfsAnalysisBacking(store, {
    ...orig,
    readMeshes: () => {
      readsA += 1;
      return new Promise<MeshData[]>((resolve) => { resolveA = resolve; });
    },
  });

  // Selection stays fixed on Wall 1 across backing replacements.
  select({ modelId: MODEL, expressId: 1 });
  render(<Probe />);
  await waitFor(() => readsA === 1, 'backing A read started', 1500);

  let readsB = 0;
  setOpfsAnalysisBacking(store, {
    ...orig,
    readMeshes: async () => {
      readsB += 1;
      return [wideWall(1), wideWall(2), wideWall(5)];
    },
  });
  await waitFor(() => latest?.summary?.meshArea.total === 10, 'fixed selection loads replacement backing B automatically', 1000);
  assert.equal(readsB, 1, 'replacement backing B was read once');

  // Late A settlement must not overwrite B or force a reread.
  await act(async () => {
    resolveA([wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1]), wall(5, 20, [1, 0, 0, 1])]);
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
  assert.equal(latest?.summary?.meshArea.total, 10, 'late backing A did not overwrite B');
  assert.equal(readsB, 1, 'late backing A did not reread B');

  // Replacing an already-cached backing with backing C also refreshes the fixed selection.
  let readsC = 0;
  setOpfsAnalysisBacking(store, {
    ...orig,
    readMeshes: async () => {
      readsC += 1;
      return [wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1]), wall(5, 20, [1, 0, 0, 1])];
    },
  });
  await waitFor(() => latest?.summary?.meshArea.total === 6, 'post-cache backing swap refreshes fixed selection', 1000);
  assert.equal(readsC, 1, 'post-cache replacement backing C was read once');
});

it('#14770 multi-model and delayed-order backing swaps publish only the newest plan run across success and failure', async () => {
  // 1. Select house + annex; annex succeeds while house A waits; replace house A with failing B (same selection);
  //    after B reports unreadable, late house A resolve must NOT overwrite B's error with an empty error map.
  await firstOpening();
  await reopen();
  addStoredModel('annex', [wall(1, 30, [1, 0, 0, 1])]);
  const houseStore = useViewerStore.getState().models.get(MODEL)!.ifcDataStore!;
  const origHouse = getOpfsAnalysisBacking(houseStore)!;
  let resolveHouseA!: (meshes: MeshData[]) => void;
  let houseReadsA = 0;
  setOpfsAnalysisBacking(houseStore, {
    ...origHouse,
    readMeshes: () => {
      houseReadsA += 1;
      return new Promise<MeshData[]>((resolve) => { resolveHouseA = resolve; });
    },
  });

  select({ modelId: MODEL, expressId: 1 }, { modelId: 'annex', expressId: 1 });
  const root = render(<Probe />);
  await waitFor(() => houseReadsA === 1 && latest?.summary?.meshArea.withMesh === 1, 'annex resolved while house A waits', 1500);

  let houseReadsB = 0;
  setOpfsAnalysisBacking(houseStore, {
    ...origHouse,
    readMeshes: async () => {
      houseReadsB += 1;
      throw new Error('house backing B unreadable');
    },
  });
  await waitFor(
    () => !root.querySelector('[data-status="running"]') && /“house” could not be read/.test(root.textContent ?? ''),
    'house backing B reports unreadable alongside annex',
    1500,
  );
  assert.equal(houseReadsB, 1);

  // Late A resolves now: the old Promise.all (which also included annex) must NOT overwrite B's error.
  await act(async () => {
    resolveHouseA([wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1]), wall(5, 20, [1, 0, 0, 1])]);
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
  assert.match(root.textContent ?? '', /“house” could not be read/, 'late house A did not wipe house B unreadable error');
  assert.equal(latest?.summary?.meshArea.withMesh, 1, 'only annex has mesh area while house B is unreadable');
  assert.equal(latest?.summary?.meshArea.total, 6);
  cleanup();

  // 2. Two selections + two pending backings settling out of order (A resolves before B, then failing -> succeeding on fixed selection).
  await firstOpening();
  await reopen();
  const store2 = useViewerStore.getState().models.get(MODEL)!.ifcDataStore!;
  const orig2 = getOpfsAnalysisBacking(store2)!;
  let resolveA2!: (meshes: MeshData[]) => void;
  let resolveB2!: (meshes: MeshData[]) => void;
  let readsA2 = 0;
  let readsB2 = 0;
  setOpfsAnalysisBacking(store2, {
    ...orig2,
    readMeshes: () => {
      readsA2 += 1;
      return new Promise<MeshData[]>((resolve) => { resolveA2 = resolve; });
    },
  });

  select({ modelId: MODEL, expressId: 1 });
  const root2 = render(<Probe />);
  await waitFor(() => readsA2 === 1, 'backing A2 started on Wall 1', 1500);

  setOpfsAnalysisBacking(store2, {
    ...orig2,
    readMeshes: () => {
      readsB2 += 1;
      return new Promise<MeshData[]>((resolve) => { resolveB2 = resolve; });
    },
  });
  select({ modelId: MODEL, expressId: 2 });
  await waitFor(() => readsB2 === 1, 'backing B2 started on Wall 2', 1500);

  // Old A2 resolves BEFORE B2 settles: must not resolve Wall 2 with stale 6 m² or clear loading.
  await act(async () => {
    resolveA2([wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1]), wall(5, 20, [1, 0, 0, 1])]);
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  assert.equal(latest?.summary?.meshAreaLoading, 1, 'stale A2 did not end loading for newer pending B2');
  assert.equal(latest?.summary?.meshArea.withMesh, 0);

  await act(async () => {
    resolveB2([wideWall(1), wideWall(2), wideWall(5)]);
  });
  await waitFor(() => latest?.summary?.meshArea.total === 10, 'newer B2 resolves Wall 2 with 10 m²', 1000);
  assert.equal(readsB2, 1);

  // Failing backing followed by succeeding backing on fixed selection clears the error and publishes 6 m².
  setOpfsAnalysisBacking(store2, {
    ...orig2,
    readMeshes: async () => { throw new Error('temporary backing failure'); },
  });
  await waitFor(
    () => !root2.querySelector('[data-status="running"]') && /“house” could not be read/.test(root2.textContent ?? ''),
    'failing backing reports unreadable on fixed selection',
    1000,
  );
  setOpfsAnalysisBacking(store2, {
    ...orig2,
    readMeshes: async () => [wall(1, 0, [1, 0, 0, 1]), wall(2, 0.5, [0, 0, 1, 1]), wall(5, 20, [1, 0, 0, 1])],
  });
  await waitFor(() => latest?.summary?.meshArea.total === 6, 'succeeding backing replaces error on fixed selection', 1000);
  assert.doesNotMatch(root2.textContent ?? '', /“house” could not be read/);
});
