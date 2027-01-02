/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it, type TestContext } from 'node:test';
import { act } from 'react';
import type { IfcxFile } from '@ifc-lite/ifcx';
import { useIfcLoader } from '@/hooks/useIfcLoader';
import { useModelSelection } from '@/hooks/useModelSelection';
import type { IfcxDataStore } from '@/hooks/ingest/federatedIfcxComposition';
import { parseIfcxViewerModel } from '@/hooks/ingest/viewerModelIngest';
import { getBrowserLayerStore } from '@/lib/layers/browser-store';
import { useMeshPreviews } from '@/lib/mesh-preview';
import { cabinetHost } from '@/lib/param-draft/__tests__/cabinet-model';
import { createViewerDraftActions } from '@/lib/param-draft/viewer';
import { CabinetEvaluator, cabinetFile } from '@/lib/param-panel/__tests__/cabinet';
import { createOccurrencePreview } from '@/lib/param-panel/occurrence-preview';
import { selectedParametricScene } from '@/lib/param-panel/selected-scene';
import type { PanelServices } from '@/lib/param-panel/session';
import { useViewerStore } from '@/store';
import { subscribeLayerPublish } from '@/store/mutation-permission';
import { deferred } from '@/test/race';
import { cleanup, click, press, render, type, waitFor } from '@/test/render';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { ParamPanel } from './ParamPanel';

const original = useViewerStore.getState();
afterEach(() => { cleanup(); useViewerStore.setState(original); });
const WIDTH = 'ifcxparam::value::org.example::test.cabinet::width';
const APPLY = 'Apply to draft';

async function mount(t: TestContext, host = cabinetHost, drawable = true, file = cabinetFile()) {
  const bytes = new TextEncoder().encode(file);
  const before = bytes.slice();
  const { dataStore, geometryResult } = await parseIfcxViewerModel(bytes.buffer);
  const scene = (dataStore as IfcxDataStore).parametric!;
  const [expressId] = scene.expressIds;
  const selectedEntity = { expressId, modelId: 'cabinet' };
  useViewerStore.setState({
    ...fixtureModels(fixtureModel('other'), {
      ...fixtureModel('cabinet', { idOffset: 1_000_000 }), ifcDataStore: dataStore, geometryResult, maxExpressId: 1000,
    }),
    selectedEntity,
  });
  const actions = createViewerDraftActions(host);
  t.after(actions.dispose);
  const checker: PanelServices['checker'] = {
    check: async () => ({ problems: [], failedChecks: [], hidden: [], disabled: [] }),
  };
  const services = () => ({
    draftActions: actions, evaluator: new CabinetEvaluator(), dispose() {},
    checker,
    preview: { show: async () => drawable, dispose() {} },
  });
  function panel(selection = selectedEntity, source = scene) {
    const ui = render(<ParamPanel {...selection} scene={source} services={services} />);
    const trigger = ui.querySelector('button')!;
    if (trigger.getAttribute('aria-expanded') !== 'true') click(trigger);
    const button = (name: string) => [...ui.querySelectorAll('button')].find(b => b.textContent === name);
    const until = (status: string) => waitFor(() => ui.querySelector('output')?.dataset.paramStatus === status, status);
    const field = () => ui.querySelector<HTMLInputElement>('[data-param-input="width"] input')!;
    const enter = (width: string) => { type(field(), width); press(field(), 'Enter'); };
    return { ui, button, until, field, enter };
  }
  const width = () => actions.getState().draft?.layer.find(node => node.path === 'cabinet')?.attributes?.[WIDTH];
  const untouched = () => {
    assert.deepEqual(bytes, before);
    assert.equal(useViewerStore.getState().models.get('cabinet')?.ifcDataStore, dataStore);
    assert.equal(scene.occurrence(expressId)?.own.has('width'), false);
    assert.equal(useViewerStore.getState().layerStack.length, 0);
  };
  const mounted = panel();
  await mounted.until('file');
  return { ...mounted, actions, panel, width, untouched, selectedEntity, checker };
}

