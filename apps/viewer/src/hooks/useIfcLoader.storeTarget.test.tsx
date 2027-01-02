/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14847: a file that is still being read when its load ends, or when its model is gone, must not
 * put its data into whichever model is active by then.
 *
 * Real STEP files through the real `loadFile`, geometry engine and parser. The tests only choose
 * when the first file's data is parsed, and break its geometry stream.
 */
import { afterEach, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { IfcCreator } from '@ifc-lite/create';
import { GeometryProcessor, type StreamingGeometryEvent } from '@ifc-lite/geometry';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { resolveEntityRef } from '@/store/resolveEntityRef.js';
import { getMaxExpressId } from '@/hooks/ingest/viewerModelIngest.js';
import { hook, secondHook, skip } from '@/test/blank-ifc-loader-harness.js';
import { deferred } from '@/test/race.js';

const state = () => useViewerStore.getState();
const options = { skip, timeout: 30_000 };
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** A file whose only wall is called `<name>-wall`, so its data can be told from another file's. */
function source(name: string): File {
  const creator = new IfcCreator({ Name: name });
  const level = creator.addIfcBuildingStorey({ Name: 'Level', Elevation: 0 });
  creator.addIfcWall(level, { Start: [0, 0, 0], End: [3, 0, 0], Thickness: 0.2, Height: 3, Name: `${name}-wall` });
  return new File([creator.toIfc().content], `${name}.ifc`);
}

/** The file a data store was read from. */
function fileOf(store: IfcDataStore | null | undefined): string | null {
  const wall = store?.entityIndex.byType.get('IFCWALL')?.[0] ?? store?.entityIndex.byType.get('IFCWALLSTANDARDCASE')?.[0];
  return wall === undefined ? null : store!.entities.getName(wall).replace(/-wall$/, '');
}
/** The model that owns an id on screen, and the elements a model lists beyond the ids it owns. */
const ownerOf = (globalId: number) => resolveEntityRef(globalId).modelId;
function unownedIds(modelId: string): number {
  const model = state().models.get(modelId)!;
  return Math.max(0, getMaxExpressId(model.ifcDataStore ?? null, []) - (model.maxExpressId ?? 0));
}
const dataOf = (modelId: string) => fileOf(state().models.get(modelId)?.ifcDataStore);

/** Holds the data parse of `name` alone until `release`. `begun` settles when it starts, `done` once its result was handed on. */
function holdDataOf(name: string) {
  const begun = deferred(), release = deferred(), done = deferred();
  const parse = IfcParser.prototype.parseColumnar;
  mock.method(IfcParser.prototype, 'parseColumnar', async function (this: IfcParser, ...args: Parameters<typeof parse>) {
    const [input] = args;
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input as ArrayBuffer);
    if (!new TextDecoder().decode(bytes.slice()).includes(`'${name}-wall'`)) return parse.apply(this, args);
    begun.resolve();
    await release.promise;
    try { return await parse.apply(this, args); } finally { setTimeout(() => done.resolve(), 20); }
  });
  return { begun, release, done };
}

/** Breaks the first load's geometry stream after its first meshes, once its data is being read: a read that has not started is cancelled with the load. */
function breakFirstStream(reading: Promise<void>): void {
  const stream = GeometryProcessor.prototype.processAdaptive;
  let broken = false;
  mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (this: GeometryProcessor, ...args: Parameters<typeof stream>): AsyncGenerator<StreamingGeometryEvent> {
    const breaks = !broken;
    broken = true;
    for await (const event of stream.apply(this, args)) {
      yield event;
      if (!breaks || event.type !== 'batch' || event.meshes.length === 0) continue;
      await reading;
      throw new Error('the stream broke');
    }
  });
}

async function until(what: string, reached: () => boolean): Promise<void> {
  for (let turn = 0; turn < 400 && !reached(); turn++) await pause(5);
  assert.ok(reached(), what);
}
const drawn = (modelId: string) => (state().models.get(modelId)?.geometryResult?.meshes.length ?? 0) > 0;

beforeEach(() => { for (const level of ['log', 'warn', 'error'] as const) mock.method(console, level, () => undefined); });
afterEach(async () => { await act(async () => { state().activeLoadCanceller?.(); }); });

it('#14847: data that arrives after its load failed does not replace the data of the active model', options, async () => {
  const first = holdDataOf('first');
  breakFirstStream(first.begun.promise);
  await act(async () => { await hook!.loadFile(source('first'), { kind: 'primary', modelId: 'first' }); });
  assert.equal(state().models.get('first')?.loadState, 'error');
  await act(async () => { await secondHook!.loadFile(source('added'), { kind: 'federated', modelId: 'added' }); });
  state().setActiveModel('added'); // a click on it in the tree
  assert.equal(dataOf('added'), 'added');
  const failed = state().models.get('first')!, drawnId = failed.geometryResult!.meshes[0].expressId;
  assert.equal(ownerOf(drawnId), 'first');
  await act(async () => { first.release.resolve(); await first.done.promise; });
  assert.equal(dataOf('added'), 'added', 'the added model keeps its own data');
  assert.equal(fileOf(state().ifcDataStore), 'added', 'and so does the active slot');
  // The failed model owns only the ids it had drawn. Later data would list elements that nobody owns,
  // and those are looked up in the active model.
  assert.equal(unownedIds('first'), 0, 'no element without an owner');
  assert.equal(state().models.get('first'), failed, 'the failed model stays as it was when its load ended');
  assert.equal(ownerOf(drawnId), 'first');
});

it('data whose model was closed meanwhile goes nowhere', options, async () => {
  const first = holdDataOf('first');
  await act(async () => {
    const loading = hook!.loadFile(source('first'), { kind: 'primary', modelId: 'first' });
    await until('the first model is drawn', () => drawn('first'));
    await first.begun.promise; // closing the model cancels a read that has not started
    // What opening several files at once does before it adds them.
    state().resetViewerState();
    state().clearAllModels();
    const adding = secondHook!.loadFile(source('added'), { kind: 'federated', modelId: 'added' });
    first.release.resolve();
    await first.done.promise;
    const seen = fileOf(state().ifcDataStore);
    assert.ok(seen === null || seen === 'added', `no data without a model: ${seen}`);
    await Promise.all([loading, adding]);
  });
  assert.deepEqual([...state().models.keys()], ['added']);
  assert.equal(dataOf('added'), 'added');
  assert.equal(fileOf(state().ifcDataStore), 'added');
});

it('a model added while the first one is still read is registered after it, each with its own data', options, async () => {
  const first = holdDataOf('first');
  await act(async () => {
    const loading = hook!.loadFile(source('first'), { kind: 'primary', modelId: 'first' });
    await until('the first model is drawn', () => drawn('first'));
    const adding = secondHook!.loadFile(source('added'), { kind: 'federated', modelId: 'added' });
    await pause(100);
    assert.equal(state().models.has('added'), false, 'it cannot be made active yet');
    first.release.resolve();
    await Promise.all([loading, adding]);
  });
  assert.equal(dataOf('first'), 'first');
  assert.equal(dataOf('added'), 'added');
});
