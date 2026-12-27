/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { afterEach, it } from 'node:test';
import { GeometryProcessor, type GeometryResult, isNoRenderGeometryError, type MeshData } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { releaseCpuMeshBuffers } from '@/lib/geometry-cpu-release';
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
    expected = gp.exportGlb(bytes, true, Uint32Array.of(59), undefined, '', false);
  } finally { gp.dispose(); }
  assert.ok(expected);
  useViewerStore.setState({ hiddenEntities: new Set([59]) });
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

it('exports shaded meshes in order with their finish, frame and repeated ids, leaving every view attached', async (t) => {
  if (!clashWorkerWasmBuilt()) { t.skip('wasm not built: run pnpm build:wasm:fetch'); return; }
  const model = source(new Uint8Array());
  const positions = new Float32Array(540_002).subarray(1, -1);
  positions.set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const normals = new Float32Array(new SharedArrayBuffer(positions.byteLength));
  normals.set([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const indices = Uint32Array.of(0, 1, 2);
  const first: MeshData = {
    expressId: 7, positions, normals, indices, color: [1, 0, 0, 1], shadingColor: [0, 1, 0, 1],
    origin: [4, 5, 6], material: { metallic: 0.4, roughness: 0.2 },
  };
  const second: MeshData = { expressId: 7, positions, normals, indices, color: [0, 0, 1, 0.5] };
  model.geometryResult.meshes = [first, second];
  model.geometryResult.coordinateInfo.wasmRtcOffset = { x: 10, y: 20, z: 30 };
  const gp = new GeometryProcessor();
  let expected: Uint8Array | null;
  try {
    await gp.init();
    await gp.ensureExtras();
    expected = gp.exportGlbFromMeshes([{ ...first, color: [0, 1, 0, 1] }, second], true, true, false,
      [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 20, 30, 1]);
  } finally { gp.dispose(); }
  assert.ok(expected);
  const write = t.mock.method(GeometryProcessor.prototype, 'exportGlbFromMeshes');
  let requests = 0;
  installClashWorker(() => { requests++; });
  const { blob } = await produceNativeGlb('a', model, { ...options, colorSource: 'shading', lit: true });
  assert.equal(write.mock.callCount(), 0);
  assert.equal(requests, 1);
  assert.ok(Buffer.from(await blob.arrayBuffer()).equals(expected));
  assert.deepEqual([positions.length, positions[3], normals[2], ...indices], [540_000, 1, 1, 0, 1, 2]);
  assert.deepEqual(first.color, [1, 0, 0, 1]);
});

function worker(value: unknown) {
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value });
}

for (const fault of ['blocked', 'post', 'crash', 'engine', 'unreadable', 'timeout'] as const) {
  it(`retries once with the original IFC when the worker fails (${fault})`, async (t) => {
    const file = new Uint8Array(1_200_000);
    file[0] = 23;
    const model = source(file);
    let ended = 0;
    if (fault === 'timeout') t.mock.timers.enable({ apis: ['setTimeout'] });
    worker(class {
      constructor() { if (fault === 'blocked') throw new Error('blocked'); }
      onerror?: (event: Event) => void;
      onmessage?: (event: { data: unknown }) => void;
      onmessageerror?: (event: Event) => void;
      terminate() { ended++; }
      postMessage(data: unknown, transfer: Transferable[]) {
        if (fault === 'post') throw new Error('post');
        structuredClone(data, { transfer });
        if (fault === 'crash') this.onerror?.(new Event('error'));
        if (fault === 'engine') this.onmessage?.({ data: { type: 'error', verdict: false, error: new Error('init') } });
        if (fault === 'unreadable') this.onmessageerror?.(new Event('messageerror'));
        if (fault === 'timeout') t.mock.timers.tick(62_000);
      }
    });
    t.mock.method(console, 'warn', () => {});
    t.mock.method(GeometryProcessor.prototype, 'init', async () => {});
    t.mock.method(GeometryProcessor.prototype, 'ensureExtras', async () => {});
    const write = t.mock.method(GeometryProcessor.prototype, 'exportGlb', (input: Uint8Array) => {
      assert.deepEqual(input, file);
      return Uint8Array.of(1);
    });
    await produceNativeGlb('a', model, options);
    assert.equal(write.mock.callCount(), 1);
    assert.equal(ended, fault === 'blocked' ? 0 : 1);
  });
}