it('ifcx-param#95 only a current preview applies, survives reopening and can be reset or undone privately', async t => {
  const f = await mount(t);
  f.enter('900');
  await f.until('shown');
  assert.equal(f.width(), undefined);
  assert.equal(f.button(APPLY)?.disabled, false);
  type(f.field(), 'oops');
  assert.equal(f.button(APPLY)?.disabled, true, 'waiting for typed text');
  press(f.field(), 'Enter');
  await f.until('invalid');
  assert.equal(f.button(APPLY)?.disabled, true);
  f.enter('900');
  await f.until('shown');
  click(f.button(APPLY)!);
  await waitFor(() => f.width() === 0.9, '900 mm in the private overlay');
  f.untouched();
  cleanup();
  const reopened = f.panel();
  await reopened.until('shown');
  assert.equal(reopened.field().value, '900');
  assert.ok(!reopened.button(APPLY));
  reopened.enter('600');
  await reopened.until('shown');
  click(reopened.button('Restore draft values')!);
  await reopened.until('shown');
  assert.equal(reopened.field().value, '900');
  assert.equal(f.width(), 0.9);
  reopened.enter('600');
  await reopened.until('shown');
  click(reopened.button(APPLY)!);
  await waitFor(() => f.width() === 0.6, 'second application');
  click(reopened.button('Undo last apply')!);
  await waitFor(() => f.width() === 0.9 && reopened.field().value === '900', 'prior overlay and values');
  await reopened.until('shown');
  click(reopened.button('Undo last apply')!);
  await reopened.until('file');
  assert.equal(f.actions.getState().draft, null);
  assert.equal(reopened.field().value, '600');
  f.untouched();
});

it('#15913 clearing a file value requires a fallback before preview and Apply', async t => {
  const f = await mount(t, cabinetHost, true, cabinetFile({ own: { gap: 0.02, shelves: 3 } }));
  const field = (id: string) => f.ui.querySelector<HTMLInputElement>(`[data-param-input="${id}"] input`)!;
  const clear = (id: string) => { type(field(id), ''); press(field(id), 'Enter'); };
  clear('gap');
  await f.until('invalid');
  assert.equal(field('gap').getAttribute('aria-invalid'), 'true');
  assert.match(f.ui.textContent ?? '', /Enter a value for Gap/);
  assert.equal(f.button(APPLY)?.disabled, true);
  assert.equal(f.actions.getState().draft, null);

  type(field('gap'), '0.02');
  press(field('gap'), 'Enter');
  await f.until('file');
  clear('shelves');
  await f.until('shown');
  click(f.button(APPLY)!);
  await waitFor(() => !!f.button('Undo last apply'), 'default applied');
  const attrs = f.actions.getState().draft?.layer.find(node => node.path === 'cabinet')?.attributes;
  assert.equal(attrs?.['ifcxparam::value::org.example::test.cabinet::shelves'], 2);
  click(f.button('Undo last apply')!);
  await f.until('file');
  assert.equal(field('shelves').value, '3');
  f.untouched();
});

it('ifcx-param#95 a writer error leaves the applied overlay and typed correction available', async t => {
  const f = await mount(t, () => {
    const host = cabinetHost();
    return { ...host, async values(request) {
      if (request.values.width === 0.6) throw new Error('Evaluation failed');
      return host.values(request);
    } };
  });
  f.enter('900');
  await f.until('shown');
  click(f.button(APPLY)!);
  await waitFor(() => !!f.button('Undo last apply'), 'applied');
  f.enter('600');
  await f.until('shown');
  click(f.button(APPLY)!);
  await waitFor(() => !!f.ui.querySelector('[role="alert"]'), 'failure message');
  assert.match(f.ui.textContent!, /Evaluation failed/);
  assert.equal(f.width(), 0.9);
  assert.equal(f.field().value, '600');
  assert.equal(f.button(APPLY)?.disabled, false);
  f.untouched();
});

