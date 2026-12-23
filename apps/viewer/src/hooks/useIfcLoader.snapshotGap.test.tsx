/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The time between a stored scene's first frame and the data behind it (#12980). The scene can lose its
 * renderer there, the viewer can be cleared, or another file can be opened. None of that may end in a
 * finished model that nothing draws, or in ids for a model that is gone.
 *
 * The real loader, reopen, engine and parser. The disk and the GPU are stand-ins.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it, mock, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { IfcCreator } from '@ifc-lite/create';
import { federationRegistry } from '@ifc-lite/renderer/core';
const harness = await import('@/test/blank-ifc-loader-harness.js');
const { resolveEntityRef, useViewerStore } = await import('@/store');
const { acknowledgeSnapshotTypeIndex, snapshotTypeIndex, subscribeSnapshotTypeIndex } = await import('@/components/viewer/snapshot-type-index');
const { hasActiveDirectSnapshotOwner } = await import('@/components/viewer/sceneSnapshotOwnership');
const { buildShardBytes } = await import('@/test/instanced-shard-fixture.js');
const { waitFor } = await import('@/test/render.js');
const { disk, SnapshotWorker, storedSceneRenderer, storeOnDisk } = await import('@/test/stored-snapshot.js');
const { isGeometryLoadStreaming } = await import('@/lib/pick-gating');
const { registerOpfsFastReopen } = await import('./opfsReopenBridge.js');
const { tryOpfsFastReopen } = await import('./opfsReopen.js');
const { setGlobalRendererRef } = await import('./useBCF.js');

const options = { skip: harness.skip, timeout: 60_000 };
const state = () => useViewerStore.getState();
const STORED_ONLY = 90_000; // an id only the stored copy draws

