/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12335: "Load merged ref" toasted "Loaded ref ..." whenever the composition
 * call returned, and a failed composition returns (its card says why). The
 * success toast now needs the composition to have loaded.
 *
 * Real section, real local layer store and merge, real loader. The failure is
 * loadFile's preflight read of the stack's base file.
 */
import '@/test/setup-dom.js';
import { afterEach, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, click, render, settle, waitFor } from '@/test/render.js';
import { resolve } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { DEFAULT_LOCAL_REF, getBrowserLayerStore } from '@/lib/layers/browser-store';
import { computeLayerId, setProvenance, type IfcxFile } from '@ifc-lite/ifcx';
import { LayerMergeSection } from './LayerMergeSection.js';

function layer(intent: string): IfcxFile {
  const draft: IfcxFile = {
    header: { id: '', ifcxVersion: 'ifcx-alpha', dataVersion: '1', author: 'test', timestamp: '2026-09-20T00:00:00Z' },
    imports: [], schemas: {}, data: [],
  };
  const withProvenance = setProvenance(draft, {
    v: 1, author: { kind: 'human', principal: 'tester' }, intent, created: '2026-09-20T00:00:00Z',
    base: null, parents: [], scope_claim: [], identity_map: [], checks: [], merge: null, signatures: [],
  });
  return { ...withProvenance, header: { ...withProvenance.header, id: computeLayerId(withProvenance) } };
}

afterEach(async () => {
  cleanup();
  for (const item of getToasts()) dismiss(item.id);
  const state = useViewerStore.getState();
  state.resetViewerState();
  state.clearAllModels();
  state.clearLayerStack();
  await settle();
});

const button = (key: Parameters<typeof resolve>[0]) => [...document.querySelectorAll('button')].find((el) => el.textContent?.trim() === resolve(key).trim());
async function press(key: Parameters<typeof resolve>[0]): Promise<void> {
  const el = button(key);
  assert.ok(el, `the ${key} button is rendered`);
  click(el);
  await settle();
}

/** Merges a fresh candidate into the local ref and leaves the section showing "Load merged ref". */
async function mergeIntoLocalRef(intent: string): Promise<void> {
  const store = await getBrowserLayerStore();
  const base = layer(`${intent} base`), candidate = layer(intent);
  store.storeLayer(base);
  store.storeLayer(candidate);
  store.setRef(DEFAULT_LOCAL_REF, { layers: [base.header.id] });
  render(<LayerMergeSection />);
  await settle();
  const trigger = document.querySelector(`[role="combobox"][aria-label="${resolve('layersPanel.merge.candidateLayerLabel')}"]`);
  assert.ok(trigger, 'the candidate select is rendered');
  click(trigger);
  await settle();
  const option = [...document.querySelectorAll('[role="option"]')].find((el) => el.textContent?.trim().endsWith(intent));
  assert.ok(option, 'the candidate is offered');
  click(option);
  await settle();
  await press('layersPanel.merge.previewButton');
  await press('layersPanel.merge.mergeButton');
  await waitFor(() => button('layersPanel.merge.loadMergedRefButton') !== undefined, 'the merge completed');
}

const loadedRefToasts = () => getToasts().filter((item) => item.type === 'success' && item.message.startsWith("Loaded ref '"));

it('#12335 a failed composition of the merged ref shows no success toast', async (t: TestContext) => {
  await mergeIntoLocalRef('failing load');
  // loadFile's preflight read of the base file (a Blob slice) fails: loadFile reports it and returns.
  const realArrayBuffer = Blob.prototype.arrayBuffer;
  t.mock.method(Blob.prototype, 'arrayBuffer', async function (this: Blob) {
    if (!(this instanceof File)) throw new DOMException('gone', 'NotReadableError');
    return realArrayBuffer.call(this);
  });
  await press('layersPanel.merge.loadMergedRefButton');
  await waitFor(() => useViewerStore.getState().error !== null, 'the composition failed');

  assert.deepEqual(loadedRefToasts().map((item) => item.message), [], 'no "Loaded ref" over the error card');
});

it('#12335 control: a merged ref that composes shows the success toast', async () => {
  await mergeIntoLocalRef('loading ref');
  await press('layersPanel.merge.loadMergedRefButton');
  await waitFor(() => loadedRefToasts().length > 0, 'the success toast');
  const merged = (await getBrowserLayerStore()).getRef(DEFAULT_LOCAL_REF)?.layers;
  assert.deepEqual(useViewerStore.getState().layerStack.map((entry) => entry.file.header.id), merged, 'the merged ref is the composed stack');
});
