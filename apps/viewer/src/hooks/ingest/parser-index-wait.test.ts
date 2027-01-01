/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { GeometryProcessor } from '@ifc-lite/geometry';
import { NOOP_LOAD_TRACE } from '@ifc-lite/load-trace';
import { beginGeometryKernel } from './geometryEventSource.js';
import { setUpGeometryEngine } from './geometryEngineSetup.js';

const kernel = () => beginGeometryKernel(undefined, { kind: 'primary' }, () => {}, { hasSourceBytes: true });

it('uses the unwrapped STEP size for the parser worker promise (#16104)', async t => {
  for (const [name, value] of Object.entries({ Worker: class {}, navigator: { hardwareConcurrency: 4 } })) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (saved) Object.defineProperty(globalThis, name, saved);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  t.mock.method(GeometryProcessor.prototype, 'init', async () => {});
  const engine = await setUpGeometryEngine({
    targetKind: 'primary', fileSizeMB: 3, loadedBufferByteLength: 512,
    trace: NOOP_LOAD_TRACE, isStale: () => false, isCurrent: () => true, geometryKernel: kernel(),
    streamingFileOoc: false, loadTessellationTier: undefined, skipSmallCutsAtLoad: false, mergeLayersAtLoad: false,
    compactSizeForLoad: async () => undefined, onDisposer: handle => t.after(() => handle.release()), setStage: () => {},
  });
  assert.equal(engine?.willUseWorkerPool, false);
});
