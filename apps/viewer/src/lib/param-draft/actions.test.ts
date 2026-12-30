/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { ParamDraftOp } from '@ifc-lite/ifcx';
import { cabinetHost, cabinetSource } from './__tests__/cabinet-model.js';
import { createDraftActions } from './actions.js';

const WIDTH = 'ifcxparam::value::org.example::test.cabinet::width';
const setWidth = (width: number): ParamDraftOp => ({ op: 'set_inputs', path: 'cabinet', inputs: { width } });
const move: ParamDraftOp = { op: 'move', path: 'cabinet', position: [2, 3, 4] };
const remove: ParamDraftOp = { op: 'delete', path: 'cabinet' };

it('ifcx-param#95 edits only the overlay of the loaded stack, leaving both open models and their pending edits alone', async t => {
  const { source, stack, state } = cabinetSource();
  const before = structuredClone(state);
  const actions = createDraftActions(source, cabinetHost);
  t.after(actions.dispose);
  const changed = await actions.changeDraft('m', [setWidth(0.9)]);
  assert.equal(changed?.layer.find(node => node.path === 'cabinet')?.attributes?.[WIDTH], 0.9);
  assert.equal(actions.draftOn(stack), changed);
  assert.equal(actions.draftOn([...stack]), null);
  assert.deepEqual(actions.readDraft('m', ['cabinet']).objects[0].position, [0, 0, 0]);
  assert.deepEqual(state, before);
  await assert.rejects(actions.changeDraft('other', [remove]), /no loaded IFCX/);
  assert.equal(actions.getState().draft, changed);
  await actions.discardDraft();
  assert.equal(actions.getState().draft, null);
  assert.deepEqual(state, before);
});

it('ifcx-param#95 places, moves and removes by path with undo, opening an evaluator only to place', async t => {
  const { source } = cabinetSource();
  let hosts = 0;
  const actions = createDraftActions(source, () => { hosts++; return cabinetHost(); });
  t.after(actions.dispose);
  const placed = await actions.changeDraft('m', [
    { op: 'place', storey: 'storey', type: 'Narrow', position: [1, 2, 3], rotation: 90, name: 'Second' },
  ]);
  const [object] = placed!.view.objects;
  assert.deepEqual([object.isNew, object.name, object.storey, object.position, object.rotation], [true, 'Second', 'storey', [1, 2, 3], 90]);
  const moved = await actions.changeDraft('m', [{ ...move, path: object.path }]);
  assert.deepEqual(moved?.view.objects[0].position, [2, 3, 4]);
  assert.deepEqual((await actions.undoDraftChange())?.view.objects, placed!.view.objects);
  assert.equal(await actions.undoDraftChange(), null);
  const deleted = await actions.changeDraft('m', [remove]);
  assert.equal(deleted?.view.objects[0].deleted, true);
  assert.equal(await actions.undoDraftChange(), null);
  assert.equal(hosts, 1);
});

