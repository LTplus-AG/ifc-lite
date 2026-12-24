/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12980: an OPFS reopen of an empty viewer resets it and registers its row
 * before it knows whether the stored scene can be used. These drive the real
 * loader with a stand-in for the reopen handler, which is where that gap is.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useViewerStore } from '@/store';
import { click, waitFor } from '@/test/render.js';
import { loadDialogs } from '@/test/dialog-host.js';
import { buildTriangleGlb } from '@/test/triangle-glb.js';
import { registerOpfsFastReopen, type OpfsFastReopenHandler } from './opfsReopenBridge.js';
import { useIfcLoader } from './useIfcLoader.js';

const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
const coordinateInfo = { originShift: box.min, originalBounds: box, shiftedBounds: box, hasLargeCoordinates: false };
/** A second model's offset after a first whose highest express id is `max`: one gap id plus the overlay headroom. */
const offsetAfter = (max: number) => max + 1_000_001;

let api: ReturnType<typeof useIfcLoader>;
let root: Root, container: HTMLDivElement;
function Probe() { api = useIfcLoader(); return null; }

function replace(t: TestContext, target: object, key: PropertyKey, descriptor: PropertyDescriptor): void {
  const before = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, ...descriptor });
  t.after(() => { if (before) Object.defineProperty(target, key, before); else Reflect.deleteProperty(target, key); });
}

/** The reopen needs workers to exist; the source hasher, which starts one, gets its "no identity" answer. */
class SilentWorker {
  onmessage: ((event: { data: undefined }) => void) | null = null;
  postMessage(): void { queueMicrotask(() => this.onmessage?.({ data: undefined })); }
  terminate(): void {}
}

/** Offer the loader a stored snapshot whose reopen runs `handler`. */
function storeSnapshot(t: TestContext, handler: OpfsFastReopenHandler): void {
  replace(t, navigator, 'storage', { value: { getDirectory() {} } });
  replace(t, globalThis, 'Worker', { value: SilentWorker });
  registerOpfsFastReopen(handler);
  t.after(() => registerOpfsFastReopen(null));
}

beforeEach(async () => {
  useViewerStore.getState().resetViewerState();
  useViewerStore.getState().clearAllModels();
  useViewerStore.setState({ mergeLayers: false });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const { ConfirmDialogHost } = await loadDialogs();
  await act(async () => { root.render(<><Probe /><ConfirmDialogHost /></>); });
});

afterEach(async () => {
  useViewerStore.getState().activeLoadCanceller?.();
  await act(async () => root.unmount());
  container.remove();
});

it('#12980 a snapshot that misses after its reset leaves no row when the size prompt is then declined', async (t) => {
  const step = `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n/*${' '.repeat(4096)}*/\nENDSEC;\nEND-ISO-10303-21;`;
  const file = new File([step], 'declined.ifc');
  // No size is both small enough for a snapshot and large enough for the prompt today, so it grows in between.
  let size = file.size;
  replace(t, navigator, 'deviceMemory', { value: 8 });
  replace(t, file, 'size', { get: () => size });
  storeSnapshot(t, async ({ beginLoad, modelId }) => {
    beginLoad(true);
    assert.equal(useViewerStore.getState().models.get(modelId)?.loadState, 'streaming-geometry');
    size = 1.26e9;
    return 'miss';
  });
  const errors: string[] = [];
  let loading: Promise<void> | undefined;
  await act(async () => { loading = api.loadFile(file, { kind: 'primary', modelId: 'declined' }, { onLoadError: (message) => errors.push(message) }); });
  await waitFor(() => !!document.querySelector('[role="alertdialog"]'), 'the size prompt');
  click(document.querySelector('[role="alertdialog"] button')!);
  await act(async () => { await loading; });
  const state = useViewerStore.getState();
  assert.deepEqual([...state.models.keys()], []);
  assert.deepEqual([state.loading, state.error, errors], [false, null, []], 'declining is not a failure to report');
});

const glb = (name: string, expressId: number, padding = 0) =>
  new File([buildTriangleGlb(expressId), new Uint8Array(padding)], name, { type: 'model/gltf-binary' });

for (const outcome of ['served', 'miss'] as const) {
  it(`#12980 an add that joins a begun snapshot takes its ids after the primary (${outcome})`, async (t) => {
    let adding: Promise<void> | undefined;
    storeSnapshot(t, async ({ beginLoad, finalizeModel }) => {
      beginLoad(true);
      adding = api.loadFile(glb('added.glb', 42), { kind: 'federated', modelId: 'added' });
      // Long enough for the add to finish if nothing holds it back.
      for (let waited = 0; waited < 40 && !useViewerStore.getState().models.has('added'); waited++) await new Promise((done) => setTimeout(done, 5));
      if (outcome === 'miss') return 'miss';
      await finalizeModel(null, { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo }, 'IFC4', {
        loadState: 'complete', cacheState: 'hit', loadPath: 'cache', maxExpressId: 1000, publishWith: (publish) => publish(),
      });
      return 'served';
    });
    await act(async () => {
      await api.loadFile(glb('primary.glb', 1000, 4096), { kind: 'primary', modelId: 'primary' });
      await adding;
    });
    const { models } = useViewerStore.getState();
    assert.deepEqual([...models.values()].map(({ id, idOffset }) => [id, idOffset]), [['primary', 0], ['added', offsetAfter(1000)]]);
    assert.equal(models.get('primary')?.loadState, 'complete');
    assert.equal(models.get('added')?.geometryResult?.meshes[0]?.expressId, 42 + offsetAfter(1000));
  });
}
