/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** An annotation creation that is stopped says so, whichever control stopped it. */
import '@/test/setup-dom.js';
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import { useViewerStore } from '@/store';
import { clearGlobalRefs, setGlobalRendererRef } from '@/hooks/useBCF';
import { appearanceAssets } from '@/lib/appearance/model-assets';
import { placementFrameKey } from '@/lib/model-placement/persistence';
import { facadeModel } from '@/test/facade-grouping-fixture';
import { cleanup, click, renderCommits, waitFor } from '@/test/render';
import { AppearanceAnnotationFields } from './AppearanceAnnotationFields';

const original = useViewerStore.getState();
const worker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';
const owner = { kind: 'source' as const, id: 'annotation-fields-test' };
let planning = 0;
/** Accepts the plan request and never answers, so the creation stays in progress. */
class SilentWorker {
  postMessage() { planning++; }
  terminate() {}
}

beforeEach(async () => {
  planning = 0;
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: SilentWorker });
  const model = await facadeModel();
  const asset = await appearanceAssets.add(new Uint8Array(Buffer.from(PNG, 'base64')), { owner });
  act(() => {
    useViewerStore.setState({ models: new Map([[model.id, model]]), activeModelId: model.id,
      editEnabled: true, mutationViews: new Map() });
    useViewerStore.setState({ appearanceReferences: new Map([['drawing', { id: 'drawing', assetId: asset.id, sourceId: 'source',
      cornersIfcWorld: [[0, 1, 0], [1, 1, 0], [1, 0, 0], [0, 0, 0]], frameKey: placementFrameKey(useViewerStore.getState()),
      visible: true, locked: false, opacity: 1 }]]) });
  });
  // The creation is stopped before anything is drawn; only the renderer's presence is read.
  setGlobalRendererRef({ current: {} as Renderer });
});
afterEach(() => {
  cleanup(); clearGlobalRefs(); appearanceAssets.releaseOwner(owner); act(() => useViewerStore.setState(original, true));
  if (worker) Object.defineProperty(globalThis, 'Worker', worker); else Reflect.deleteProperty(globalThis, 'Worker');
});

const fields = (disabled: boolean) => <AppearanceAnnotationFields referenceId="drawing" name="Plan" disabled={disabled} />;
async function startCreation() {
  const mounted = renderCommits(fields(false), () => null);
  const create = [...mounted.container.querySelectorAll('button')].find((b) => b.textContent === 'Create annotation');
  assert.ok(create); assert.equal(create.disabled, false);
  click(create);
  const status = () => mounted.container.querySelector('[role="status"], [role="alert"]')?.textContent;
  await waitFor(() => planning === 1, 'the plan request');
  assert.equal(status(), 'Creating textured annotation…');
  const stopped = () => waitFor(() => mounted.container.querySelector('[aria-busy="true"]') === null, 'the creation stops');
  return { ...mounted, status, stopped };
}

test('locking the drawing during a creation reports it as cancelled', async () => {
  const { rerender, status, stopped } = await startCreation();
  rerender(fields(true));
  await stopped();
  assert.equal(status(), 'Annotation creation cancelled.');
});

test('closing the section during a creation reports it as cancelled', async () => {
  const { container, status, stopped } = await startCreation();
  const details = container.querySelector('details');
  assert.ok(details);
  act(() => { details.open = false; details.dispatchEvent(new window.Event('toggle')); });
  await stopped();
  assert.equal(status(), 'Annotation creation cancelled.');
});