for (const wait of ['worker', 'engine'] as const) {
  it(`writes every element when the model's CPU geometry is freed during the wait for the ${wait}`, async (t) => {
    if (!clashWorkerWasmBuilt()) { t.skip('wasm not built: run pnpm build:wasm:fetch'); return; }
    const model = source(new Uint8Array());
    const triangle = (expressId: number, length: number): MeshData => {
      const positions = new Float32Array(length), normals = new Float32Array(length);
      positions.set([0, 0, 0, expressId, 0, 0, 0, 1, 0]);
      normals.set([0, 0, 1, 0, 0, 1, 0, 0, 1]);
      return { expressId, positions, normals, indices: Uint32Array.of(0, 1, 2), color: [1, 0, 0, 1] };
    };
    // Large enough for the worker, or small enough to stay on the page.
    const freed = triangle(7, wait === 'worker' ? 1_200_000 : 9), kept = triangle(8, 9);
    model.geometryResult.meshes = [freed, kept];
    const gp = new GeometryProcessor();
    let expected: Uint8Array | null;
    try {
      await gp.init();
      await gp.ensureExtras();
      expected = gp.exportGlbFromMeshes([freed, kept], true, true, false);
    } finally { gp.dispose(); }
    assert.ok(expected);
    let posts = 0;
    worker(class {
      onerror?: (event: Event) => void;
      terminate() {}
      postMessage() {
        posts++;
        setTimeout(() => { releaseCpuMeshBuffers([freed]); this.onerror?.(new Event('error')); });
      }
    });
    t.mock.method(console, 'warn', () => {});
    if (wait === 'engine') {
      const init = GeometryProcessor.prototype.init;
      t.mock.method(GeometryProcessor.prototype, 'init', async function (this: GeometryProcessor) { await init.call(this); releaseCpuMeshBuffers([freed]); });
    }
    const { blob } = await produceNativeGlb('a', model, { ...options, lit: true, colorSource: 'shading' });
    assert.equal(posts, wait === 'worker' ? 1 : 0);
    assert.deepEqual([freed.positions.length, kept.positions.length], [0, 9], 'only the first mesh was freed');
    assert.ok(Buffer.from(await blob.arrayBuffer()).equals(expected));
  });
}

it('does not start a fallback when cancelled after a crash', async (t) => {
  const cancel = new AbortController();
  const model = source(new Uint8Array(1_200_000));
  const init = t.mock.method(GeometryProcessor.prototype, 'init', async () => { throw new Error('unexpected retry'); });
  worker(class {
    onerror?: (event: Event) => void;
    terminate() {}
    postMessage() {
      this.onerror?.(new Event('error'));
      cancel.abort();
    }
  });
  await assert.rejects(produceNativeGlb('a', model, { ...options, signal: cancel.signal }), { name: 'AbortError' });
  assert.equal(init.mock.callCount(), 0);
});

it('small files stay local and cancellation during init skips the writer', async (t) => {
  const model = source(new Uint8Array(99_999));
  const cancel = new AbortController();
  let starts = 0;
  worker(class { constructor() { starts++; throw new Error('unexpected worker'); } });
  t.mock.method(GeometryProcessor.prototype, 'init', async () => cancel.abort());
  t.mock.method(GeometryProcessor.prototype, 'ensureExtras', async () => {});
  const write = t.mock.method(GeometryProcessor.prototype, 'exportGlb', () => Uint8Array.of(1));
  await assert.rejects(produceNativeGlb('a', model, { ...options, signal: cancel.signal }), { name: 'AbortError' });
  assert.equal(write.mock.callCount(), 0);
  assert.equal(starts, 0);
});