for (const stop of ['cancel', 'selection', 'room', 'close']) {
  it(`ifcx-param#95 ${stop} during Apply prevents a late draft installation`, async t => {
    const started = deferred(), finish = deferred();
    const f = await mount(t, () => {
      const host = cabinetHost();
      return { ...host, async values(request) {
        started.resolve();
        await finish.promise;
        return host.values(request);
      } };
    });
    f.enter('900');
    await f.until('shown');
    click(f.button(APPLY)!);
    await waitFor(started.settled, 'writer started');
    assert.equal(f.button(APPLY)?.disabled, true);
    if (stop === 'cancel') click(f.button('Cancel')!);
    if (stop === 'selection') {
      useViewerStore.setState({ selectedEntity: { ...f.selectedEntity, modelId: 'other' } });
      useViewerStore.setState({ selectedEntity: f.selectedEntity });
    }
    if (stop === 'room') useViewerStore.setState({ collabRoomModels: new Map([['cabinet', { slotId: 'slot', pathPrefix: '/slot' }]]) });
    if (stop === 'close') cleanup();
    finish.resolve();
    await waitFor(() => !f.actions.getState().busy, 'writer ended');
    assert.equal(f.actions.getState().draft, null);
    if (stop === 'cancel') {
      assert.equal(f.field().value, '600');
      assert.equal(f.ui.querySelector('[role="alert"]'), null);
    }
    f.untouched();
  });
}

it('ifcx-param#95 a preview that could not be drawn cannot be applied', async t => {
  const f = await mount(t, cabinetHost, false);
  f.enter('900');
  await f.until('undrawable');
  assert.equal(f.button(APPLY)?.disabled, true);
  assert.equal(f.actions.getState().draft, null);
});

it('ifcx-param#95 the panel offers preview alone for a room-owned model', async t => {
  const f = await mount(t);
  cleanup();
  useViewerStore.setState({ collabRoomModels: new Map([['cabinet', { slotId: 'slot', pathPrefix: '/slot' }]]) });
  const shared = f.panel();
  await shared.until('file');
  shared.enter('900');
  await shared.until('shown');
  assert.ok(!shared.button(APPLY));
  assert.ok(shared.button('Restore the values of the file'));
});

for (const mode of ['hidden', 'disabled'] as const) {
  it(`#15905 releases pending typing when a delayed check makes Gap ${mode}`, async t => {
    const f = await mount(t);
    const resume = deferred();
    f.checker.check = async (_open, values) => {
      await resume.promise;
      return { problems: [], failedChecks: [], hidden: [], disabled: [], [mode]: values.shelves === 0 ? ['gap'] : [] };
    };
    const field = (id: string) => f.ui.querySelector<HTMLInputElement>(`[data-param-input="${id}"] input`)!;
    type(field('shelves'), '0');
    press(field('shelves'), 'Enter');
    type(field('gap'), '15');
    assert.equal(f.button(APPLY)?.disabled, true);
    resume.resolve();
    await f.until('shown');
    assert.equal(field('gap'), null);
    assert.equal(f.button(APPLY)?.disabled, false);
    click(f.button(APPLY)!);
    await waitFor(() => !!f.actions.getState().draft, 'shelf change applied');
    const attributes = f.actions.getState().draft?.layer.find(node => node.path === 'cabinet')?.attributes;
    assert.equal(attributes?.['ifcxparam::value::org.example::test.cabinet::shelves'], 0);
    assert.equal(attributes?.['ifcxparam::value::org.example::test.cabinet::gap'], undefined);
  });
}

