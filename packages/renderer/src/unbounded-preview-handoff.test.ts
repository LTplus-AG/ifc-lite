/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The preview (tile 0) stays in the picture until a tile that replaces it can really be drawn (#14545). */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { UnboundedTileLayer } from './unbounded/index.js';

type Payload = Parameters<UnboundedTileLayer['uploadTile']>[0];
type EncodeInput = Parameters<UnboundedTileLayer['encode']>[0];
type PickInput = Parameters<UnboundedTileLayer['pick']>[0];

const g = globalThis as Record<string, unknown>;
g.GPUBufferUsage ??= { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 };
g.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, RENDER_ATTACHMENT: 16 };
g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
g.GPUMapMode ??= { READ: 1, WRITE: 2 };

const MIB = 1024 * 1024;
/** Indices of each tile. They tell in a frame which tile was drawn. */
const PREVIEW = 6, NEWER_PREVIEW = 9, FIRST = 12, SECOND = 15;
/** Room as the viewer grants it. Not a literal at the call, so that it also has a type before `retireOnReady` existed. */
const BESIDE = { spare: [0], maxTiles: 96, retireOnReady: 0 } as const;
const INSTEAD = { spare: [0], maxTiles: 1, retireOnReady: 0 } as const;

/** A layer on a GPU that verifies product buffers, and with `slow` finishes its work, only when the test says so. */
function setup({ slow = false } = {}) {
  const verdicts = new Map<string, Array<(error: { message: string } | null) => void>>();
  const work: Array<() => void> = [], draws: number[] = [], made = () => ({});
  let newest = '';
  const layer = new UnboundedTileLayer({
    limits: { maxBufferSize: 256 * MIB },
    createBuffer({ label = '', size }: GPUBufferDescriptor) {
      newest = label;
      return { size, destroy() {}, async mapAsync() {}, getMappedRange: () => new ArrayBuffer(size), unmap() {} };
    },
    pushErrorScope() {},
    popErrorScope: () => new Promise(resolve => { verdicts.set(newest, [...verdicts.get(newest) ?? [], resolve]); }),
    createTexture: () => ({ createView: made, destroy() {} }),
    createBindGroupLayout: made, createPipelineLayout: made, createShaderModule: made, createRenderPipeline: made, createBindGroup: made,
    createCommandEncoder: () => ({
      beginRenderPass: () => ({
        setPipeline() {}, setBindGroup() {}, setVertexBuffer() {}, setIndexBuffer() {}, setScissorRect() {}, end() {},
        drawIndexed(indexCount: number) { draws.push(indexCount); },
      }),
      copyTextureToBuffer() {}, finish: made,
    }),
    queue: {
      writeBuffer() {}, submit() {},
      onSubmittedWorkDone: () => slow ? new Promise<void>(resolve => { work.push(resolve); }) : Promise.resolve(),
    },
  } as unknown as GPUDevice, { tilePoolBytes: 64 * MIB, protoPoolBytes: MIB });

  const camera = {
    getCameraWorld: () => [0, 0, 10], getViewProjection: () => ({ m: Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1) }),
  };
  /** The indices of each draw call of one colour frame. */
  const frame = (): number[] => {
    draws.length = 0;
    const encoder = { beginRenderPass: () => ({
      setPipeline() {}, setBindGroup() {}, setVertexBuffer() {}, setIndexBuffer() {}, end() {},
      drawIndexed(indexCount: number) { draws.push(indexCount); },
    }) };
    layer.encode({
      encoder, colorView: {}, depthView: {}, colorFormat: 'bgra8unorm', depthFormat: 'depth32float', sampleCount: 1,
      width: 800, height: 600, fovYRadians: 1, ortho: false, orthoHalfHeight: 1, selectedExpressId: null, frame: camera,
    } as unknown as EncodeInput);
    return draws.splice(0);
  };
  /** The indices of each draw call of a pick with these elements hidden. */
  const pick = async (hiddenIds: ReadonlySet<number>): Promise<number[]> => {
    draws.length = 0;
    await layer.pick({ x: 1, y: 1, width: 8, height: 8, snapshot: camera, hiddenIds } as unknown as PickInput);
    return draws.splice(0);
  };
  /** The GPU reports on the product buffers of a tile. */
  const verify = async (tileId: number, error: string | null = null) => {
    const label = `unbounded-prod-${tileId}`, waiting = verdicts.get(label);
    assert.ok(waiting?.length, `no buffer of tile ${tileId} is being verified`);
    verdicts.delete(label);
    for (const resolve of waiting) resolve(error === null ? null : { message: error });
    await setImmediate();
  };
  const finishWork = async () => {
    for (const resolve of work.splice(0)) resolve();
    await setImmediate();
  };
  /** Let the preview in and check that it is drawn. */
  const withPreview = async () => {
    assert.ok(layer.uploadTile(flat(0, PREVIEW)));
    await verify(0);
    assert.deepEqual(frame(), [PREVIEW]);
  };
  return { layer, frame, pick, verify, finishWork, withPreview };
}