function ifc(name: string, walls: number): { file: File; walls: number[] } {
  const creator = new IfcCreator({ Name: name });
  const level = creator.addIfcBuildingStorey({ Name: 'Level', Elevation: 0 });
  for (let i = 0; i < walls; i++) creator.addIfcWall(level, { Start: [0, i * 5, 0], End: [3 + i, i * 5, 0], Thickness: 0.2, Height: 3 });
  const { content } = creator.toIfc();
  return { file: new File([content + '\n'.repeat(4096)], `${name}.ifc`), walls: [...content.matchAll(/#(\d+)\s*=\s*IFCWALL\(/g)].map((match) => Number(match[1])) };
}

function replace(t: TestContext, target: object, key: PropertyKey, descriptor: PropertyDescriptor): void {
  const before = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, ...descriptor });
  t.after(() => { if (before) Object.defineProperty(target, key, before); else Reflect.deleteProperty(target, key); });
}

let events: string[], ranges: string[];

beforeEach(() => {
  if (harness.skip) return;
  for (const level of ['log', 'warn', 'error'] as const) mock.method(console, level, () => undefined);
  events = [];
  setGlobalRendererRef({ current: storedSceneRenderer(events).renderer });
  ranges = [];
  const register = federationRegistry.registerModel;
  mock.method(federationRegistry, 'registerModel', (modelId: string, max: number) => { ranges.push(modelId); return register.call(federationRegistry, modelId, max); });
});

afterEach(async () => {
  if (harness.skip) return;
  await act(async () => { state().activeLoadCanceller?.(); });
  setGlobalRendererRef(null);
  registerOpfsFastReopen(null);
});

type Moment = 'before the data is read' | 'while the model is finished';

/**
 * Opens the stored copy of `file` and runs `meanwhile` after its first frame: while the data is still being
 * read, or when it is read and the finalizer has been handed the model. Resolves with the reopen's outcome.
 */
async function reopen(t: TestContext, file: File, moment: Moment, meanwhile: () => void | Promise<void>): Promise<string> {
  await storeOnDisk(file, { worldView: false, shards: [buildShardBytes(STORED_ONLY)], maxExpressId: STORED_ONLY });
  let release!: () => void;
  disk.metadata = new Promise<void>((done) => { release = done; });
  replace(t, navigator, 'gpu', { value: {} });
  replace(t, navigator, 'storage', { value: { getDirectory() {} } });
  replace(t, navigator, 'locks', { value: { request: async (_name: string, first: unknown, second?: () => Promise<void>) => ((second ?? first) as () => Promise<void>)() } });
  replace(t, globalThis, 'Worker', { value: SnapshotWorker, writable: true });
  t.after(subscribeSnapshotTypeIndex(() => acknowledgeSnapshotTypeIndex(snapshotTypeIndex())));
  let outcome = 'none';
  registerOpfsFastReopen(async (params) => {
    const { finalizeModel } = params;
    outcome = await tryOpfsFastReopen({ ...params, finalizeModel: async (...args) => {
      if (moment === 'while the model is finished') await meanwhile();
      return finalizeModel(...args);
    } });
    Reflect.deleteProperty(globalThis, 'Worker'); // the engine must not find the disk's
    return outcome;
  });
  await act(async () => {
    const loading = harness.hook!.loadFile(file, { kind: 'primary', modelId: 'first' });
    await waitFor(() => events.includes('drawn'), 'the stored scene is drawn');
    if (moment === 'before the data is read') await meanwhile();
    release();
    await loading;
  });
  return outcome;
}

function assertReadFromFile(modelId: string, walls: number[]): void {
  const model = state().models.get(modelId);
  assert.notEqual(model?.loadState, 'error');
  assert.equal(model?.loadPath, 'wasm', 'the engine read the file');
  const picked = (model?.geometryResult?.meshes ?? []).map((mesh) => resolveEntityRef(mesh.expressId));
  assert.deepEqual([...new Set(picked.map((ref) => ref.modelId))], [modelId]);
  assert.deepEqual([...new Set(picked.map((ref) => ref.expressId))].sort((a, b) => a - b), walls, 'everything is drawn again and can be clicked');
}

for (const moment of ['before the data is read', 'while the model is finished'] as const) {
  for (const next of ['a new one', 'none yet'] as const) it(`a stored scene that loses its renderer ${moment} is read from the file (${next})`, options, async (t) => {
    const first = ifc('first', 3);
    const second = storedSceneRenderer([]);
    const outcome = await reopen(t, first.file, moment, () => {
      setGlobalRendererRef(null);
      if (next === 'a new one') setGlobalRendererRef({ current: second.renderer });
    });
    assert.equal(outcome, 'miss');
    assertReadFromFile('first', first.walls);
    assert.deepEqual(ranges, ['first'], 'ids are taken once, by the model that is drawn');
    assert.deepEqual(disk.purged, [], 'the stored copy is good and stays');
    assert.equal(state().loading, false);
  });

  it(`a viewer that is cleared ${moment} stays empty`, options, async (t) => {
    const first = ifc('first', 3), later = ifc('later', 2);
    const outcome = await reopen(t, first.file, moment, () => { state().resetViewerState(); state().clearAllModels(); });
    assert.equal(outcome, 'stale');
    assert.deepEqual([[...state().models.keys()], ranges, federationRegistry.getModelIds()], [[], [], []], 'no row and no ids for a model that is gone');
    assert.deepEqual([state().geometryResult, state().ifcDataStore, state().loading, state().error], [null, null, false, null]);
    assert.deepEqual([events.at(-1), hasActiveDirectSnapshotOwner(), snapshotTypeIndex()], ['cleared', false, null]);
    assert.deepEqual(disk.purged, [], 'the stored copy is good and stays');
    await act(async () => { await harness.hook!.loadFile(later.file, { kind: 'federated', modelId: 'later' }); });
    assert.equal(state().models.get('later')?.idOffset, 0, 'the next model is the first one');
    assertReadFromFile('later', later.walls);
  });

  it(`another file that is opened ${moment} is the only one left`, options, async (t) => {
    const first = ifc('first', 3), other = ifc('other', 2);
    let opening: Promise<void> | undefined;
    const outcome = await reopen(t, first.file, moment, async () => {
      Reflect.deleteProperty(globalThis, 'Worker');
      opening = harness.hook!.loadFile(other.file, { kind: 'primary', modelId: 'other' });
      await waitFor(() => !state().models.has('first'), 'the other file has taken over');
    });
    await act(async () => { await opening; });
    assert.equal(outcome, 'stale');
    assert.deepEqual([[...state().models.keys()], ranges], [['other'], ['other']]);
    assertReadFromFile('other', other.walls);
    assert.equal(hasActiveDirectSnapshotOwner(), false);
    assert.deepEqual(disk.purged, []);
  });
}

/** What the export commands and dialogs switch on: a data store or a geometry result, of the model or of the viewer. */
const exported = () => [state().ifcDataStore, state().geometryResult, state().models.get('first')?.ifcDataStore, state().models.get('first')?.geometryResult];

/** What a user does between the first frame and the data: `during` runs there, on the drawn scene. */
for (const ending of ['served', 'miss'] as const) it(`what a user does before the data is read is kept or refused, never lost (${ending})`, options, async (t) => {
  const first = ifc('first', 3), [hidden, isolated, edited] = first.walls;
  const outcome = await reopen(t, first.file, 'before the data is read', () => {
    assert.equal(isGeometryLoadStreaming(state()), true, 'a click is not answered yet');
    state().isolateEntities([hidden, isolated]);
    state().hideEntity(hidden);
    state().setSectionPlaneAxis('front');
    state().setSectionPlanePosition(37);
    assert.deepEqual(exported(), [null, null, null, null], 'every export stays switched off');
    state().setEditEnabled(true);
    assert.equal(state().editEnabled, false, 'edit mode does not start');
    assert.equal(state().setProperty('first', edited, 'Pset_Test', 'Name', 'early'), null, 'and an edit is refused, not dropped later');
    assert.deepEqual([state().dirtyModels.size, state().undoStacks.get('first')?.length ?? 0], [0, 0]);
    if (ending === 'miss') setGlobalRendererRef({ current: storedSceneRenderer([]).renderer });
  });
  assert.equal(outcome, ending);
  assert.deepEqual([[...state().hiddenEntities], [...state().isolatedEntities ?? []].sort((a, b) => a - b)], [[hidden], [hidden, isolated]]);
  assert.deepEqual([state().sectionPlane.axis, state().sectionPlane.position], ['front', 37]);
  assert.deepEqual([isGeometryLoadStreaming(state()), state().loading], [false, false]);
  assert.deepEqual(resolveEntityRef(isolated), { modelId: 'first', expressId: isolated }, 'a click leads to the model');
  assert.ok(exported().every(Boolean), 'and exports have what they need');
  state().setEditEnabled(true);
  assert.equal(state().editEnabled, true);
});
