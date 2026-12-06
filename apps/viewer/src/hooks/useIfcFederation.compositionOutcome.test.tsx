/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12335: a federated IFCX composition that fails reports it on the error card
 * and resolves; it does not throw. Callers that announce success (Load merged
 * ref, Flow publish, a layer draft) read the resolved outcome instead, so it
 * must say whether this stack is now the loaded scene.
 *
 * Real loader, real composition: the bad overlay fails `composeIfcxViewerModel`.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useViewerStore } from '@/store';
import { useIfcFederation } from './useIfcFederation.js';
import { useIfcLoader } from './useIfcLoader.js';

function ifcxFile(name: string, id = 'h'): File {
  const json = { header: { id, ifcxVersion: 'ifcx-alpha', dataVersion: '1', author: 't', timestamp: '' }, imports: [], schemas: {}, data: [] };
  return new File([JSON.stringify(json)], name, { type: 'application/json' });
}
const badOverlay = () => new File(['{ not json'], 'overlay.ifcx', { type: 'application/json' });

let hookApi: ReturnType<typeof useIfcFederation> | null = null;
function Probe(): null {
  hookApi = useIfcFederation(useIfcLoader().loadFile);
  return null;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(async () => {
  const state = useViewerStore.getState();
  state.resetViewerState();
  state.clearAllModels();
  state.clearLayerStack();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<Probe />));
});

afterEach(async () => {
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  container?.remove();
});

it('#12335 loadFederatedIfcx resolves loaded for a composed stack and failed when the composition failed', async () => {
  assert.equal(await act(async () => hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx')])), 'loaded');
  assert.equal(await act(async () => hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx'), badOverlay()])), 'failed');
  assert.match(useViewerStore.getState().error ?? '', /Federated IFCX loading failed/, 'the card says why');
});

it('#12335 loadFederatedIfcx resolves failed for a file that is not IFCX', async () => {
  const step = new File(['ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n'], 'model.ifcx');
  assert.equal(await act(async () => hookApi!.loadFederatedIfcx([step])), 'failed');
});

it('#12335 addIfcxOverlays resolves loaded for a composed overlay and failed when the recomposition failed', async () => {
  assert.equal(await act(async () => hookApi!.addIfcxOverlays([ifcxFile('overlay.ifcx')])), 'failed', 'no IFCX model to add to');
  await act(async () => hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx')]));
  assert.equal(await act(async () => hookApi!.addIfcxOverlays([ifcxFile('overlay.ifcx', 'o')])), 'loaded');
  assert.equal(useViewerStore.getState().layerStack.length, 2);
  assert.equal(await act(async () => hookApi!.addIfcxOverlays([badOverlay()])), 'failed');
});

it('#12335 a composition cancelled during its parse resolves failed, with no error card', async () => {
  let cancelled = false;
  const stop = useViewerStore.subscribe((state) => {
    if (cancelled || state.progress?.phase !== 'Parsing IFCX (client-side)') return;
    cancelled = true;
    state.activeLoadCanceller?.();
  });
  try {
    assert.equal(await act(async () => hookApi!.loadFederatedIfcx([ifcxFile('base.ifcx')])), 'failed');
    assert.ok(cancelled, 'the user cancelled while the stack composed');
    assert.equal(useViewerStore.getState().error, null, 'a cancel is not an error, yet nothing loaded');
  } finally {
    stop();
  }
});