const page = (indices: number, vertexBytes = 60) => ({ vertices: new Uint8Array(vertexBytes), indices: new Uint16Array(indices), vertexCount: vertexBytes / 20 });

/** A tile with two products and, unless `more` says otherwise, nothing to draw. */
function tile(tileId: number, more: Partial<Payload> = {}): Payload {
  return {
    tileId, originYup: [0, 0, 0], boundsMin: [0, 0, 0], boundsMax: [1, 1, 1], opaquePages: [], transparentPages: [],
    productIds: Uint32Array.of(tileId * 100 + 1, tileId * 100 + 2), productColors: Uint32Array.of(0xffffffff, 0xffffffff),
    prototypes: [], instancedGroups: [], flatTriangles: 0, instanceCount: 0, ...more,
  };
}

function flat(tileId: number, indices: number, vertexBytes?: number): Payload {
  return tile(tileId, { opaquePages: [page(indices, vertexBytes)], flatTriangles: Math.floor(indices / 3) });
}

/** One instance of a shape with so many indices, without any products of its own. */
function instanced(tileId: number, indices: number): Payload {
  // 56 bytes: a matrix of 3 x 4, the colour and the element.
  const instances = new Uint8Array(56), view = new DataView(instances.buffer), shape = { repMapId: 7, hashLo: 7, hashHi: 1 };
  view.setUint32(48, 0xffffffff, true);
  view.setUint32(52, tileId * 100 + 1, true);
  return tile(tileId, {
    productIds: new Uint32Array(), productColors: new Uint32Array(), instanceCount: 1,
    prototypes: [{ ...shape, vertices: new Uint8Array(48), indices: new Uint32Array(indices), localBounds: Float32Array.of(0, 0, 0, 1, 1, 1) }],
    instancedGroups: [{ ...shape, protoKey: 7, instances }],
  });
}

