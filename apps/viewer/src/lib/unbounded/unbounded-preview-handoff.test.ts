/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The preview (tile 0) stays in the picture until a tile that the view asked for can be drawn: the real demand on the real layer (#14545). */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import { encodeTilePayload, type UnboundedTileMeta, type UnboundedTilePayload } from './tile-codec.js';
import { TileDemand } from './unbounded-tile-demand.js';

type DemandLayer = ConstructorParameters<typeof TileDemand>[1]['layer'];

const g = globalThis as Record<string, unknown>;
g.GPUBufferUsage ??= { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 };
g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };

/** So many triangles has a tile. They tell in a frame which one was drawn. */
const trianglesOf = (tileId: number) => tileId + 2;

function payloadOf(tileId: number, triangles = trianglesOf(tileId)): UnboundedTilePayload {
  return {
    tileId, originYup: [0, 0, 0], boundsMin: [0, 0, 0], boundsMax: [1, 1, 1], flatTriangles: triangles, instanceCount: 0,
    productIds: Uint32Array.of(tileId * 100 + 1), productColors: Uint32Array.of(0xffffffff),
    opaquePages: triangles ? [{ vertices: new Uint8Array(60), indices: new Uint16Array(3 * triangles), vertexCount: 3 }] : [],
    transparentPages: [], prototypes: [], instancedGroups: [],
  };
}

/** Let everything run that does not wait for the test. */
const settle = async () => { for (let i = 0; i < 12; i++) await setImmediate(); };

/** Look at tiles 1 and 2, the first one nearest. Reading a tile takes until `arrives` has it. */
function look(layer: DemandLayer, arrives: (tileId: number) => Promise<UnboundedTilePayload>) {
  const tiles = [1, 2].map((tileId): UnboundedTileMeta => ({
    tileId, min: [5 * tileId, 0, 0], max: [5 * tileId + 2, 2, 2], productCount: 1, sampleProductId: tileId * 100 + 1, rgba8: 0,
  }));
  const controller = new AbortController(), warnings: string[] = [];
  const demand = new TileDemand(tiles, {
    layer, signal: controller.signal, onWarning: error => warnings.push(error.message), onUpload() {},
    cache: {
      readCachedTile: async id => encodeTilePayload(await arrives(id)),
      async readTileProducts() { return new Uint32Array(); }, async writeCachedTile() { return true; },
    },
    meshers: { mesh() { throw new Error('every tile is cached'); } },
  });
  let now = 0;
  /** The next frame, with the same camera. */
  const update = async () => { demand.update([0, 0, 0], 800, now += 1000); await settle(); };
  return { update, warnings, close: () => controller.abort() };
}

describe('the preview of a streamed model (#14545)', () => {
  it('is drawn while tile 1 waits and after its buffer fails, and leaves once tile 2 can be drawn', async () => {
    const verdicts = new Map<string, Array<(error: { message: string } | null) => void>>(), made = () => ({});
    let newest = '';
    const layer = new UnboundedTileLayer({
      limits: { maxBufferSize: 256 * 1024 * 1024 },
      createBuffer({ size, label = '' }: GPUBufferDescriptor) { newest = label; return { size, destroy() {} }; },
      pushErrorScope() {},
      popErrorScope: () => new Promise(resolve => { verdicts.set(newest, [...verdicts.get(newest) ?? [], resolve]); }),
      createBindGroupLayout: made, createPipelineLayout: made, createShaderModule: made, createRenderPipeline: made, createBindGroup: made,
      queue: { writeBuffer() {}, onSubmittedWorkDone: async () => {} },
    } as unknown as GPUDevice, { tilePoolBytes: 4 * 1024 * 1024, protoPoolBytes: 1024 * 1024 });
    /** The GPU reports on the product buffer of a tile. */
    const verify = async (tileId: number, error: { message: string } | null) => {
      const label = `unbounded-prod-${tileId}`, waiting = verdicts.get(label);
      assert.ok(waiting, `no buffer of tile ${tileId} is being verified`);
      verdicts.delete(label);
      for (const resolve of waiting) resolve(error);
      await settle();
    };
    /** The triangles of each draw call of one frame. */
    const frame = (): number[] => {
      const drawn: number[] = [];
      const pass = { setPipeline() {}, setBindGroup() {}, setVertexBuffer() {}, setIndexBuffer() {}, end() {}, drawIndexed(indices: number) { drawn.push(indices / 3); } };
      layer.encode({
        encoder: { beginRenderPass: () => pass }, colorView: {}, depthView: {}, colorFormat: 'bgra8unorm', depthFormat: 'depth32float', sampleCount: 1,
        width: 1200, height: 800, fovYRadians: 1, ortho: false, orthoHalfHeight: 1, selectedExpressId: null,
        frame: { getCameraWorld: () => [0, 0, 0], getViewProjection: () => ({ m: Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1) }) },
      } as unknown as Parameters<UnboundedTileLayer['encode']>[0]);
      return drawn;
    };

    assert.ok(layer.uploadTile(payloadOf(0)));
    await verify(0, null);
    assert.deepEqual(frame(), [trianglesOf(0)]);

    const { update, warnings, close } = look(layer, async id => payloadOf(id));
    await update();
    assert.deepEqual([1, 2].map(id => layer.hasTile(id)), [true, true], 'both are uploaded, and wait for the GPU');
    for (let i = 0; i < 3; i++) assert.deepEqual(frame(), [trianglesOf(0)], `frame ${i} while both wait`);

    await verify(1, { message: 'out of memory' });
    assert.deepEqual([0, 1].map(id => layer.hasTile(id)), [true, false]);
    assert.deepEqual(frame(), [trianglesOf(0)], 'after the buffer of tile 1 failed');
    await update();
    assert.deepEqual(frame(), [trianglesOf(0)], 'also in the next frame');

    await verify(2, null);
    assert.deepEqual(frame(), [trianglesOf(2)]);
    assert.equal(layer.hasTile(0), false);
    assert.deepEqual(warnings, []);
    close();
    layer.destroy();
  });

  it('does not leave for an empty tile on a layer that draws an uploaded tile at once', async () => {
    const shown = new Set([0]), offered: number[][] = [];
    const layer: DemandLayer = {
      hasTile: id => shown.has(id), evictTile: id => { shown.delete(id); },
      uploadTile(payload, room) { offered.push([payload.tileId, ...room?.spare ?? []]); shown.add(payload.tileId); return true; },
      fitsBeside: () => true, isFull: () => false, memoryFreed: async () => false,
    };
    let release = () => {};
    const second = new Promise<void>(resolve => { release = resolve; });
    const { update, warnings, close } = look(layer, async id => {
      if (id === 2) await second;
      return payloadOf(id, id === 1 ? 0 : undefined);
    });
    await update();
    assert.deepEqual([...shown].sort(), [0, 1], 'tile 1 has nothing to draw');
    assert.deepEqual(offered, [[1]], 'and may not have the place of the preview');
    release();
    await settle();
    assert.deepEqual([...shown].sort(), [1, 2]);
    assert.deepEqual(offered, [[1], [2, 0]]);
    assert.deepEqual(warnings, []);
    close();
  });
});
