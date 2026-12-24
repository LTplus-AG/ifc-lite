/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A streamed file whose length unit has an unusable factor, from the scanner worker to the error the user reads (#14664). */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, it } from 'node:test';
import initWasm from '@ifc-lite/wasm';
import type { Renderer } from '@ifc-lite/renderer';
import { getGlobalRenderer, setGlobalRendererRef } from '@/lib/renderer-ref.js';
import { useViewerStore } from '@/store/index.js';
import { isValidUnboundedManifest, UNBOUNDED_MANIFEST_VERSION } from '../../lib/unbounded/opfs-storage-host.js';
import { GEOMETRY_OUTPUT_REVISION } from '../geometryCacheKey.js';
import { loadUnboundedIfc } from './unboundedIfcLoad.js';

const wasmPath = new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
const skip = !existsSync(wasmPath) && 'Run pnpm build:wasm to exercise the scanner boundary';

const previousRenderer = getGlobalRenderer();
const saved = ([[navigator, 'gpu'], [navigator, 'storage'], [globalThis, 'Worker'], [globalThis, 'postMessage']] as const)
  .map(([target, key]) => [target, key, Object.getOwnPropertyDescriptor(target, key)] as const);

afterEach(() => {
  useViewerStore.getState().clearAllModels();
  setGlobalRendererRef({ current: previousRenderer });
  for (const [target, key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(target, key, descriptor);
    else Reflect.deleteProperty(target, key);
  }
});

const file = (factor: string) => new File([["ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;",
  "#1=IFCPROJECT('0001projectaaaaaaaaaaa',$,'P',$,$,$,$,$,#2);", '#2=IFCUNITASSIGNMENT((#3));',
  "#3=IFCCONVERSIONBASEDUNIT(#9,.LENGTHUNIT.,'CHAIN',#4);", '#4=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(66.),#5);',
  "#5=IFCCONVERSIONBASEDUNIT(#9,.LENGTHUNIT.,'LINK',#6);", `#6=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(${factor}),#8);`,
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', 'ENDSEC;END-ISO-10303-21;'].join('\n')], 'chain.ifc', { lastModified: 0 });

/** Loads `ifc` with the real scanner worker. The storage holds an index of `storedVersion`. */
async function load(ifc: File, storedVersion: number) {
  await initWasm({ module_or_path: readFileSync(wasmPath) });
  let toPage: ((data: unknown) => void) | undefined;
  Object.defineProperty(globalThis, 'postMessage', { configurable: true, writable: true, value: (data: unknown) => toPage?.(data) });
  const scope = globalThis as typeof globalThis & { onmessage: ((event: MessageEvent) => void) | null };
  await import(`../../lib/unbounded/unbounded-scanner.worker.js?run=${crypto.randomUUID()}`);
  const scanner = scope.onmessage;
  assert.ok(scanner, 'the worker listens');

  const requests: string[] = [];
  Object.defineProperty(navigator, 'gpu', { configurable: true, value: {} });
  Object.defineProperty(navigator, 'storage', { configurable: true, value: {
    getDirectory: async () => ({}), estimate: async () => ({ quota: 10 * 1024 ** 3, usage: 0 }), persist: async () => true } });
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class {
    onmessage?: (event: MessageEvent) => void;
    postMessage(msg: { id: number; kind: string }) {
      requests.push(msg.kind);
      const answer = (data: unknown) => queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data })));
      if (msg.kind === 'scout') {
        toPage = answer;
        scanner!(new MessageEvent('message', { data: msg }));
      } else if (msg.kind === 'checkWarm') {
        const manifest = { version: storedVersion, geometryRevision: GEOMETRY_OUTPUT_REVISION, fileSize: ifc.size, lastModified: 0 };
        // What the storage worker asks before it serves an index.
        answer({ id: msg.id, ok: true, hit: isValidUnboundedManifest(manifest, ifc.size, 0) });
      } else answer({ id: msg.id, ok: true, supported: true });
    }
    terminate() {}
  } });
  let layer: unknown = null;
  setGlobalRendererRef({ current: {
    getGPUDevice: () => ({}), getPipeline: () => ({}), getExternalTileLayer: () => layer,
    setExternalTileLayer: (next: unknown) => { layer = next; }, requestRender: () => {},
  } as unknown as Renderer });

  const errors: { message: string; code: string; retry: unknown }[] = [];
  let settled = 0, published = 0;
  const outcome = await loadUnboundedIfc({
    file: ifc, modelId: 'chain', signal: new AbortController().signal, isCurrent: () => true, fallbackAllowed: true,
    begin: () => useViewerStore.getState().upsertModel({
      id: 'chain', name: ifc.name, ifcDataStore: null, geometryResult: null, visible: true, collapsed: false,
      schemaVersion: 'IFC4', loadedAt: 0, fileSize: ifc.size, idOffset: 0, maxExpressId: 0xffffffff,
      loadState: 'streaming-geometry', isUnboundedStreaming: true,
    }),
    publish: () => { published++; }, settle: () => { settled++; },
    onError: (message, code, retry) => { errors.push({ message, code, retry }); },
  });
  return { outcome, errors, settled, published, requests, layer };
}

it('stops a streamed file with an unusable length unit and says why, instead of showing it in metres', { skip }, async () => {
  for (const factor of ['0.', '-1.', '1.E400', '$']) {
    const run = await load(file(factor), UNBOUNDED_MANIFEST_VERSION - 1);
    // Not the ordinary loader: it would read up to 2 GiB to show no geometry either.
    assert.equal(run.outcome, 'handled', factor);
    assert.deepEqual(run.errors.map(({ code, retry }) => ({ code, retry })), [{ code: 'unbounded_length_unit_unusable', retry: null }], factor);
    assert.match(run.errors[0]!.message, /length unit .* cannot be used/);
    assert.deepEqual([run.settled, run.published, run.layer], [1, 0, null], factor);
    const model = useViewerStore.getState().models.get('chain');
    assert.deepEqual([model?.loadState, model?.loadError], ['error', run.errors[0]!.message], factor);
    // The index of the version before was not served: the file is scanned again.
    assert.ok(run.requests.indexOf('scout') > run.requests.indexOf('checkWarm'), run.requests.join());
    useViewerStore.getState().clearAllModels();
  }
});
