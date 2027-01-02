/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { compileSharedWasmModule } from '@ifc-lite/geometry';
import { UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import { EntityBlockIndex } from './entity-block-index.js';
import { refreshReplayPreview } from './replay-preview.js';
import { decodeTilePayload, encodeTilePayload } from './tile-codec.js';
import { RecyclingMesherPool } from './unbounded-mesher-pool.js';

function encoded(x: number, flatTriangles = 1) {
  return encodeTilePayload({
    tileId: 0, originYup: [0, 0, 0], boundsMin: [x, 0, 0], boundsMax: [x + 1, 1, 1],
    productIds: Uint32Array.of(24), productColors: Uint32Array.of(0xff123456),
    opaquePages: [], transparentPages: [], prototypes: [], instancedGroups: [], flatTriangles, instanceCount: 0,
  });
}

function fixture(): Parameters<typeof refreshReplayPreview>[0] {
  const empty = new Uint32Array();
  const blocks = new EntityBlockIndex().finalize();
  const frame = {
    lengthScale: 1, planeAngleToRadians: 1, rtcZup: [0, 0, 0] as [number, number, number],
    needsShift: false, preamble: new Uint8Array(), repMapIds: empty,
  };
  return {
    file: new File([], 'preview.ifc'), frame, session: { previewBuffer: encoded(0) },
    scout: {
      ...frame, blocks, schema: 'IFC4', firstProductIds: Uint32Array.of(24),
      voidKeys: empty, voidVals: empty, styleKeys: empty, styleVals: empty,
      typeKeys: empty, typeVals: empty, matKeys: empty, matVals: empty,
      window0BoundsMin: [0, 0, 0], window0BoundsMax: [1, 1, 1],
    },
    result: {
      blocks, shadowedRecords: new File([new ArrayBuffer(16)], 'shadowed.bin'),
      knownRepMapIds: empty, stripeHashes: [], oversizedIdCount: 0, truncatedRecordCount: 0,
      totalEntities: 2, totalProducts: 1, spatialTree: { nodes: [], truncated: false },
      boundsMinYup: [10, 0, 0], boundsMaxYup: [11, 1, 1],
      tiles: [{ tileId: 1, min: [10, 0, 0], max: [11, 1, 1], productCount: 1, sampleProductId: 24, rgba8: 0 }],
    },
    opfs: {
      async lookupTileSideData() { assert.fail('no side-data lookup in this preview test'); },
      async writeCachedTile() { assert.fail('no cache write was expected'); },
    },
    signal: new AbortController().signal,
    liveLayer: () => undefined,
    onWarning: error => { throw error; },
  };
}

it('changes the live and remount previews before handing bytes to OPFS (#14979)', async t => {
  const options = fixture(), replacement = encoded(10);
  const empty = new Uint32Array();
  t.mock.method(RecyclingMesherPool.prototype, 'mesh', async () => ({
    buffer: replacement, missingDependencies: 0, missingProducts: empty, failedProducts: empty,
  }));
  let visibleX: number | null = 0;
  options.liveLayer = () => ({
    uploadTile(payload) { assert.equal(visibleX, null); visibleX = payload.boundsMin[0]; return true; },
    evictTile(id) { assert.equal(id, 0); visibleX = null; },
  });
  let writes = 0;
  options.opfs.writeCachedTile = async (id, buffer) => {
    writes++;
    assert.equal(id, 0);
    assert.equal(visibleX, 10);
    assert.deepEqual(options.session.previewBuffer, replacement);
    assert.deepEqual(decodeTilePayload(buffer), decodeTilePayload(replacement), 'the cache receives the corrected tile');
    structuredClone(buffer, { transfer: [buffer] });
    return true;
  };
  await refreshReplayPreview(options);
  assert.equal(writes, 1, 'the corrected preview is cached once');
  assert.ok(options.session.previewBuffer?.byteLength, 'remount buffer survives transfer to the storage worker');
});

it('does not leave the old tile resident when replacement GPU verification fails asynchronously (#14979)', async t => {
  const options = fixture(), replacement = encoded(10), empty = new Uint32Array();
  t.mock.method(RecyclingMesherPool.prototype, 'mesh', async () => ({
    buffer: replacement, missingDependencies: 0, missingProducts: empty, failedProducts: empty,
  }));
  const globals = globalThis as Record<string, unknown>;
  globals.GPUBufferUsage ??= { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 };
  globals.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
  const made = () => ({});
  let scope = Promise.resolve<GPUError | null>(null);
  const layer = new UnboundedTileLayer({
    limits: { maxBufferSize: 256 * 1024 * 1024 },
    createBuffer({ size }: GPUBufferDescriptor) { return { size, destroy() {} }; },
    pushErrorScope() {}, popErrorScope() { return scope; },
    createBindGroupLayout: made, createPipelineLayout: made, createShaderModule: made, createRenderPipeline: made, createBindGroup: made,
    queue: { writeBuffer() {}, async onSubmittedWorkDone() {} },
  } as unknown as GPUDevice, { tilePoolBytes: 4096, protoPoolBytes: 4096, productBudgetBytes: 4096 });
  t.after(() => layer.destroy());
  const old = decodeTilePayload(options.session.previewBuffer!);
  assert.ok(old && layer.uploadTile(old));
  await setImmediate();
  assert.equal(layer.getTileBounds(0)?.min[0], 0);

  let failVerification!: () => void;
  scope = new Promise(resolve => { failVerification = () => resolve({ message: 'out of memory' }); });
  const upload = t.mock.method(layer, 'uploadTile');
  options.liveLayer = () => layer;
  options.opfs.writeCachedTile = async () => true;
  await refreshReplayPreview(options);
  assert.equal(upload.mock.calls[0]?.result, true);
  failVerification();
  await setImmediate();
  assert.equal(layer.hasTile(0), false, 'failed verification leaves no stale tile to draw or pick');
  assert.deepEqual(options.session.previewBuffer, replacement, 'remount can retry the corrected bytes');
});

for (const failure of ['empty geometry', 'upload refused', 'meshing failed']) {
  it(`clears the stale live and remount previews when ${failure} (#14979)`, async t => {
    const options = fixture();
    const empty = new Uint32Array();
    t.mock.method(RecyclingMesherPool.prototype, 'mesh', async () => {
      if (failure === 'meshing failed') throw new Error(failure);
      return {
        buffer: encoded(10, failure === 'empty geometry' ? 0 : 1), missingDependencies: 0,
        missingProducts: empty, failedProducts: empty,
      };
    });
    let visible = true;
    options.liveLayer = () => ({
      uploadTile() { return false; },
      evictTile(id) { assert.equal(id, 0); visible = false; },
    });
    const warnings: string[] = [];
    options.onWarning = error => { warnings.push(error.message); };
    await refreshReplayPreview(options);
    assert.equal(visible, false);
    assert.equal(options.session.previewBuffer, null);
    assert.deepEqual(warnings, failure === 'meshing failed' ? [failure] : []);
  });
}

it('aborts promptly while shared WASM compile is pending without cancelling shared compile or mutating preview', async t => {
  const answerBytes = Uint8Array.from([
    0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 127,
    3, 2, 1, 0, 7, 10, 1, 6, 97, 110, 115, 119, 101, 114, 0, 0,
    10, 6, 1, 4, 0, 65, 42, 11,
  ]);
  let fetchCalls = 0;
  let fetchSettled = false;
  let resolveFetch!: (response: Response) => void;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => {
    fetchCalls++;
    return new Promise<Response>((resolve) => {
      resolveFetch = (response) => {
        fetchSettled = true;
        resolve(response);
      };
    });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  const options = fixture();
  const initialPreview = options.session.previewBuffer;
  const ac = new AbortController();
  options.signal = ac.signal;
  let layerTouched = 0;
  options.liveLayer = () => ({
    uploadTile() { layerTouched++; return true; },
    evictTile() { layerTouched++; },
  });
  let warnings = 0;
  options.onWarning = () => { warnings++; };
  const meshMock = t.mock.method(RecyclingMesherPool.prototype, 'mesh', async () => {
    assert.fail('aborted replay must not spawn or invoke RecyclingMesherPool.mesh');
  });

  const pending = refreshReplayPreview(options);
  await setImmediate();
  assert.equal(fetchCalls, 1, 'shared compile fetch started');
  assert.equal(fetchSettled, false, 'deferred fetch is still pending');

  // Abort after entry while shared compile fetch is still unresolved.
  ac.abort(new DOMException('cancelled during compile', 'AbortError'));
  await assert.rejects(() => pending, { name: 'AbortError' });
  assert.equal(fetchSettled, false, 'caller rejected before the deferred fetch settled');
  assert.equal(meshMock.mock.calls.length, 0, 'no mesher worker work started');
  assert.equal(layerTouched, 0, 'live layer was not mutated');
  assert.equal(warnings, 0, 'abort did not emit a warning');
  assert.equal(options.session.previewBuffer, initialPreview, 'preview buffer was not mutated');

  // Shared compile itself must not have been cancelled: resolving the deferred
  // fetch completes the shared WebAssembly.Module with no extra fetch calls.
  resolveFetch(new Response(answerBytes, { headers: { 'Content-Type': 'application/wasm' } }));
  const shared = await compileSharedWasmModule();
  assert.ok(shared instanceof WebAssembly.Module, 'shared compile completed after caller aborted');
  assert.equal(fetchCalls, 1, 'shared compile was reused without re-fetching');
});

it('passes the shared compiled WebAssembly.Module into RecyclingMesherPool and honors abort', async t => {
  const answerBytes = Uint8Array.from([
    0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 127,
    3, 2, 1, 0, 7, 10, 1, 6, 97, 110, 115, 119, 101, 114, 0, 0,
    10, 6, 1, 4, 0, 65, 42, 11,
  ]);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(answerBytes, {
    headers: { 'Content-Type': 'application/wasm' },
  })) as typeof fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  const options = fixture(), replacement = encoded(10), empty = new Uint32Array();
  let seenWasmModule: WebAssembly.Module | null | undefined;
  t.mock.method(RecyclingMesherPool.prototype, 'mesh', async function (this: RecyclingMesherPool) {
    const source = Reflect.get(this, 'source') as { wasmModule?: WebAssembly.Module | null } | undefined;
    seenWasmModule = source?.wasmModule;
    return { buffer: replacement, missingDependencies: 0, missingProducts: empty, failedProducts: empty };
  });
  options.opfs.writeCachedTile = async () => true;

  await refreshReplayPreview(options);
  assert.ok(seenWasmModule instanceof WebAssembly.Module, 'replay preview must share the compiled WebAssembly.Module');

  // Pre-aborted signal rejects without clearing preview or warning.
  const aborted = fixture();
  const ac = new AbortController();
  ac.abort(new DOMException('cancelled', 'AbortError'));
  aborted.signal = ac.signal;
  await assert.rejects(() => refreshReplayPreview(aborted), { name: 'AbortError' });
  assert.ok(aborted.session.previewBuffer, 'aborted replay leaves existing preview untouched');
});

it('falls back cleanly to worker self-init when shared WebAssembly.Module fails to link', async t => {
  const answerBytes = Uint8Array.from([
    0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 127,
    3, 2, 1, 0, 7, 10, 1, 6, 97, 110, 115, 119, 101, 114, 0, 0,
    10, 6, 1, 4, 0, 65, 42, 11,
  ]);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(answerBytes, {
    headers: { 'Content-Type': 'application/wasm' },
  })) as typeof fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  const options = fixture(), replacement = encoded(10), empty = new Uint32Array();
  const seenModules: Array<WebAssembly.Module | null | undefined> = [];
  let disposed = 0;
  const origDispose = RecyclingMesherPool.prototype.dispose;
  t.mock.method(RecyclingMesherPool.prototype, 'dispose', function (this: RecyclingMesherPool) {
    disposed++;
    return origDispose.call(this);
  });
  t.mock.method(RecyclingMesherPool.prototype, 'mesh', async function (this: RecyclingMesherPool) {
    const source = Reflect.get(this, 'source') as { wasmModule?: WebAssembly.Module | null } | undefined;
    seenModules.push(source?.wasmModule);
    if (seenModules.length === 1) {
      throw new Error('LinkError: WebAssembly.instantiate(): Import #0 module="./ifc-lite_bg.js": function import requires a callable');
    }
    return { buffer: replacement, missingDependencies: 0, missingProducts: empty, failedProducts: empty };
  });
  const warnings: string[] = [];
  options.onWarning = error => { warnings.push(error.message); };
  options.opfs.writeCachedTile = async () => true;

  await refreshReplayPreview(options);
  assert.equal(seenModules.length, 2, 'retries once after shared module link failure');
  assert.ok(seenModules[0] instanceof WebAssembly.Module, 'first attempt uses shared module');
  assert.equal(seenModules[1], null, 'fallback attempt uses worker self-init (wasmModule: null)');
  assert.equal(disposed, 2, 'disposes both the failed pool and the fallback pool');
  assert.deepEqual(warnings, [], 'successful fallback emits no warning');
  assert.deepEqual(options.session.previewBuffer, replacement, 'preview updates from fallback mesh');
});

