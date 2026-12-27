/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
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
