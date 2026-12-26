/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { afterEach, it } from 'node:test';
import { GeometryProcessor, type GeometryResult, isNoRenderGeometryError } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { clashWorkerWasmBuilt, installClashWorker } from '@/test/clash-worker-fixture';
import { produceNativeGlb } from './native-glb';

const options = { visibleOnly: true, includeMetadata: true, lit: false, colorSource: 'rendering' } as const;
const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
afterEach(() => {
  if (original) Object.defineProperty(globalThis, 'Worker', original);
  else Reflect.deleteProperty(globalThis, 'Worker');
  useViewerStore.getState().resetViewerState();
});

function source(bytes: Uint8Array<ArrayBuffer>) {
  const geometryResult: GeometryResult = { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo: {} as GeometryResult['coordinateInfo'] };
  const model = { ...fixtureModel('a', { idOffset: 0 }), maxExpressId: 1_000_000, geometryResult, sourceFile: new File([bytes], 'a.ifc') };
  useViewerStore.setState({ ...fixtureModels(model), mergeLayers: false });
  return model;
}

it('exports a large IFC off the page with the exact bytes of the filtered GLB writer', async (t) => {
  if (!clashWorkerWasmBuilt()) { t.skip('wasm not built: run pnpm build:wasm:fetch'); return; }
  const bytes = new Uint8Array(await readFile(new URL('../../../public/samples/infra-bridge.ifc', import.meta.url)));
  const model = source(bytes);
  const gp = new GeometryProcessor();
  let expected: Uint8Array | null;
  try {
    await gp.init();
    await gp.ensureExtras();
    expected = gp.exportGlb(bytes, true, Uint32Array.of(1), undefined, '', false);
  } finally { gp.dispose(); }
  assert.ok(expected);
  useViewerStore.setState({ hiddenEntities: new Set([1]) });
  const write = t.mock.method(GeometryProcessor.prototype, 'exportGlb');
  let requests = 0;
  installClashWorker(() => { requests++; });
  const { blob } = await produceNativeGlb('a', model, options);
  assert.equal(write.mock.callCount(), 0, 'the page must not re-mesh the file');
  assert.equal(requests, 1);
  assert.equal(blob.type, 'model/gltf-binary');
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), expected);
  useViewerStore.setState({ classFilter: { ids: new Set(), label: 'empty' } });
  await assert.rejects(produceNativeGlb('a', model, options), isNoRenderGeometryError);
  assert.equal(write.mock.callCount(), 0, 'an empty visibility set is a refusal, never a retry');
  assert.equal(requests, 2);
});