it('falls back cleanly to worker self-init when worker fails to deserialize shared WebAssembly.Module mesh request', async t => {
  const answerBytes = Uint8Array.from([
    0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 127,
    3, 2, 1, 0, 7, 10, 1, 6, 97, 110, 115, 119, 101, 114, 0, 0,
    10, 6, 1, 4, 0, 65, 42, 11,
  ]);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(answerBytes, {
    headers: { 'Content-Type': 'application/wasm' },
  })) as typeof fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  const options = fixture(), replacement = encoded(10), empty = new Uint32Array();
  const seenModules: Array<WebAssembly.Module | null | undefined> = [];
  let disposed = 0;
  const origDispose = RecyclingMesherPool.prototype.dispose;
  t.mock.method(RecyclingMesherPool.prototype, 'dispose', function (this: RecyclingMesherPool) {
    disposed++;
    return origDispose.call(this);
  });
  t.mock.method(RecyclingMesherPool.prototype, 'mesh', async function (this: RecyclingMesherPool) {
    const source = Reflect.get(this, 'source') as { wasmModule?: WebAssembly.Module | null } | undefined;
    seenModules.push(source?.wasmModule);
    if (seenModules.length === 1) {
      throw new Error('Could not deserialize IFC mesh request');
    }
    return { buffer: replacement, missingDependencies: 0, missingProducts: empty, failedProducts: empty };
  });
  const warnings: string[] = [];
  options.onWarning = error => { warnings.push(error.message); };
  options.opfs.writeCachedTile = async () => true;

  await refreshReplayPreview(options);
  assert.equal(seenModules.length, 2, 'retries once after worker mesh request deserialization failure');
  assert.ok(seenModules[0] instanceof WebAssembly.Module, 'first attempt uses shared module');
  assert.equal(seenModules[1], null, 'fallback attempt uses worker self-init (wasmModule: null)');
  assert.equal(disposed, 2, 'disposes both the failed pool and the fallback pool');
  assert.deepEqual(warnings, [], 'successful fallback emits no warning');
  assert.deepEqual(options.session.previewBuffer, replacement, 'preview updates from fallback mesh');
});