it('#15905 a second model can apply its preview after the foreign draft owner closes', async t => {
  const f = await mount(t);
  f.enter('900');
  await f.until('shown');
  click(f.button(APPLY)!);
  await waitFor(() => f.width() === 0.9, 'first model applied');
  const first = f.actions.getState().draft;
  cleanup();

  const { dataStore, geometryResult } = await parseIfcxViewerModel(new TextEncoder().encode(cabinetFile()).buffer);
  const scene = (dataStore as IfcxDataStore).parametric!;
  const [expressId] = scene.expressIds;
  const selectedEntity = { modelId: 'second', expressId };
  const models = new Map(useViewerStore.getState().models);
  models.set('second', { ...fixtureModel('second', { idOffset: 2_000_000 }), ifcDataStore: dataStore, geometryResult, maxExpressId: 1000 });
  useViewerStore.setState({ models, selectedEntity });
  const second = f.panel(selectedEntity, scene);
  await second.until('file');
  second.enter('900');
  await second.until('shown');
  click(second.button(APPLY)!);
  await waitFor(() => !!second.ui.querySelector('[role="alert"]'), 'first draft protected');
  assert.equal(f.actions.getState().draft, first);
  useViewerStore.getState().removeModel('cabinet');
  assert.equal(f.actions.getState().draft, null);
  assert.equal(useViewerStore.getState().selectedEntity?.modelId, 'second');
  click(second.button(APPLY)!);
  await waitFor(() => !!f.actions.getState().draft || !!second.ui.querySelector('[role="alert"]'), 'second application finished');
  assert.equal(f.actions.getState().draft?.modelId, 'second');
  assert.equal(f.width(), 0.9);
  assert.equal(second.ui.querySelector('[role="alert"]'), null);
});

it('#15905 a stale panel cannot overwrite a newer draft of its own model', async t => {
  const f = await mount(t);
  f.enter('900');
  await f.until('shown');
  const newer = await f.actions.changeDraft('cabinet', [{ op: 'set_inputs', path: 'cabinet', inputs: { width: 0.75 } }]);
  click(f.button(APPLY)!);
  await waitFor(() => !!f.ui.querySelector('[role="alert"]'), 'stale edit refused');
  assert.equal(f.actions.getState().draft, newer);
  assert.equal(f.width(), 0.75);
});

it('#15905 discarding the panel’s own baseline invalidates an unapplied preview', async t => {
  const f = await mount(t);
  f.enter('900');
  await f.until('shown');
  click(f.button(APPLY)!);
  await waitFor(() => !!f.button('Undo last apply'), 'applied baseline');
  f.enter('600');
  await f.until('shown');
  await f.actions.discardDraft();
  click(f.button(APPLY)!);
  await waitFor(() => !!f.ui.querySelector('[role="alert"]') || !!f.actions.getState().draft, 'application finished');
  assert.ok(f.ui.querySelector('[role="alert"]'));
  assert.equal(f.actions.getState().draft, null);
});