describe('handing over from the preview to the tiles (#14545)', () => {
  it('draws the preview in each frame until the product buffer of the first tile is verified, and never both', async () => {
    const { layer, frame, verify, withPreview } = setup();
    await withPreview();
    assert.ok(layer.uploadTile(flat(1, FIRST), BESIDE));
    for (let i = 0; i < 3; i++) {
      assert.deepEqual(frame(), [PREVIEW], `frame ${i} while tile 1 waits`);
      await setImmediate();
    }
    await verify(1);
    assert.equal(layer.hasTile(0), false, 'the preview left at once, not with the next frame');
    assert.deepEqual(frame(), [FIRST]);
    layer.destroy();
  });

  it('draws the preview until the last part of a large tile is written', async () => {
    const { layer, frame, verify, finishWork, withPreview } = setup({ slow: true });
    await withPreview();
    await finishWork();
    // At most 32 MiB are on their way at once, so the end of this tile has to wait.
    assert.ok(layer.uploadTile(flat(1, FIRST, 36 * MIB), BESIDE));
    await verify(1);
    for (let i = 0; i < 3; i++) assert.deepEqual(frame(), [PREVIEW], `frame ${i} while a part is missing`);
    await finishWork();
    assert.equal(layer.hasTile(0), false);
    assert.deepEqual(frame(), [FIRST]);
    layer.destroy();
  });

  it('keeps the preview when the buffer of the first tile fails, until another try succeeds', async () => {
    const { layer, frame, verify, withPreview } = setup();
    await withPreview();
    assert.ok(layer.uploadTile(flat(1, FIRST), BESIDE));
    await verify(1, 'out of memory');
    assert.deepEqual([layer.hasTile(0), layer.hasTile(1)], [true, false]);
    assert.deepEqual(frame(), [PREVIEW]);
    assert.ok(layer.uploadTile(flat(1, FIRST), BESIDE));
    assert.deepEqual(frame(), [PREVIEW]);
    await verify(1);
    assert.deepEqual(frame(), [FIRST]);
    assert.equal(layer.hasTile(0), false);
    layer.destroy();
  });

  it('removes only the preview that a tile replaces, not a newer one that is still being verified', async () => {
    const { layer, frame, verify, withPreview } = setup();
    await withPreview();
    assert.ok(layer.uploadTile(flat(1, FIRST), BESIDE));
    assert.ok(layer.uploadTile(flat(0, NEWER_PREVIEW)));
    assert.deepEqual(frame(), [PREVIEW]);
    await verify(1);
    assert.equal(layer.hasTile(0), false);
    assert.deepEqual(frame(), [FIRST]);
    await verify(0);
    assert.equal(layer.hasTile(0), true, 'the newer preview was not thrown away');
    assert.deepEqual(frame(), [FIRST], 'but is not drawn over the tile');
    assert.ok(layer.uploadTile(flat(2, SECOND), BESIDE));
    await verify(2);
    assert.equal(layer.hasTile(0), false, 'a tile that came after it replaces it');
    assert.deepEqual(frame(), [FIRST, SECOND]);
    layer.destroy();
  });

  it('does not remove the preview while the GPU holds the visibility of a pick', async () => {
    const { layer, frame, pick, verify, withPreview } = setup();
    await withPreview();
    assert.ok(layer.uploadTile(flat(1, FIRST), BESIDE));
    // The pick hides an element that the picture shows.
    assert.deepEqual(await pick(new Set([101])), [PREVIEW]);
    await verify(1);
    assert.equal(layer.hasTile(0), true, 'tile 1 is ready for the pick, not for the picture');
    assert.deepEqual(await pick(new Set([101])), [FIRST], 'a pick does not hit both');
    assert.equal(layer.hasTile(0), true);
    assert.deepEqual(frame(), [FIRST]);
    assert.equal(layer.hasTile(0), false);
    layer.destroy();
  });

  it('does not remove the preview for a tile that draws nothing', async () => {
    const nothing: Array<[string, Payload]> = [
      ['no geometry', tile(1)],
      ['fewer indices than a triangle has', flat(1, 2)],
      ['pages without products', { ...flat(1, FIRST), productIds: new Uint32Array(), productColors: new Uint32Array() }],
      ['instances of a shape without a triangle', instanced(1, 2)],
    ];
    for (const [name, payload] of nothing) {
      const { layer, frame, withPreview } = setup();
      await withPreview();
      assert.equal(layer.uploadTile(payload, INSTEAD), false, name);
      assert.equal(layer.hasTile(0), true, name);
      assert.deepEqual(frame(), [PREVIEW], name);
      layer.destroy();
    }
  });

  it('gives the only place to a tile that draws something', async () => {
    const something: Array<[string, Payload]> = [
      ['opaque', flat(1, FIRST)],
      ['transparent', tile(1, { transparentPages: [page(FIRST)], flatTriangles: FIRST / 3 })],
      ['instances', instanced(1, FIRST)],
    ];
    for (const [name, payload] of something) {
      const { layer, frame, verify, withPreview } = setup();
      await withPreview();
      assert.equal(layer.uploadTile(payload, INSTEAD), false, `${name}: the GPU has to free the preview first`);
      assert.equal(layer.hasTile(0), false, name);
      assert.equal(await layer.memoryFreed(), true, name);
      assert.ok(layer.uploadTile(payload, INSTEAD), name);
      if (payload.productIds.length) await verify(1);
      assert.deepEqual(frame(), [FIRST], name);
      layer.destroy();
    }
  });
});
