/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { afterEach, before, it, type TestContext } from 'node:test';
import { initDiff } from '@ifc-lite/diff';
import { act } from 'react';
import { resolve } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import type { LayerStackEntry } from '@/store/slices/layerStackSlice';
import { cleanup, click, render } from '@/test/render.js';
import { LayersPanel } from './LayersPanel.js';

before(async () => {
  // Leave only the real paint yield pending when we click Inspect.
  await Promise.all([initDiff(), import('@ifc-lite/merge')]);
});

afterEach(() => {
  cleanup();
  useViewerStore.getState().clearLayerStack();
});

function stack(path: string): LayerStackEntry[] {
  return [{
    // The parser can reuse row IDs across different compositions.
    id: 'layer-1', name: 'model.ifcx', nodeCount: 1, byteLength: 1,
    file: {
      header: { id: path, ifcxVersion: '1', dataVersion: '1', author: 'test', timestamp: '2026-09-20T00:00:00Z' },
      imports: [], schemas: {},
      data: [{ path, attributes: { 'bsi::ifc::class': { code: 'IfcWall', uri: 'u' } } }],
    },
  }];
}

function loadStack(path: string): void {
  act(() => useViewerStore.getState().setLayerStack(stack(path), null, path));
}

async function mount(): Promise<HTMLElement> {
  loadStack('old-wall');
  const panel = render(<LayersPanel onClose={() => {}} />);
  await act(async () => { await setImmediate(); });
  return panel;
}

function inspect(t: TestContext, panel: HTMLElement): () => Promise<void> {
  const label = resolve('layersPanel.panel.changesButton');
  const button = [...panel.querySelectorAll('button')].find((element) => element.textContent === label);
  assert.ok(button && !button.disabled, 'Inspect is available for the current stack');
  const timers: Array<() => void> = [];
  const timer = t.mock.method(globalThis, 'setTimeout', (callback: () => void) => {
    timers.push(callback);
  });
  try {
    click(button);
  } finally {
    timer.mock.restore();
  }
  assert.strictEqual(timers.length, 1, 'Inspect started the paint yield');
  assert.strictEqual(useViewerStore.getState().layerDiffBusy, true);
  return async () => {
    await act(async () => {
      timers[0]();
      await setImmediate();
    });
  };
}

it('discards an Inspect result after its stack is replaced (#12404)', async (t) => {
  const panel = await mount();
  const settleOld = inspect(t, panel);
  loadStack('new-wall');
  await settleOld();
  assert.strictEqual(useViewerStore.getState().layerStackDiff, null);
  assert.strictEqual(useViewerStore.getState().layerDiffBusy, false);
  assert.doesNotMatch(panel.textContent ?? '', /old-wall/);
});

it('shows the current stack contribution after Inspect settles (#12404)', async (t) => {
  const panel = await mount();
  const settle = inspect(t, panel);
  await settle();
  assert.strictEqual(useViewerStore.getState().layerDiffBusy, false);
  assert.deepStrictEqual(useViewerStore.getState().layerStackDiff?.diff.added, ['old-wall']);
  assert.match(panel.textContent ?? '', /old-wall/);
});

for (const oldFirst of [true, false]) {
  it(`keeps a newer Inspect authoritative when the old request settles ${oldFirst ? 'first' : 'last'} (#12404)`, async (t) => {
    const panel = await mount();
    const settleOld = inspect(t, panel);
    loadStack('new-wall');
    const settleNew = inspect(t, panel);
    if (oldFirst) {
      await settleOld();
      assert.strictEqual(useViewerStore.getState().layerDiffBusy, true);
      assert.strictEqual(useViewerStore.getState().layerStackDiff, null);
      await settleNew();
    } else {
      await settleNew();
      await settleOld();
    }
    assert.strictEqual(useViewerStore.getState().layerDiffBusy, false);
    assert.deepStrictEqual(useViewerStore.getState().layerStackDiff?.diff.added, ['new-wall']);
    assert.match(panel.textContent ?? '', /new-wall/);
    assert.doesNotMatch(panel.textContent ?? '', /old-wall/);
  });
}