it('#15905 federated selection applies and undoes only the second occurrence in model two without publishing', async t => {
  const state = useViewerStore.getState;
  let loader!: ReturnType<typeof useIfcLoader>;
  function Loader() {
    loader = useIfcLoader();
    useModelSelection();
    return null;
  }
  render(<Loader />);

  // Both models deliberately reuse the same local ids and paths. Each cabinet
  // needs its own Body so it can be previewed independently of its sibling.
  async function load(modelId: string, kind: 'primary' | 'federated', shelves: number) {
    const file = JSON.parse(cabinetFile({ own: { width: 0.6, shelves } })) as IfcxFile;
    const node = (path: string) => file.data.find(entry => entry.path === path)!;
    node('storey').children!.second = 'second';
    file.data.push(
      { ...node('cabinet'), path: 'second', children: { Body: 'secondBody' } },
      { ...node('body'), path: 'secondBody' },
    );
    const text = JSON.stringify(file);
    await act(async () => loader.loadFile(new File([text], modelId + '.ifcx'), { kind, modelId }));
    assert.equal(state().error, null);
    const store = state().models.get(modelId)?.ifcDataStore as IfcxDataStore | null | undefined;
    assert.ok(store?.parametric);
    const scene = store.parametric;
    const ids = [...scene.expressIds];
    assert.deepEqual(ids.map(id => scene.occurrence(id)?.path), ['cabinet', 'second']);
    return { store, scene, text, id: ids[1] };
  }

  const one = await load('one', 'primary', 2);
  const two = await load('two', 'federated', 3);
  assert.equal(one.id, two.id);
  assert.ok(state().models.get('two')!.idOffset > 0);
  const globalId = state().toGlobalId('two', two.id);
  assert.notEqual(globalId, two.id);
  act(() => state().setSelectedEntityId(globalId));
  const selected = state().selectedEntity!;
  assert.deepEqual(selected, { modelId: 'two', expressId: two.id });
  const scene = selectedParametricScene(selected, state().models, state().ifcDataStore);
  assert.ok(scene && scene === two.scene);

  const actions = createViewerDraftActions(cabinetHost);
  t.after(actions.dispose);
  const layers = await getBrowserLayerStore();
  let publishEvents = 0;
  t.after(subscribeLayerPublish(() => { publishEvents++; }));
  const published = () => ({ layers: layers.listLayers(), refs: layers.listRefs() });
  const before = published();
  const unchanged = () => {
    for (const [id, loaded] of [['one', one], ['two', two]] as const) {
      assert.equal(state().models.get(id)?.ifcDataStore, loaded.store);
      assert.equal(loaded.store.source.decodeUtf8(0, loaded.store.source.byteLength), loaded.text);
      assert.equal(loaded.scene.occurrence(loaded.id)?.values.width, 0.6);
    }
    assert.equal(state().layerStack.length, 0);
    assert.equal(publishEvents, 0);
    assert.deepEqual(published(), before);
  };
  const widths = (id: string) => {
    const paths = ['cabinet', 'second'];
    const { file } = actions.readDraft(id, paths);
    return paths.map(path => file.data.find(node => node.path === path)?.attributes?.[WIDTH]);
  };
  const services = () => ({
    draftActions: actions, evaluator: new CabinetEvaluator(), dispose() {},
    checker: { check: async () => ({ problems: [], failedChecks: [], hidden: [], disabled: [] }) },
    preview: createOccurrencePreview(selected.modelId, selected.expressId, scene),
  });
  const ui = render(<ParamPanel {...selected} scene={scene} services={services} />);
  const trigger = ui.querySelector('button')!;
  if (trigger.getAttribute('aria-expanded') !== 'true') click(trigger);
  const button = (label: string) => [...ui.querySelectorAll('button')].find(b => b.textContent === label);
  const field = () => ui.querySelector<HTMLInputElement>('[data-param-input="width"] input')!;
  await waitFor(() => ui.querySelector('output')?.dataset.paramStatus === 'file', 'loaded cabinet');
  type(field(), '900');
  press(field(), 'Enter');
  await waitFor(() => button(APPLY)?.disabled === false, 'second cabinet preview');
  assert.deepEqual([...useMeshPreviews.getState().previews.keys()], [globalId]);
  assert.equal(actions.getState().draft, null);
  click(button(APPLY)!);
  await waitFor(() => !!button('Undo last apply'), 'applied overlay');
  assert.equal(actions.getState().draft?.modelId, 'two');
  assert.deepEqual(widths('one'), [0.6, 0.6]);
  assert.deepEqual(widths('two'), [0.6, 0.9]);
  unchanged();

  click(button('Undo last apply')!);
  await waitFor(() => ui.querySelector('output')?.dataset.paramStatus === 'file', 'file restored');
  assert.equal(field().value, '600');
  assert.equal(actions.getState().draft, null);
  assert.equal(useMeshPreviews.getState().previews.size, 0);
  assert.deepEqual(widths('one'), [0.6, 0.6]);
  assert.deepEqual(widths('two'), [0.6, 0.6]);
  unchanged();
});
