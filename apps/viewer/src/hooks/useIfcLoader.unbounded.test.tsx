/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { act } from 'react';
import { cleanup, render } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { useViewerStore } from '@/store';
import type { Renderer } from '@ifc-lite/renderer';
import { getGlobalRenderer, setGlobalRendererRef } from '@/lib/renderer-ref.js';
import { streamingCoordinates, streamingFrame } from './ingest/unboundedIfcLoad.js';
import * as coordinator from '../lib/unbounded/unbounded-coordinator.js';
import { useIfcLoader } from './useIfcLoader.js';

for (const [gate, size, message] of [
  ['WebGPU', 0, /WebGPU/], ['OPFS', 0, /OPFS/],
  ['WebGPU', 2 ** 31, /WebGPU/], ['quota', 2 ** 31, /Clear cached models/],
  ['estimate', 2 ** 31, /storage estimate/], ['sync', 2 ** 31, /FileSystemSyncAccessHandle/],
  ['persistence', 2 ** 31 + 1, /persistent browser storage/],
] as const) {
  it(`keeps the displayed model when ${gate} preflight fails at ${size || 'opt-in'} (#13165)`, async () => {
    const location = Object.getOwnPropertyDescriptor(globalThis, 'location');
    const previousRenderer = getGlobalRenderer();
    const worker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
    const storage = Object.getOwnPropertyDescriptor(navigator, 'storage');
    const gpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');
    let terminations = 0;
    const url = new URL(size ? 'https://example.test/' : 'https://example.test/?perf.unbounded=1');
    const requests: string[] = [];
    Object.defineProperty(globalThis, 'location', { value: url, configurable: true });
    useViewerStore.getState().resetViewerState();
    useViewerStore.getState().clearAllModels();
    useViewerStore.setState({ ...fixtureModels(fixtureModel('existing')), mergeLayers: false });
    let api: ReturnType<typeof useIfcLoader>;
    function Probe() { api = useIfcLoader(); return null; }
    const errors: string[] = [];
    let resets = 0;
    const step = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;";
    const file = new File([step], 'replacement.ifc');
    if (size) {
      // Simulate a multi-GiB source without allocating it. Only the header may be read.
      Object.defineProperty(file, 'size', { value: size });
      file.arrayBuffer = () => { throw new Error('whole file read'); };
    }
    try {
      if (gate !== 'WebGPU') {
        Object.defineProperty(navigator, 'gpu', { configurable: true, value: {} });
        setGlobalRendererRef({ current: { getGPUDevice: () => ({}), getPipeline: () => ({}) } as unknown as Renderer });
        Object.defineProperty(navigator, 'storage', { configurable: true, value: gate === 'OPFS' ? undefined : {
          getDirectory: async () => { throw new Error('worker only'); },
          estimate: async () => {
            if (gate === 'estimate') throw new Error('blocked');
            return { quota: 2 ** 32, usage: gate === 'quota' ? 2 ** 32 : 0 };
          },
          persisted: async () => false,
          persist: async () => { requests.push('persist'); return false; },
        } });
        Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class {
          onmessage?: (event: MessageEvent) => void;
          postMessage({ id, kind }: { id: number; kind: string }) {
            requests.push(kind);
            this.onmessage?.(new MessageEvent('message', { data: { id, ok: true, supported: gate !== 'sync' } }));
          }
          terminate() { terminations++; }
        } });
      } else setGlobalRendererRef(null);
      render(<Probe />);
      await act(async () => {
        await api.loadFile(file, { kind: 'primary', modelId: 'replacement' }, {
          beforePrimaryReset: () => { resets++; },
          onLoadError: message => errors.push(message),
        });
      });
      assert.equal(resets, 0);
      assert.equal(errors.length, 1);
      assert.match(errors[0]!, message);
      assert.deepEqual(requests, gate === 'persistence' ? ['probeSyncAccessHandle', 'persist']
        : gate === 'sync' ? ['probeSyncAccessHandle'] : []);
      assert.equal(terminations, gate === 'WebGPU' ? 0 : 1);
      assert.deepEqual([...useViewerStore.getState().models.keys()], ['existing']);
      assert.equal(useViewerStore.getState().loading, false);
    } finally {
      cleanup();
      setGlobalRendererRef({ current: previousRenderer });
      if (worker) Object.defineProperty(globalThis, 'Worker', worker);
      else Reflect.deleteProperty(globalThis, 'Worker');
      if (storage) Object.defineProperty(navigator, 'storage', storage);
      else Reflect.deleteProperty(navigator, 'storage');
      if (gpu) Object.defineProperty(navigator, 'gpu', gpu);
      else Reflect.deleteProperty(navigator, 'gpu');
      useViewerStore.getState().clearAllModels();
      if (location) Object.defineProperty(globalThis, 'location', location);
      else Reflect.deleteProperty(globalThis, 'location');
    }
  });
}

it('restores the IFC offset once when full bounds replace the streaming preview (#13165)', () => {
  const local = streamingFrame([1000, 2000, 3000], false);
  const unshifted = streamingCoordinates([1, 2, 3], [4, 5, 6], local);
  assert.deepEqual(unshifted.originalBounds, unshifted.shiftedBounds);

  const preview = streamingCoordinates([1, 2, 3], [4, 5, 6], streamingFrame([1000, 2000, 3000], true));
  assert.deepEqual(preview.originalBounds.min, { x: 1001, y: 3002, z: -1997 });
  const indexed = streamingCoordinates([-10, -20, -30], [40, 50, 60], preview);
  assert.deepEqual(indexed.shiftedBounds.min, { x: -10, y: -20, z: -30 });
  assert.deepEqual(indexed.originalBounds, {
    min: { x: 990, y: 2980, z: -2030 },
    max: { x: 1040, y: 3050, z: -1940 },
  });
  assert.deepEqual(indexed.wasmRtcOffset, preview.wasmRtcOffset);
});

it('frames tessellated preview geometry even when every placement is the origin (#13165 Manhattan)', () => {
  const fit = coordinator.includePreviewBounds;
  type Bounds = Parameters<typeof fit>[0];
  const city: Bounds = { boundsMinYup: [-6000, -40, -12000], boundsMaxYup: [9000, 544, 12000] };
  assert.deepEqual(fit({ boundsMinYup: [0, 0, 0], boundsMaxYup: [0, 0, 0] }, city), city);
  const index: Bounds = { boundsMinYup: [-1.5, -1.5, -1.5], boundsMaxYup: [1.5, 600, 1.5] };
  assert.deepEqual(fit(index, city),
    { boundsMinYup: city.boundsMinYup, boundsMaxYup: [9000, 600, 12000] });
  assert.deepEqual(fit(index, { boundsMinYup: [-9000, 0, NaN], boundsMaxYup: [12, 1, 2] }), index);
  assert.deepEqual(fit(index).boundsMinYup, [-1.5, -1.5, -1.5]);
});
