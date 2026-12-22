/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it, mock } from 'node:test';
import type { Renderer } from '@ifc-lite/renderer';
import { dismiss, getToasts } from '../../components/ui/toast-store.js';
import { getGlobalRenderer, setGlobalRendererRef } from '../../lib/renderer-ref.js';
import { StaleIndexWarning, UnboundedSessionCoordinator } from '../../lib/unbounded/unbounded-coordinator.js';
import { UncutPartsWarning } from '../../lib/unbounded/unbounded-tile-demand.js';
import { useViewerStore } from '../../store/index.js';
import { loadUnboundedIfc } from './unboundedIfcLoad.js';

const previousRenderer = getGlobalRenderer();
const gpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');
afterEach(() => {
  mock.restoreAll();
  if (gpu) Object.defineProperty(navigator, 'gpu', gpu);
  else Reflect.deleteProperty(navigator, 'gpu');
  setGlobalRendererRef({ current: previousRenderer });
  useViewerStore.getState().clearAllModels();
  for (const { id } of getToasts()) dismiss(id);
});

const model = (id: string) => ({
  id, name: id + '.ifc', ifcDataStore: null, geometryResult: null, visible: true, collapsed: false,
  schemaVersion: 'IFC4' as const, loadedAt: 0, fileSize: 13, idOffset: 0, maxExpressId: 0xffffffff,
  loadState: 'streaming-geometry' as const, isUnboundedStreaming: true,
});

it('shows one lasting notice with the number of uncut parts, also after another warning (#14136)', async () => {
  const messages = () => getToasts().map(item => item.message);
  const uncut = () => messages().filter(message => message.includes('without'));
  Object.defineProperty(navigator, 'gpu', { configurable: true, value: {} });
  setGlobalRendererRef({ current: { getGPUDevice: () => ({}), getPipeline: () => ({}) } as unknown as Renderer });
  mock.method(UnboundedSessionCoordinator.prototype, 'start',
    async (callbacks: Parameters<UnboundedSessionCoordinator['start']>[0]) => {
      callbacks.onAdmitted();
      callbacks.onWarning(new Error('Incomplete IFC tile 1'));
      callbacks.onWarning(new UncutPartsWarning(Uint32Array.of(10)));
      assert.deepEqual(messages(), [
        'Incomplete IFC tile 1', '1 part is shown without the openings of the element it belongs to, because cutting them would take too long.',
      ]);
      callbacks.onWarning(new UncutPartsWarning(Uint32Array.of(10, 11, 12)));
      assert.deepEqual(uncut(), ['3 parts are shown without the openings of the elements they belong to, because cutting them would take too long.']);
      assert.equal(useViewerStore.getState().models.get('slab')?.uncutPartCount, 3, 'the number outlasts the notice');
      dismiss(getToasts().find(item => item.message === uncut()[0])!.id);
      callbacks.onWarning(new UncutPartsWarning(Uint32Array.of(11)));
      assert.deepEqual(uncut(), [], 'a tile that is meshed again brings no news');
      callbacks.onWarning(new UncutPartsWarning(Uint32Array.of(13)));
      callbacks.onWarning(new StaleIndexWarning());
      assert.deepEqual([uncut(), useViewerStore.getState().models.get('slab')?.uncutPartCount], [[], 0], 'the file is another one now');
      callbacks.onWarning(new UncutPartsWarning(Uint32Array.of(10)));
      assert.equal(uncut().length, 1);
      assert.match(uncut()[0]!, /^1 part /);
    });
  await loadUnboundedIfc({
    file: new File(['ISO-10303-21;'], 'slab.ifc'), modelId: 'slab', signal: new AbortController().signal, isCurrent: () => true,
    begin: () => useViewerStore.getState().upsertModel(model('slab')),
    publish: () => {}, settle: () => {}, onError: message => assert.fail(message),
  });
  assert.equal(uncut().length, 1);
  useViewerStore.getState().removeModel('slab');
  assert.deepEqual(uncut(), [], 'the notice goes with its model');
});

for (const [name, end] of [
  ['the load is cancelled', (load: AbortController) => load.abort()],
  ['another file replaces the model', () => {
    useViewerStore.getState().clearAllModels();
    useViewerStore.getState().upsertModel(model('other'));
  }],
] as const) {
  it(`removes the notice when ${name} (#14136)`, async () => {
    const load = new AbortController();
    Object.defineProperty(navigator, 'gpu', { configurable: true, value: {} });
    setGlobalRendererRef({ current: { getGPUDevice: () => ({}), getPipeline: () => ({}) } as unknown as Renderer });
    mock.method(UnboundedSessionCoordinator.prototype, 'start',
      async (callbacks: Parameters<UnboundedSessionCoordinator['start']>[0]) => {
        callbacks.onAdmitted();
        callbacks.onWarning(new UncutPartsWarning(Uint32Array.of(10)));
        assert.equal(getToasts().length, 1);
        end(load);
        assert.equal(getToasts().length, 0);
      });
    await loadUnboundedIfc({
      file: new File(['ISO-10303-21;'], 'slab.ifc'), modelId: 'slab', signal: load.signal, isCurrent: () => true,
      begin: () => useViewerStore.getState().upsertModel(model('slab')),
      publish: () => {}, settle: () => {}, onError: message => assert.fail(message),
    });
  });
}
