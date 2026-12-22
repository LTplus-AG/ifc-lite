/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14549: a first model whose load fails after its geometry was drawn. What was drawn stays on
 * screen with raw express ids, so it has to own them before another model can take the same ones.
 *
 * Real STEP files through the real `loadFile`, geometry engine and parser. The tests only choose
 * when the first file's data parse, or its geometry stream, breaks.
 */
import { afterEach, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { IfcCreator } from '@ifc-lite/create';
import { GeometryProcessor, type StreamingGeometryEvent } from '@ifc-lite/geometry';
import { IfcParser } from '@ifc-lite/parser';
import { resolveEntityRef, useViewerStore } from '@/store';
import { hook, secondHook, skip } from '@/test/blank-ifc-loader-harness.js';
import { deferred } from '@/test/race.js';

const state = () => useViewerStore.getState();
const options = { skip, timeout: 30_000 };

interface Source { file: File; walls: number[] }

/** The same walls every time, so two files share their express ids and an overlap picks the wrong model. */
function source(name: string, walls = 2): Source {
  const creator = new IfcCreator({ Name: name });
  const level = creator.addIfcBuildingStorey({ Name: 'Level', Elevation: 0 });
  for (let i = 0; i < walls; i++) creator.addIfcWall(level, { Start: [0, i * 5, 0], End: [3 + i, i * 5, 0], Thickness: 0.2, Height: 3 });
  const { content } = creator.toIfc();
  const ids = [...content.matchAll(/#(\d+)\s*=\s*IFCWALL(?:STANDARDCASE)?\(/g)].map((match) => Number(match[1]));
  assert.equal(ids.length, walls);
  return { file: new File([content], `${name}.ifc`), walls: ids };
}

/** Breaks the data parse of `name` alone, once `when` settles. */
function breakDataOf(name: string, when: Promise<void> = Promise.resolve()): void {
  const parse = IfcParser.prototype.parseColumnar;
  mock.method(IfcParser.prototype, 'parseColumnar', async function (this: IfcParser, ...args: Parameters<typeof parse>) {
    const [input] = args;
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input as ArrayBuffer);
    if (!new TextDecoder().decode(bytes.slice()).includes(`'${name}'`)) return parse.apply(this, args);
    await when;
    throw new Error('the data model could not be read');
  });
}

const drawn = (modelId: string) => state().models.get(modelId)?.geometryResult?.meshes ?? [];

async function until(what: string, reached: () => boolean): Promise<void> {
  for (let turn = 0; turn < 400 && !reached(); turn++) await new Promise((done) => setTimeout(done, 5));
  assert.ok(reached(), what);
}

/** What a click does, on every visible mesh: its id must lead back to the model and element it came from. */
function assertEveryMeshLeadsHome(expected: Record<string, Source>): void {
  assert.deepEqual([...state().models.keys()].sort(), Object.keys(expected).sort());
  const owners = new Map<number, string>();
  for (const [modelId, { walls }] of Object.entries(expected)) {
    const picked = drawn(modelId).map((mesh) => resolveEntityRef(mesh.expressId));
    assert.deepEqual([...new Set(picked.map((ref) => ref.modelId))], [modelId], `a click on ${modelId} selects ${modelId}`);
    assert.deepEqual([...new Set(picked.map((ref) => ref.expressId))].sort((a, b) => a - b), walls, `and the walls of ${modelId}`);
    for (const { expressId } of drawn(modelId)) {
      assert.equal(owners.get(expressId) ?? modelId, modelId, `id ${expressId} is drawn by two models`);
      owners.set(expressId, modelId);
    }
  }
}

beforeEach(() => { for (const level of ['log', 'warn', 'error'] as const) mock.method(console, level, () => undefined); });
afterEach(async () => { await act(async () => { state().activeLoadCanceller?.(); }); });

it('#14549: a model added after the first one lost its data gets ids of its own', options, async () => {
  const first = source('first'), added = source('added');
  breakDataOf('first');
  await act(async () => { await hook!.loadFile(first.file, { kind: 'primary', modelId: 'first' }); });
  assert.equal(state().models.get('first')?.loadState, 'error');
  assert.ok(drawn('first').length > 0, 'its geometry is still on screen');
  await act(async () => { await secondHook!.loadFile(added.file, { kind: 'federated', modelId: 'added' }); });
  assertEveryMeshLeadsHome({ first, added });
  assert.deepEqual([...new Set(drawn('first').map((mesh) => mesh.expressId))], first.walls, 'the drawn meshes keep their ids');
});

it('#14549: a model that waited for the first one gets ids of its own when that one loses its data', options, async () => {
  const first = source('first', 3), added = source('added', 2);
  const parsing = deferred();
  breakDataOf('first', parsing.promise);
  await act(async () => {
    const loading = hook!.loadFile(first.file, { kind: 'primary', modelId: 'first' });
    await until('the first model is drawn', () => drawn('first').length > 0);
    const adding = secondHook!.loadFile(added.file, { kind: 'federated', modelId: 'added' });
    await new Promise((done) => setTimeout(done, 100));
    assert.equal(state().models.has('added'), false, 'it waits');
    parsing.resolve();
    await Promise.all([loading, adding]);
  });
  assert.equal(state().models.get('first')?.loadState, 'error');
  assertEveryMeshLeadsHome({ first, added });
});

it('#14549: a first model whose geometry stream breaks owns what was drawn, instances included', options, async () => {
  const first = source('first'), added = source('added');
  const INSTANCED = 9_000; // drawn through GPU instances only: no mesh carries its id
  const stream = GeometryProcessor.prototype.processAdaptive;
  let broken = false;
  mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (this: GeometryProcessor, ...args: Parameters<typeof stream>): AsyncGenerator<StreamingGeometryEvent> {
    const breaks = !broken;
    broken = true;
    for await (const event of stream.apply(this, args)) {
      if (!breaks || event.type !== 'batch' || event.meshes.length === 0) { yield event; continue; }
      yield { ...event, instancedShards: [new ArrayBuffer(8)], instancedGeometryHashIds: Uint32Array.of(INSTANCED), instancedGeometryHashValues: BigUint64Array.of(1n) };
      throw new Error('the stream broke');
    }
  });
  await act(async () => { await hook!.loadFile(first.file, { kind: 'primary', modelId: 'first' }); });
  assert.equal(state().models.get('first')?.loadState, 'error');
  assert.ok(drawn('first').length > 0, 'its geometry is still on screen');
  await act(async () => { await secondHook!.loadFile(added.file, { kind: 'federated', modelId: 'added' }); });
  const onScreen = new Set(drawn('first').map((mesh) => mesh.expressId));
  assertEveryMeshLeadsHome({ first: { ...first, walls: first.walls.filter((id) => onScreen.has(id)) }, added });
  assert.deepEqual(resolveEntityRef(INSTANCED), { modelId: 'first', expressId: INSTANCED });
});

it('#14549: a failed replacement reopens the earlier scene, and an added model stays apart from it', options, async () => {
  const earlier = source('earlier'), first = source('first', 3), added = source('added');
  await act(async () => { await hook!.loadFile(earlier.file, { kind: 'primary', modelId: 'earlier' }); });
  breakDataOf('first');
  await act(async () => {
    await hook!.loadFile(first.file, { kind: 'primary', modelId: 'first' });
    await until('the earlier scene is back', () => state().models.get('earlier')?.loadState === 'complete');
  });
  assertEveryMeshLeadsHome({ earlier });
  await act(async () => { await secondHook!.loadFile(added.file, { kind: 'federated', modelId: 'added' }); });
  assertEveryMeshLeadsHome({ earlier, added });
});

it('#14549: an added model that keeps a failed replacement on screen stays apart from it', options, async () => {
  const earlier = source('earlier'), first = source('first', 3), added = source('added');
  await act(async () => { await hook!.loadFile(earlier.file, { kind: 'primary', modelId: 'earlier' }); });
  const parsing = deferred();
  breakDataOf('first', parsing.promise);
  await act(async () => {
    const loading = hook!.loadFile(first.file, { kind: 'primary', modelId: 'first' });
    await until('the replacement is drawn', () => drawn('first').length > 0);
    const adding = secondHook!.loadFile(added.file, { kind: 'federated', modelId: 'added' });
    await new Promise((done) => setTimeout(done, 100));
    parsing.resolve();
    await Promise.all([loading, adding]);
    await new Promise((done) => setTimeout(done, 50)); // the reopen decides in a later task
  });
  assertEveryMeshLeadsHome({ first, added });
});

it('#14549: cancelling a first model that is already drawn leaves no geometry and no ids behind', options, async () => {
  const first = source('first'), next = source('next'), added = source('added');
  const parsing = deferred();
  breakDataOf('first', parsing.promise);
  await act(async () => {
    const loading = hook!.loadFile(first.file, { kind: 'primary', modelId: 'first' });
    await until('the first model is drawn', () => drawn('first').length > 0);
    state().activeLoadCanceller!();
    parsing.resolve();
    await loading;
  });
  assert.equal(state().models.size, 0);
  assert.equal(state().geometryResult, null);
  await act(async () => {
    await hook!.loadFile(next.file, { kind: 'primary', modelId: 'next' });
    await secondHook!.loadFile(added.file, { kind: 'federated', modelId: 'added' });
  });
  assertEveryMeshLeadsHome({ next, added });
  assert.equal(state().models.get('next')?.idOffset, 0);
});