it('ifcx-param#95 a failed batch leaves the prior edit for the next queued action', async t => {
  const { source } = cabinetSource();
  let closed = 0;
  const actions = createDraftActions(source, () => ({ ...cabinetHost(), dispose() { closed++; } }));
  t.after(actions.dispose);
  const first = actions.changeDraft('m', [setWidth(0.9)]);
  const refused = actions.changeDraft('m', [move, setWidth(3)]);
  const next = actions.changeDraft('m', [move]);
  await first;
  await assert.rejects(refused, /range/);
  const result = await next;
  assert.equal(result?.layer.find(node => node.path === 'cabinet')?.attributes?.[WIDTH], 0.9);
  assert.deepEqual(result?.view.objects[0].position, [2, 3, 4]);
  assert.deepEqual([closed, result?.past.length, actions.getState().busy], [2, 2, false]);
  assert.deepEqual((await actions.undoDraftChange())?.view.objects[0].position, [0, 0, 0]);
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function delayed() {
  const fixture = cabinetSource();
  const started = deferred(), finish = deferred();
  const calls: string[] = [];
  const actions = createDraftActions(fixture.source, () => {
    const host = cabinetHost();
    return {
      ...host,
      async values(request) {
        calls.push('values');
        started.resolve();
        await finish.promise;
        return host.values(request);
      },
      evaluator: { async evaluate(request) {
        calls.push('geometry');
        return host.evaluator.evaluate(request);
      } },
      dispose() { calls.push('dispose'); },
    } satisfies ReturnType<typeof cabinetHost>;
  });
  return { ...fixture, actions, started: started.promise, finish: finish.resolve, calls };
}

for (const reason of ['stack', 'model', 'edits', 'permission', 'loading', 'dispose']) {
  it(`ifcx-param#95 a change to ${reason} cancels running and queued edits even if restored before completion`, async t => {
    const f = delayed();
    const { actions, stack, store, models, undoStacks, update } = f;
    t.after(actions.dispose);
    const running = actions.changeDraft('m', [setWidth(0.9)]);
    const queued = actions.changeDraft('m', [move]);
    await f.started;
    if (reason === 'model') {
      models.set('m', { ifcDataStore: { ...store } }); update();
      models.set('m', { ifcDataStore: store }); update();
    } else if (reason === 'stack') {
      update({ layerStack: [...stack] }); update({ layerStack: stack });
    } else if (reason === 'edits') {
      const prior = undoStacks.get('m')!;
      undoStacks.set('m', [{ name: 'new' }]); update();
      undoStacks.set('m', prior); update();
    } else if (reason === 'permission') {
      f.lock(true); f.lock(false);
    } else if (reason === 'loading') {
      update({ loading: true }); update({ loading: false });
    } else actions.dispose();
    f.finish();
    await Promise.all([assert.rejects(running, /changed/), assert.rejects(queued, /changed/)]);
    assert.deepEqual(f.calls, ['values', 'dispose']);
    assert.deepEqual(actions.getState(), { draft: null, busy: false });
  });
}

it('ifcx-param#95 a concurrent foreign edit survives and a pending change cannot be silently undone', async t => {
  const f = delayed();
  const { actions } = f;
  t.after(actions.dispose);
  const running = actions.changeDraft('m', [setWidth(0.9)]);
  await f.started;
  f.undoStacks.set('other', [{ name: 'concurrent' }]);
  f.update();
  await assert.rejects(actions.undoDraftChange(), /busy/);
  await assert.rejects(actions.discardDraft(), /busy/);
  f.finish();
  const draft = await running;
  assert.ok(draft);
  assert.deepEqual(f.undoStacks.get('other'), [{ name: 'concurrent' }]);
  f.update({ layerStack: [], layerStackModelId: null });
  assert.equal(actions.draftOn(f.stack), null);
  await assert.rejects(actions.changeDraft('m', [remove]), /no loaded IFCX/);
  assert.equal(actions.getState().draft, draft);
  f.models.delete('m');
  f.update();
  assert.equal(actions.getState().draft, null);
  actions.dispose();
  assert.equal(f.listeners.size, 0);
});

it('ifcx-param#95 a pending overlay revision change without a store notification preserves the earlier draft', async t => {
  const f = delayed();
  t.after(f.actions.dispose);
  let revision = 0;
  f.update({ mutationViews: new Map([['m', { getMutationRevision: () => revision }]]) });
  const prior = await f.actions.changeDraft('m', [move]);
  const running = f.actions.changeDraft('m', [setWidth(0.9)]);
  await f.started;
  revision++;
  f.finish();
  await assert.rejects(running, /changed/);
  assert.equal(f.actions.getState().draft, prior);
  assert.deepEqual(f.calls, ['values', 'dispose']);
});

it('ifcx-param#95 edits to the same composition through a second model invalidate a queued edit', async t => {
  const f = delayed();
  t.after(f.actions.dispose);
  f.models.set('alias', { ifcDataStore: f.store });
  const edit = f.actions.changeDraft('m', [setWidth(0.9)]);
  await f.started;
  f.undoStacks.set('alias', [{ name: 'alias' }]);
  f.update();
  f.finish();
  await assert.rejects(edit, /changed/);
  assert.equal(f.actions.getState().draft, null);
});

it('ifcx-param#95 rechecks ownership after host cleanup and before installing the evaluated layer', async t => {
  const f = cabinetSource();
  const actions = createDraftActions(f.source, () => ({
    ...cabinetHost(),
    dispose() { f.update({ layerStack: [...f.stack] }); },
  }));
  t.after(actions.dispose);
  const prior = await actions.changeDraft('m', [move]);
  await assert.rejects(actions.changeDraft('m', [setWidth(0.9)]), /changed/);
  assert.equal(actions.getState().draft, prior);
  assert.equal(actions.draftOn(f.state.layerStack), null);
});

it('ifcx-param#95 a second loaded IFCX stack cannot take the pending draft of an open model', async t => {
  const f = cabinetSource();
  const actions = createDraftActions(f.source, cabinetHost);
  t.after(actions.dispose);
  const prior = await actions.changeDraft('m', [move]);
  const other = cabinetSource();
  f.models.set('other', { ifcDataStore: other.store });
  f.update({ layerStackModelId: 'other', layerStack: other.stack });
  assert.deepEqual(actions.readDraft('other', ['cabinet']).objects[0].position, [0, 0, 0]);
  await assert.rejects(actions.changeDraft('other', [remove]), /pending draft/);
  assert.equal(actions.getState().draft, prior);
  f.update({ layerStackModelId: 'm', layerStack: f.stack });
  assert.equal(actions.draftOn(f.stack), prior);
});

function placementFixture() {
  const f = cabinetSource();
  // A project that already states the bake profile needs no extra project opinion.
  const project = f.stack[0].file.data.find(n => n.path === 'project')!;
  project.attributes = { ...project.attributes, 'ifcxparam::bakeProfile': { representations: ['Body'] } };
  const actions = createDraftActions(f.source, cabinetHost);
  const place: ParamDraftOp = { op: 'place', storey: 'storey', type: 'Narrow', position: [1, 2, 3], path: 'second' };
  return { ...f, actions, place, erase: { op: 'delete', path: 'second' } satisfies ParamDraftOp };
}

it('ifcx-param#95 undo restores the last draft-only placement after its deletion empties the overlay', async t => {
  const { actions, place, erase, stack } = placementFixture();
  t.after(actions.dispose);
  const placed = await actions.changeDraft('m', [place]);
  assert.ok(placed);
  assert.equal(await actions.changeDraft('m', [erase]), null);
  assert.equal(actions.getState().draft, null);
  assert.equal(actions.draftOn(stack), null);
  const restored = await actions.undoDraftChange();
  assert.ok(restored);
  assert.deepEqual(restored.layer, placed.layer);
  assert.deepEqual(restored.view.objects, placed.view.objects);
  assert.equal(restored.stack, stack);
  assert.equal(await actions.undoDraftChange(), null);
  assert.equal(await actions.undoDraftChange(), null);
});

it('ifcx-param#95 a further edit can be undone back through an empty layer, but discard clears that history', async t => {
  const { actions, place, erase } = placementFixture();
  t.after(actions.dispose);
  await actions.changeDraft('m', [place]);
  await actions.changeDraft('m', [erase]);
  await actions.changeDraft('m', [move]);
  assert.equal(await actions.undoDraftChange(), null);
  const restored = await actions.undoDraftChange();
  assert.equal(restored?.view.objects[0].path, 'second');
  await actions.changeDraft('m', [erase]);
  await actions.discardDraft();
  assert.equal(await actions.undoDraftChange(), null);
});

it('ifcx-param#95 an empty layer cannot transfer its undo history or block edits on a replacement stack', async t => {
  const { actions, place, erase, stack, update } = placementFixture();
  t.after(actions.dispose);
  await actions.changeDraft('m', [place]);
  await actions.changeDraft('m', [erase]);
  update({ layerStack: [...stack] });
  assert.equal(await actions.undoDraftChange(), null);
  const moved = await actions.changeDraft('m', [move]);
  assert.deepEqual(moved?.view.objects.map(o => o.path), ['cabinet']);
  assert.equal(await actions.undoDraftChange(), null);
  assert.equal(await actions.undoDraftChange(), null);
});

it('#15911 refuses a conflicting property schema across commands without advancing the draft', async t => {
  const { source, stack } = cabinetSource();
  const key = 'org.example::prop::Width';
  let conflicting = false;
  const actions = createDraftActions(source, () => {
    const host = cabinetHost();
    return {
      ...host,
      async values(request) {
        const result = await host.values(request);
        if (result.status !== 'ok') return result;
        return { ...result, properties: { [key]: conflicting ? 'wide' : Number(request.values.width) } };
      },
    };
  });
  t.after(actions.dispose);
  const first = await actions.changeDraft('m', [setWidth(0.9)]);
  assert.equal(first?.schemas[key].value.dataType, 'Real');
  conflicting = true;
  await assert.rejects(actions.changeDraft('m', [setWidth(1.2)]), /Incompatible schema for org\.example::prop::Width/);
  assert.equal(actions.getState().draft, first);
  assert.equal(stack[0].file.schemas?.[key], undefined);
  conflicting = false;
  const next = await actions.changeDraft('m', [setWidth(1.2)]);
  assert.deepEqual(next?.schemas[key], first?.schemas[key]);
  assert.deepEqual((await actions.undoDraftChange())?.layer, first?.layer);
});
