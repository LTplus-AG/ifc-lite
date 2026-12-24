/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Which tiles stay when the GPU memory is full: the real demand on the real layer, with a GPU that frees memory late. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { UNBOUNDED_INSTANCE_STRIDE, UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import { decodeTilePayload, encodeTilePayload, type UnboundedTileMeta } from './tile-codec.js';
import { selectDemandTiles } from './unbounded-demand-scheduler.js';
import { TileDemand } from './unbounded-tile-demand.js';
import { TileSizes } from './unbounded-tile-sizes.js';

const PAGE = 1024;
/** An entry of the product table. */
const ENTRY = 16;
/** What a tile takes: pieces of its own (each two pages, or bytes of vertices and indices), pages of shapes by their number, and entries in the product table. */
interface Size { pieces?: number | [vertices: number, indices: number][]; shapes?: Record<number, number>; products?: number; at: number }
interface Budgets { tiles: number; shapes: number; products: number }

function payloadOf(tileId: number, { pieces = 0, shapes = {}, products = 0 }: Size): ArrayBuffer {
  const pages = typeof pieces === 'number' ? Array.from({ length: pieces }, () => [60, 6] as const) : pieces;
  const instances = new Uint8Array(UNBOUNDED_INSTANCE_STRIDE), view = new DataView(instances.buffer);
  view.setUint32(48, 0xffffffff, true);
  view.setUint32(52, tileId * 1000, true);
  const used = Object.entries(shapes).map(([shape, pages]) => ({ shape: Number(shape), pages }));
  return encodeTilePayload({
    tileId, originYup: [0, 0, 0], boundsMin: [0, 0, 0], boundsMax: [1, 1, 1], flatTriangles: pages.length, instanceCount: used.length,
    productIds: Uint32Array.from({ length: products }, (_, i) => tileId * 1000 + i), productColors: new Uint32Array(products),
    opaquePages: pages.map(([vertices, indices]) => ({ vertices: new Uint8Array(vertices), indices: new Uint16Array(indices / 2), vertexCount: vertices / 20 })), transparentPages: [],
    prototypes: used.map(({ shape, pages }) => ({
      repMapId: shape, hashLo: shape, hashHi: 1, vertices: new Uint8Array((pages - 1) * PAGE), indices: new Uint32Array(3), localBounds: Float32Array.of(0, 0, 0, 1, 1, 1),
    })),
    instancedGroups: used.map(({ shape }) => ({ repMapId: shape, protoKey: shape, hashLo: shape, hashHi: 1, instances })),
  });
}

/**
 * With `byAge` the oldest tiles make room and each tile gets one try per view, as before there was a ranking. The GPU
 * reports after `fails` steps that the buffer of the tile `broken` failed. Tile `i + 1` has size `sizes[i]` and stands at `at`. The view needs the tiles closest to it most.
 */
function run(sizes: Size[], budgets: Partial<Budgets>, options: { wait?: (id: number) => number; ticks?: () => number; frees?: () => number; preview?: Size; byAge?: boolean; broken?: number; fails?: number; unreadable?: number[] } = {}) {
  const g = globalThis as Record<string, unknown>;
  g.GPUBufferUsage ??= { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 };
  g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
  const { tiles = 4096, shapes = 4096, products = 64 * PAGE } = budgets, made = () => ({});
  let busy = 0;
  /** `Infinity` never ends. */
  const pause = async (steps: number) => {
    busy++;
    if (steps === Infinity) await new Promise(() => {});
    for (let i = 0; i < steps; i++) await setImmediate();
    busy--;
  };
  let failed = false, changed = false;
  const layer = new UnboundedTileLayer({
    limits: { maxBufferSize: 256 * PAGE * PAGE },
    createBuffer({ size, label }: GPUBufferDescriptor) { failed ||= label === `unbounded-prod-${options.broken}`; return { size, destroy() {} }; },
    pushErrorScope() { failed = false; },
    async popErrorScope() { const error = failed ? { message: 'out of memory' } : null; await pause(options.fails ?? 4); return error; },
    createBindGroupLayout: made, createPipelineLayout: made, createShaderModule: made, createRenderPipeline: made, createBindGroup: made,
    queue: { writeBuffer() {}, onSubmittedWorkDone: () => pause(options.frees?.() ?? 3) },
  } as unknown as GPUDevice, { tilePoolBytes: tiles * PAGE, protoPoolBytes: shapes * PAGE, productBudgetBytes: products, onTilesChanged() { changed = true; } });
  if (options.preview) {
    const preview = decodeTilePayload(payloadOf(0, options.preview));
    assert.ok(preview && layer.uploadTile(preview));
  }
  const bytesOf = sizes.map((size, i) => payloadOf(i + 1, size).byteLength);
  // The number of products says how large a tile will be.
  const all: UnboundedTileMeta[] = sizes.map(({ at }, i) => ({ tileId: i + 1, min: [at, 0, 0], max: [at + 2, 2, 2], productCount: bytesOf[i]!, sampleProductId: i + 1, rgba8: 0 }));
  const reads: number[] = [], warnings: string[] = [], controller = new AbortController();
  /** The place of each tile in the order of the view, the most important first. */
  let order: number[] = [];
  const rank = (id: number) => { const at = order.indexOf(id); return at < 0 ? Infinity : at; };
  const shown = () => all.map(tile => tile.tileId).filter(id => layer.hasTile(id));
  const upload = layer.uploadTile.bind(layer);
  layer.uploadTile = (payload, room) => {
    const before = shown(), taken = upload(payload, room);
    for (const id of options.byAge ? [] : before) assert.ok(layer.hasTile(id) || rank(id) > rank(payload.tileId), `tile ${id} left for tile ${payload.tileId}, which matters less`);
    return taken;
  };
  const demand = new TileDemand(all, {
    layer: options.byAge ? { hasTile: id => layer.hasTile(id), evictTile: id => layer.evictTile(id), uploadTile: tile => layer.uploadTile(tile), fitsBeside: () => true, isFull: () => false, memoryFreed: async () => false } : layer,
    signal: controller.signal, onWarning: error => warnings.push(error.message), onUpload() {},
    cache: {
      async readCachedTile(id) {
        reads.push(id);
        if (options.unreadable?.includes(id)) throw new Error('unreadable');
        await pause(options.wait?.(id) ?? 0);
        // Reads can also end right after one another, while an upload is not finished yet.
        for (let ticks = options.ticks?.() ?? 0; ticks > 0; ticks--) await undefined;
        return payloadOf(id, sizes[id - 1]!);
      },
      async readTileProducts() { return new Uint32Array(); }, async writeCachedTile() { return true; },
    },
    meshers: { mesh() { throw new Error('every tile is cached'); } },
  });
  if (options.byAge) Object.assign(demand, { retryBelow() {} });
  let now = 0;
  /** Look from `x` until nothing happens any more, or for a number of steps. Returns the tiles that are shown. */
  const look = async (x: number, steps = Infinity) => {
    reads.length = warnings.length = 0;
    order = selectDemandTiles({ tiles: all, eye: [x, 0, 0], vpH: 800, residentTiles: 0, inFlightCount: 0, maxConcurrent: all.length, hasTile: () => false, isInFlight: () => false })
      .map(tile => tile.tileId);
    demand.update([x, 0, 0], 800, now += 1000);
    return settle(x, steps);
  };
  /** Ask for one tile, whatever the camera at `x` sees. */
  const ask = async (id: number, x: number) => {
    order = [id, ...order.filter(other => other !== id)];
    demand.setProbeTile(all[id - 1]);
    return settle(x);
  };
  const settle = async (x: number, steps = Infinity) => {
    for (let quiet = 0, left = Math.min(steps, 5000); quiet < 12 && left > 0; left--) {
      assert.ok(left > 1 || steps < Infinity, 'the view does not come to rest');
      await setImmediate();
      // The next frame, with the same camera.
      if (changed) demand.update([x, 0, 0], 800, now += 1000);
      quiet = busy || changed ? 0 : quiet + 1;
      changed = false;
    }
    return shown();
  };
  const loading = () => (demand as unknown as { running: Set<number> }).running.size;
  /** Whether a missing tile would find room at rest, without any other leaving. */
  const wouldFit = async (id: number) => {
    const payload = decodeTilePayload(payloadOf(id, sizes[id - 1]!))!;
    do if (upload(payload, { spare: [], maxTiles: 96 })) return true; while (await layer.memoryFreed());
    return false;
  };
  return { look, ask, reads, warnings, controller, layer, rank, loading, wouldFit };
}

describe('room for a tile when the GPU memory is full', () => {
  const inRow = (sizes: Array<Omit<Size, 'at'>>): Size[] => sizes.map((size, i) => ({ ...size, at: i * 5 }));
  /** Only the read with this number takes long. */
  const slowRead = (slow: number) => { let read = 0; return () => read++ === slow ? 40 : 0; };

  it('keeps the better tiles of a view at rest', async () => {
    // Four shapes of two pages fill the pool, tiles 5 to 7 find no room.
    const { look, reads, warnings } = run(inRow([1, 2, 3, 4, 5, 6, 7].map(shape => ({ shapes: { [shape]: 2 } }))), { shapes: 8 });
    assert.deepEqual(await look(0), [1, 2, 3, 4]);
    assert.deepEqual(reads, [1, 2, 3, 4, 5, 6, 7], 'no tile is loaded twice');
    assert.deepEqual(warnings, [], 'nothing unusual while the memory for shapes is full');
  });

  it('removes the preview once the first tile is there, also when there is room for both', async () => {
    const { look, layer } = run(inRow([{ pieces: 1 }]), {}, { preview: { pieces: 1, at: 0 } });
    assert.equal(layer.hasTile(0), true);
    assert.deepEqual(await look(0), [1]);
    assert.equal(layer.hasTile(0), false);
  });

  it('warns when a tile finds no room although much is free', async () => {
    const { look, warnings } = run(inRow([{ shapes: { 1: 2 } }, { shapes: { 2: 9 } }]), { shapes: 8 });
    assert.deepEqual(await look(0), [1]);
    assert.deepEqual(warnings, ['GPU upload refused for IFC tile 2']);
  });

  /** Tiles that take only this many pieces of two pages each. */
  const flat = (pieces: number[]) => inRow(pieces.map(count => ({ pieces: count })));
  const row = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

  it('gives up after eight tiles in a row that were too large, and tries again from elsewhere', async () => {
    // Four tiles of four pages stay below 80 % of 22.
    const { look, reads } = run(flat(Array(40).fill(2)), { tiles: 22 });
    assert.deepEqual(await look(0), [1, 2, 3, 4]);
    assert.deepEqual(reads, row(1, 12));
    assert.deepEqual(await look(200), [37, 38, 39, 40]);
    assert.ok(new Set(reads).size <= 14, 'tiles that left let others try again, but hardly more than these: ' + reads.join());
  });

  it('goes on to the tiles that need no shapes when the memory for shapes is full', async () => {
    // Tiles 1 to 4 fill the memory for shapes, and nine more need new ones. The 40 after them need none.
    const sizes = [...row(1, 13).map(shape => ({ shapes: { [shape]: 2 } })), ...Array.from({ length: 40 }, () => ({ pieces: 1 }))];
    // So close to one another that the view asks for all of them.
    const { look } = run(sizes.map((size, i) => ({ ...size, at: 2 * i })), { shapes: 8 });
    assert.deepEqual(await look(0), [1, 2, 3, 4, ...row(14, 53)]);
  });

  it('does not count tiles that only lack room for shapes', async () => {
    // Three tiles take 12 of 17 pages. Nine small ones need shapes that are too large. The many products of the last one make it look large, but it is small.
    const sizes = [...Array(3).fill({ pieces: 2 }), ...row(1, 9).map(shape => ({ shapes: { [shape]: 20 } })), { pieces: 1, products: 40_000 }];
    const { look, reads } = run(inRow(sizes), { tiles: 22, shapes: 8, products: 40_000 * ENTRY });
    assert.deepEqual(await look(0), [1, 2, 3, 13]);
    assert.deepEqual(reads, row(1, 13));
  });

  it('still tries small tiles after many large ones were too large', async () => {
    // Tile 1 takes 52 of the 63 pages that tiles can have together, and the next twelve need 30 each. The five small ones fit.
    const { look, reads } = run(flat([26, ...Array(12).fill(15), ...Array(5).fill(1)]), { tiles: 80 });
    assert.deepEqual(await look(0), [1, ...row(14, 18)]);
    assert.ok(reads.length < 18, 'not all of the large ones are tried: ' + reads.join());
    await look(1);
    const again = reads.filter(id => id > 1 && id < 14);
    await look(2);
    assert.ok(!reads.some(id => again.includes(id)), 'and none whose size is known is read again');
  });

  it('counts only tiles in a row, and starts anew after one that fits', async () => {
    const { look, reads } = run(flat([26, ...Array(7).fill(15), 1, ...Array(12).fill(15)]), { tiles: 80 });
    assert.deepEqual(await look(0), [1, 9]);
    assert.deepEqual(reads, row(1, 17));
  });

  it('starts the count again after a small tile that only lacks room for shapes', async () => {
    // 60 of 79 pages are taken. Four and five tiles of 60 are too large, but not eight in a row: tile 6 has only two pages, and its shape has no room.
    const { look } = run(inRow([{ pieces: 30, shapes: { 1: 8 } }, ...Array(4).fill({ pieces: 30 }), { shapes: { 2: 8 } }, ...Array(5).fill({ pieces: 30 }), { pieces: 6, products: 700 }]), { tiles: 100, shapes: 8 });
    assert.deepEqual(await look(0), [1, 12]);
  });

  it('expects of a tile no less than any took so far', async () => {
    // Equally large tiles of four pages, and four of them stay below 80 % of 24. Half a tile more would fit.
    const { look, reads } = run(flat(Array(40).fill(2)), { tiles: 24 });
    assert.deepEqual(await look(0), [1, 2, 3, 4]);
    assert.deepEqual(reads, row(1, 12));
  });

  it('does not read a tile again with each camera move while the same ones keep it out', async () => {
    const sizes = Array.from({ length: 40 }, (_, i) => ({ shapes: { [i + 1]: 2 }, at: 2 * i }));
    const { look, reads } = run(sizes, { shapes: 8 });
    const shown = await look(0);
    for (let step = 1; step < 5; step++) {
      assert.deepEqual(await look(step / 100), shown);
      assert.deepEqual(reads, []);
    }
    // From the other end others matter more, and they are read.
    assert.deepEqual(await look(78), [37, 38, 39, 40]);
  });

  it('tries a tile again when the one that kept it out came back to another place', async () => {
    // Eight pages for shapes, and tile 2 lies on pages 3 and 4. Tile 4 needs four in a row. Tile 3 never fits, and is slow.
    const sizes: Size[] = [{ at: 0, shapes: { 1: 3 } }, { at: 8, shapes: { 2: 2 } }, { at: 15, shapes: { 3: 12 } }, { at: 16, shapes: { 4: 5 } }, { at: -3, shapes: { 5: 2 } }, { at: 1000, shapes: { 6: 8 } }];
    const { look } = run(sizes, { shapes: 8 }, { wait: id => id === 3 ? 10 : 0 });
    assert.deepEqual(await look(4), [1, 2, 5]);
    assert.deepEqual(await look(12), [1, 2, 5], 'tile 4 matters more than tiles 1 and 5 now, but without them there are only gaps of three pages');
    assert.deepEqual(await look(1000), [6], 'all others left');
    // Tile 2 comes back to pages 0 and 1.
    assert.deepEqual(await look(12), [2, 4]);
  });

  it('shows a tile whose own shape lies in the middle of the memory, and moves that shape (#14890)', async () => {
    // Shape 2 lies on pages 2 and 3. The gaps around it have two and four pages, and tile 2 needs six in a row.
    const { look, reads } = run([{ at: 0, shapes: { 1: 2, 2: 2, 3: 4 } }, { at: 200, shapes: { 2: 2, 4: 6 } }], { shapes: 8 });
    assert.deepEqual(await look(0), [1]);
    assert.deepEqual(await look(200), [2]);
    assert.deepEqual(reads, [2], 'it is read once');
  });

  describe('after a tile was refused because of a shape that it shares with a more important one', () => {
    // Shape 2 lies on pages 2 and 3 and stays for tile 4. The gaps around it have two and four pages, and tile 2 needs six in a row.
    const refused = async () => {
      const view = run([{ at: 0, shapes: { 1: 2, 2: 2, 3: 4 } }, { at: 180, shapes: { 2: 2, 4: 6 } }, { at: 400, shapes: { 5: 8 } }, { at: 90, shapes: { 2: 2 } }], { shapes: 8 });
      assert.deepEqual(await view.look(0), [1, 4]);
      assert.deepEqual(await view.look(120), [1, 4]);
      return view;
    };

    it('tries it again when the memory changed', async () => {
      const { look } = await refused();
      assert.deepEqual(await look(400), [3]);
      assert.deepEqual(await look(120), [2, 4]);
    });

    it('also when only the search asks for it', async () => {
      const { look, ask } = await refused();
      assert.deepEqual(await look(400), [3]);
      assert.deepEqual(await ask(2, 400), [2]);
    });
  });

  it('forgets a refusal when the memory changed before it was noted', () => {
    const sizes = new TileSizes(), layer = { hasTile: (id: number) => id === 1, fitsBeside: () => true };
    const worthLoading = () => { const ask = sizes.inOrder(layer, new Set()); ask(1, 1); return ask(2, 1); };
    const { changes } = sizes;
    sizes.refuse(2, [1], changes);
    assert.equal(worthLoading(), false);
    sizes.memoryChanged();
    assert.equal(worthLoading(), true);
    sizes.refuse(2, [1], changes);
    assert.equal(worthLoading(), true);
  });

  it('remembers nothing when the camera moves on while a tile waits for its room', async () => {
    // Tiles 1 and 2 fill the nine pages. Seen from 20 tile 3 gets the room of tile 2, but the camera leaves before the GPU has freed it.
    const { look } = run([{ at: 0, shapes: { 1: 7 } }, { at: -80, shapes: { 2: 2 } }, { at: 100, shapes: { 3: 2 } }], { shapes: 9 }, { frees: () => 40 });
    assert.deepEqual(await look(-60), [1, 2]);
    assert.deepEqual(await look(20, 20), [1]);
    assert.deepEqual(await look(-60), [1, 2]);
    assert.deepEqual(await look(20), [1, 3]);
  });

  it('does not count tiles that could not be read', async () => {
    const { look, reads } = run(flat(Array(40).fill(2)), { tiles: 22 }, { unreadable: row(5, 12) });
    assert.deepEqual(await look(0), [1, 2, 3, 4]);
    assert.deepEqual(reads, row(1, 20));
  });

  it('starts again without a move of the camera when a tile leaves after it gave up', async () => {
    const { look, reads, layer } = run(flat(Array(40).fill(2)), { tiles: 22 });
    await look(0);
    layer.evictTile(1);
    assert.deepEqual(await look(0), [2, 3, 4, 5]);
    assert.ok(reads.length <= 10, reads.join());
    assert.deepEqual(await look(0), [2, 3, 4, 5]);
    assert.deepEqual(reads, [], 'and comes to rest');
  });

  it('goes on after many tiles without room while much is free', async () => {
    const { look, warnings } = run(inRow(Array.from({ length: 20 }, (_, i) => ({ shapes: { [i + 1]: i === 19 ? 2 : 9 } }))), { shapes: 8 });
    assert.deepEqual(await look(0), [20]);
    assert.equal(warnings.length, 19);
  });

  it('gives a better tile the room of the least important ones, without a move of the camera', async () => {
    const { look, reads } = run(inRow([2, 2, 2, 2, 2, 4].map((pages, i) => ({ shapes: { [i + 1]: pages } }))), { shapes: 8 });
    assert.deepEqual(await look(0), [1, 2, 3, 4]);
    // Tile 6 is nearest now and takes the room of tiles 1 and 2, then tile 5 that of tile 3.
    assert.deepEqual(await look(27), [4, 5, 6]);
    assert.deepEqual(reads.slice(0, 2), [6, 5]);
  });

  it('lets none leave when all less important ones together are not enough', async () => {
    // Seen from the far end tile 4 comes second. It needs four pages, but tiles 2 and 3 share a shape of two.
    const sizes: Size[] = [{ at: 30, shapes: { 1: 6 } }, { at: 0, shapes: { 2: 2 } }, { at: 1, shapes: { 2: 2 } }, { at: 60, shapes: { 4: 4 } }];
    const { look, reads, warnings } = run(sizes, { shapes: 8 });
    assert.deepEqual(await look(10), [1, 2, 3]);
    assert.deepEqual(await look(38), [1, 2, 3]);
    assert.deepEqual(reads, [4]);
    assert.deepEqual(warnings, []);
  });

  it('frees only what is missing when the best tile arrives last', async () => {
    // The best tile needs 256 of 512 KiB, three others hold 128 KiB each: one of them has to leave.
    const sizes = inRow([{ shapes: { 1: 256 } }, ...[2, 3, 4].map(shape => ({ shapes: { [shape]: 128 } }))]);
    const { look } = run(sizes, { shapes: 512 }, { wait: slowRead(0) });
    assert.deepEqual(await look(0), [1, 2, 3]);
  });

  it('never lets a better tile leave when an upload fills the memory for products', async () => {
    // Tile 1 holds 50 % and tile 3 takes 5 %. Tile 2 comes later and needs 25 %, and the room of the shape of tile 3.
    const sizes = inRow([{ products: 640 }, { products: 320, shapes: { 2: 2 } }, { products: 64, shapes: { 3: 2 } }]);
    const { look } = run(sizes, { products: 1280 * ENTRY, shapes: 2 }, { wait: slowRead(1) });
    assert.deepEqual(await look(0), [1, 2]);
  });

  it('keeps a small tile next to one that takes more than three quarters', async () => {
    const { look } = run(inRow([{ products: 76 }, { products: 2 }]), { products: 100 * ENTRY });
    assert.deepEqual(await look(0), [1, 2]);
  });

  it('shows the same tiles in every order of arrival when no shapes take part', async () => {
    // 76, 8 and 10 of 100: only the best one fits below 80, in every order of arrival.
    for (const slow of [0, 1, 2]) {
      const { look } = run(inRow([{ products: 76 }, { products: 8 }, { products: 10 }, { products: 3 }]), { products: 100 * ENTRY }, { wait: slowRead(slow) });
      assert.deepEqual(await look(0), [1, 4], `read ${slow} takes long`);
    }
  });

  it('replaces a tile that came in a moment ago', async () => {
    // Both reads end together. The worse tile enters first by a hair, and there is room for one of them.
    for (let ticks = 0; ticks < 12; ticks++) {
      let read = 0;
      const { look } = run(inRow([{ products: 50 }, { products: 50 }]), { products: 100 * ENTRY }, { ticks: () => read++ ? 0 : ticks });
      assert.deepEqual(await look(0), [1], `${ticks} ticks`);
    }
  });

  it('shows the next tile when the buffer of a better one fails later', async () => {
    const { look } = run(inRow([{ products: 50 }, { products: 50 }]), { products: 100 * ENTRY }, { broken: 1 });
    assert.deepEqual(await look(0), [2]);
  });

  describe('when tiles leave for one that does not get in', () => {
    // Tiles 3 and 4 are there and 2 of 8 pages are free. Tile 2 needs 7 pages, and both leave for it. While the GPU
    // frees their memory, tile 1 takes the 2 pages.
    const start = async (options: { broken?: number; fails?: number } = {}) => {
      const sizes = inRow([{ shapes: { 1: 2 }, products: 1 }, { shapes: { 2: 7 } }, { shapes: { 3: 3 } }, { shapes: { 4: 3 } }]);
      let read = 0;
      const test = run(sizes, { shapes: 8 }, { wait: () => [0, 0, 30, 40][read++] ?? 0, frees: () => 40, ...options });
      assert.deepEqual(await test.look(40, 20), [3, 4]);
      assert.deepEqual(await test.look(0, 35), [1], 'tiles 3 and 4 left');
      return test;
    };

    it('loads them again', async () => {
      const { look } = await start();
      assert.deepEqual(await look(0), [1, 3, 4]);
    });

    it('comes to rest, also when the buffer of the better one fails after that', async () => {
      const { look, reads, loading } = await start({ broken: 1, fails: 200 });
      // Then tile 2 gets another try and the room of tiles 3 and 4.
      assert.deepEqual(await look(0), [2]);
      const loads = [1, 2, 3, 4].map(id => reads.filter(other => other === id).length);
      assert.ok(Math.max(...loads) <= 4, reads.join());
      // The camera stays where it is: nothing loads or leaves any more.
      for (let frame = 0; frame < 20; frame++) assert.deepEqual(await look(0, 50), [2]);
      assert.deepEqual([reads.length, loading()], [0, 0]);
    });
  });

  it('looks for room in one piece, not only for enough bytes', async () => {
    // The preview fills the first 384 pages and tile 1 the next 128. Tile 2 needs 576 pages in a row.
    const { look } = run([{ pieces: [[65_520, 65_532]], at: 0 }, { pieces: [[589_820, 65_532]], at: 1000 }], { tiles: 1024 }, { preview: { pieces: Array(4).fill([81_920, 16_380]), at: 0 } });
    assert.deepEqual(await look(0), [1]);
    assert.deepEqual(await look(1000), [2]);
  });

  it('lets the preview leave first', async () => {
    const { look, layer } = run(inRow([{ pieces: 3 }, { pieces: 3 }]), { tiles: 16 }, { preview: { at: 0, pieces: 8 } });
    assert.deepEqual(await look(0), [1, 2]);
    assert.equal(layer.hasTile(0), false);
  });

  it('stops waiting for a GPU that never answers when the model is closed', async () => {
    const { look, warnings, controller, loading } = run(inRow([2, 2, 2].map((pages, i) => ({ shapes: { [i + 1]: pages } }))), { shapes: 4 }, { frees: () => Infinity });
    assert.deepEqual(await look(0, 50), [1, 2]);
    await look(11, 50);
    assert.ok(loading() > 0);
    controller.abort();
    await setImmediate();
    assert.equal(loading(), 0);
    assert.deepEqual(warnings, []);
  });

  // Compared with the oldest tiles making room, over the same tiles, waits and views. Such a view may show other tiles, and
  // more of them, but the best one that only one of both shows has to be here. With shapes of different lengths, luck with
  // the gaps could decide otherwise. That did not happen with these seeds, and is no promise for others.
  it('shows the best tiles that fit', async t => {
    let checked = 0, gaps = 0, most = 0;
    /** Full views with shapes of one length, and of different lengths. */
    const [same, mixed] = [0, 1].map(() => ({ full: 0, better: 0, worse: 0, fewer: 0, more: 0 }));
    const random = (seed: number) => (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
    const next = random(14689);
    for (let round = 0; round < 200; round++) {
      const budgets: Budgets = { tiles: 40, shapes: 16, products: PAGE };
      // Shapes of different lengths can leave gaps in their pool that are too short for the next one. In every other round all have the same.
      const even = round % 2 === 0, count = 4 + next(12), pagesOf = Array.from({ length: 10 }, () => even ? 2 : 2 + next(6));
      const sizes = Array.from({ length: count }, (_, i) => ({
        at: 10 * i + next(9), pieces: next(3) ? 1 + next(5) : 0, products: next(3) ? 1 + next(40) : 0,
        shapes: Object.fromEntries(Array.from({ length: next(even ? 5 : 3) }, () => next(10)).map(shape => [shape, pagesOf[shape]!])) as Record<number, number>,
      }));
      const late = next(3) ? 1 + next(12) : 1;
      const preview = next(2) ? { at: 0, pieces: 1 + next(6) } : undefined;
      const broken = next(4) ? undefined : 1 + next(count);
      const start = (byAge: boolean) => {
        const wait = random(round), frees = random(-round), ticks = random(3 * round);
        return run(sizes, budgets, { broken, wait: () => wait(late), ticks: () => ticks(8), frees: () => 1 + frees(6), preview, byAge });
      };
      const { look, reads, rank, controller, wouldFit } = start(false), old = start(true);
      /** What tiles take together, by their sizes alone. */
      const sum = (ids: number[]): Budgets => {
        const of = ids.map(id => sizes[id - 1]!), shapes = new Set(of.flatMap(size => Object.keys(size.shapes).map(Number)));
        return {
          tiles: of.reduce((n, size) => n + 2 * size.pieces + 2 * Object.keys(size.shapes).length, 0),
          products: of.reduce((n, size) => n + ENTRY * size.products, 0), shapes: [...shapes].reduce((n, shape) => n + pagesOf[shape]!, 0),
        };
      };
      for (let view = 0; view < 3; view++) {
        // Half of the time the next view comes before this one is complete.
        const x = next(10 * count), steps = view < 2 && next(2) ? 1 + next(40) : Infinity;
        const [shown, before] = await Promise.all([look(x, steps), old.look(x, steps)]), text = () => JSON.stringify({ round, view, x, sizes, shown, before });
        if (steps < Infinity) continue;
        const now = sum(shown);
        assert.ok(now.tiles <= budgets.tiles && now.shapes <= budgets.shapes && now.products <= budgets.products, text());
        for (let id = 1; id <= count; id++) {
          if (shown.includes(id) || rank(id) === Infinity || id === broken) continue;
          assert.ok(!await wouldFit(id), `tile ${id} still fits: ${text()}`);
          const more = shown.filter(other => rank(other) < rank(id)), left = sum(more), then = sum([...more, id]);
          // Would it fit without all tiles that matter less? Tiles together take less than 80 %, a single one may take all.
          const fits = (key: 'tiles' | 'products') => then[key] === left[key] || then[key] < Math.floor(0.8 * budgets[key]) || (!left[key] && then[key] <= budgets[key]);
          // By the sizes alone, this only holds where no shape can fall into a gap.
          if (!even && then.shapes > left.shapes) { gaps++; continue; }
          assert.ok(!(fits('tiles') && fits('products') && then.shapes <= budgets.shapes), `tile ${id} is missing: ${text()}`);
          checked++;
        }
        // The most important tile that only one of the two shows has to be here.
        const [first] = [...new Set([...shown, ...before])].filter(id => shown.includes(id) !== before.includes(id)).sort((a, b) => rank(a) - rank(b));
        const worse = first !== undefined && !shown.includes(first) && rank(first) < Infinity;
        if (even) assert.ok(!worse, `tile ${first} was there by age: ${text()}`);
        const views = even ? same! : mixed!;
        views.worse += Number(worse);
        views.better += Number(first !== undefined && shown.includes(first));
        views.full += Number(shown.length < count);
        views.fewer += Number(shown.length < before.length);
        views.more += Number(shown.length > before.length);
        // A broken buffer frees room later and starts further tries.
        if (!broken) most = Math.max(most, ...sizes.map((_, i) => reads.filter(id => id === i + 1).length));
      }
      controller.abort();
      old.controller.abort();
    }
    const text = JSON.stringify({ same, mixed, checked, gaps, most });
    t.diagnostic(text);
    assert.ok(Math.min(same!.full, mixed!.full) > 100 && checked > 500 && Math.min(same!.better, mixed!.better) > 100 && !mixed!.worse, text);
    assert.ok(most <= 4, `a tile was loaded ${most} times`);
  });
});
