/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Streamed tiles count by the part of them that the picture shows (#14545). */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { encodeTilePayload, type UnboundedTileMeta } from './tile-codec.js';
import { selectDemandTiles, type DemandLens } from './unbounded-demand-scheduler.js';
import { MissingTiles } from './unbounded-missing-tiles.js';
import { pictureShare, seenFrom } from './unbounded-picture-part.js';
import { TileDemand } from './unbounded-tile-demand.js';

type Vec = [number, number, number];
/** 500 m above the ground, looking down on about 414 m by 414 m. */
const EYE: Vec = [0, 500, 0], DOWN: Vec = [0, -1, 0], LENS: DemandLens = { up: [0, 0, -1], fovY: Math.PI / 4, aspect: 1 };
const box = (tileId: number, min: Vec, max: Vec): UnboundedTileMeta => ({ tileId, min, max, productCount: 1, sampleProductId: tileId + 200, rgba8: 0 });
/** On the ground, `size` metres wide, with its middle at `x`, `z`. */
const ground = (tileId: number, size: number, x = 0, z = 0) => box(tileId, [x - size / 2, 0, z - size / 2], [x + size / 2, 20, z + size / 2]);
const order = (tiles: UnboundedTileMeta[], isLoaded?: (id: number) => boolean) => selectDemandTiles({
  tiles, eye: EYE, forward: DOWN, lens: LENS, vpH: 871, residentTiles: 0, inFlightCount: 0, maxConcurrent: 96,
  hasTile: () => false, isInFlight: () => false, isLoaded,
}).map(({ tileId }) => tileId);
const share = (tile: UnboundedTileMeta, lens = LENS, eye = EYE, forward: Vec = DOWN) => pictureShare(forward, lens)!(seenFrom(eye, tile));

describe('the share of a tile in the picture', () => {
  it('is all of it, a part of it, or nothing', () => {
    assert.equal(share(ground(1, 100)), 1);
    const half = share(ground(2, 100, 207))!;
    assert.ok(half > 0.45 && half < 0.6, String(half));
    assert.equal(share(ground(3, 100, 600)), undefined);
  });

  it('is nothing when only the sphere around the tile reaches the picture', () => {
    const long = box(1, [400, 0, -5000], [900, 20, 5000]);
    assert.ok(Math.hypot(650, 500) < seenFrom(EYE, long).radius, 'the eye is inside the sphere');
    assert.equal(share(long), undefined);
  });

  it('includes a tile whose objects can reach into the picture from their placements', () => {
    assert.ok(share(ground(1, 100, 207 + 50 + 12)) !== undefined);
    assert.equal(share(ground(1, 100, 207 + 50 + 30)), undefined);
  });

  it('has the same margin around small and long tiles', () => {
    // The picture ends at 207 m. An object placed in the box can reach 14.5 m beyond it.
    for (const [x, z] of [[3, 3], [16, 16], [100, 10]] as const) {
      const from = (gap: number) => box(1, [207 + gap, 0, -z / 2], [207 + gap + x, Math.min(x, z), z / 2]);
      assert.ok(share(from(12)) !== undefined, `${x} m by ${z} m, 12 m outside`);
      assert.equal(share(from(30)), undefined, `${x} m by ${z} m, 30 m outside`);
    }
  });

  it('is not told without a finite direction', () => {
    for (const forward of [[Number.NaN, 0, 0], [Infinity, 0, 0]] as Vec[]) assert.equal(pictureShare(forward, LENS), undefined);
  });

  it('is told in an orthographic view by its height in metres', () => {
    assert.equal(share(ground(1, 100), { ...LENS, orthoHalfHeight: 70 }), 1);
    // 100 m by 100 m of a tile that can draw on 229 m by 229 m.
    const part = share(ground(1, 200), { ...LENS, orthoHalfHeight: 50 })!;
    assert.ok(Math.abs(part - (100 / 229) ** 2) < 1e-9, String(part));
    assert.equal(share(ground(1, 100, 200), { ...LENS, orthoHalfHeight: 60 }), undefined);
  });

  it('counts a flat tile in full', () => assert.equal(share(box(1, [-50, 0, -50], [50, 0, 50])), 1));

  it('never leaves out a point that the picture shows', () => {
    let seed = 5, shown = 0;
    const random = (from: number, to: number) => from + (to - from) * ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let i = 0; i < 3000; i++) {
      const eye: Vec = [random(-300, 300), random(1, 400), random(-300, 300)], yaw = random(0, 2 * Math.PI), pitch = random(-1.4, 1);
      const forward: Vec = [Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch), Math.sin(yaw) * Math.cos(pitch)];
      const at: Vec = [random(-400, 400), random(0, 100), random(-400, 400)], size = 10 ** random(0, 3);
      const tile = box(1, at, [at[0] + random(0, size), at[1] + random(0, 60), at[2] + random(0, size)]);
      // A point of the tile, and where it is in the picture.
      const [x, y, z] = at.map((v, k) => random(v, tile.max[k]!) - eye[k]!) as Vec, ahead = x * forward[0] + y * forward[1] + z * forward[2];
      const right = (z * forward[0] - x * forward[2]) / Math.hypot(forward[0], forward[2]), above = Math.sqrt(Math.max(0, x * x + y * y + z * z - ahead * ahead - right * right));
      if (!(ahead > 0 && Math.abs(right) < ahead * Math.tan(Math.PI / 8) && above < ahead * Math.tan(Math.PI / 8))) continue;
      shown++;
      const part = share(tile, { ...LENS, up: [0, 1, 0] }, eye, forward);
      assert.ok(part !== undefined && part >= 0 && part <= 1, JSON.stringify({ eye, forward, tile }));
    }
    assert.ok(shown > 50, String(shown));
  });
});

describe('the order of streamed tiles', () => {
  it('has every tile in the picture before a much larger one beside it', () => {
    const beside = box(1, [400, 0, -5000], [900, 20, 5000]), small = ground(2, 60, 150, 150);
    assert.deepEqual(order([beside, small]), [2, 1]);
    assert.deepEqual(order([beside, small], id => id === 1), [2, 1], 'also when the other one is loaded');
  });

  it('does not rate a tile by what lies outside the picture', () => {
    // Its far corner makes it large. Only 20 m of its 4 km are in the picture.
    const corner = box(1, [187, 0, 187], [4187, 20, 4187]), inside = ground(2, 200);
    assert.deepEqual(order([corner, inside]), [2, 1]);
  });

  it('has a tile that is partly in the picture before an equal one just beside it', () => {
    assert.deepEqual(order([ground(1, 10, 216), ground(2, 10, -206)]), [2, 1]);
  });

  it('keeps the order by size of tiles that are entirely in the picture', () => {
    assert.deepEqual(order([ground(1, 60, -100), ground(2, 140), ground(3, 100, 100)]), [2, 3, 1]);
  });
});

/** Tile demand with room for `capacity` tiles. `split` has two products that do not fit into one tile, `halves` are their boxes. */
function streamed(tiles: UnboundedTileMeta[], capacity: number, split?: number, halves: UnboundedTileMeta[] = []) {
  const there = new Set<number>(), loaded: number[] = [], controller = new AbortController();
  const demand = new TileDemand(tiles, {
    signal: controller.signal,
    cache: { readCachedTile: async () => null, readTileProducts: async id => id === split ? Uint32Array.of(1, 2) : Uint32Array.of(id + 200), writeCachedTile: async () => true },
    layer: {
      hasTile: id => there.has(id), evictTile: id => { there.delete(id); },
      uploadTile({ tileId }, room) {
        for (const id of room?.spare ?? []) if (there.size >= capacity) there.delete(id);
        if (there.size >= capacity) return false;
        there.add(tileId); loaded.push(tileId);
        return true;
      },
      fitsBeside: (kept, more) => kept + more <= capacity * 2048, isFull: () => there.size >= capacity, memoryFreed: async () => false,
    },
    meshers: {
      mesh: async ({ tileId, productIds }) => {
        if (productIds.length > 1) throw new RangeError('IFC tile mesh budget exceeded');
        const { min, max } = (tileId === split || tileId > tiles.length ? halves[productIds[0]! - 1] : undefined) ?? tiles.find(tile => tile.tileId === tileId)!;
        return { missingDependencies: 0, missingProducts: new Uint32Array(), failedProducts: new Uint32Array(), buffer: encodeTilePayload({
          tileId, originYup: [0, 0, 0], boundsMin: min, boundsMax: max, productIds: Uint32Array.from(productIds), productColors: Uint32Array.of(1),
          opaquePages: [{ vertices: new Uint8Array(60), indices: Uint16Array.of(0, 1, 2), vertexCount: 3 }],
          transparentPages: [], prototypes: [], instancedGroups: [], flatTriangles: 1, instanceCount: 0,
        }) };
      },
    },
    onWarning: () => {}, onUpload: () => {},
  });
  let now = 0;
  return {
    loaded, stop: () => controller.abort(), there: () => [...there].sort((a, b) => a - b),
    async look(eye: Vec, forward: Vec = DOWN) {
      demand.update(eye, 871, now += 200, forward, LENS);
      for (let i = 0; i < 100; i++) await new Promise(setImmediate);
    },
  };
}

describe('streaming when not everything has room', () => {
  // Small blocks side by side in the picture, among tiles that are kilometres long and pass beside it.
  const city = [
    box(1, [300, 0, -9000], [800, 20, 9000]), box(2, [-800, 0, -9000], [-300, 20, 9000]), box(3, [-9000, 0, 300], [9000, 20, 800]),
    ground(4, 80, -100, -100), ground(5, 80, 100, -100), ground(6, 80, -100, 100), ground(7, 80, 100, 100),
    ground(8, 80, 3000), ground(9, 80, 3100),
  ];

  it('shows what is in the picture, whatever the views before left behind', async () => {
    for (const before of [[], [[3050, 500, 0]], [[0, 9000, 0]], [[0, 9000, 0], [3050, 500, 0]], [[3050, 500, 0], [0, 9000, 0]]] as Vec[][]) {
      const s = streamed(city, 4);
      for (const eye of before) await s.look(eye);
      await s.look(EYE);
      assert.deepEqual(s.there(), [4, 5, 6, 7], `after ${before.length} other views`);
      s.stop();
    }
  });

  it('does not let tiles outside the picture take turns while the camera sways', async () => {
    // Room for one more than the picture needs. Which of the two beside it is nearer changes with each sway.
    const s = streamed([ground(1, 80), ground(2, 80, -290), ground(3, 80, 290)], 2);
    for (let i = 0; i < 8; i++) await s.look([i % 2 ? 6 : -6, 500, 0]);
    assert.ok(s.loaded.length <= 3, s.loaded.join());
    s.stop();
  });

  it('gives a loaded tile no advantage any more once the camera is at rest', async () => {
    // Tile 1 loads in the picture. After a small move only tile 2 is in it.
    const s = streamed([ground(1, 80, -150), ground(2, 80, 262)], 1);
    await s.look([-20, 500, 0]);
    assert.deepEqual(s.there(), [1]);
    await s.look([70, 500, 0]);
    assert.deepEqual(s.there(), [1], 'not while it moves');
    await wait(700);
    assert.deepEqual(s.there(), [2]);
    s.stop();
  });

  it('puts the part of a split tile that is outside the picture behind the others', async () => {
    const wide = { ...box(1, [-40, 0, -40], [6000, 20, 40]), productCount: 2 };
    const s = streamed([wide, ground(2, 60, 0, 120)], 2, 1, [ground(0, 60, 5000), ground(0, 60)]);
    await s.look(EYE);
    await s.look([1, 500, 0]);
    assert.deepEqual(s.there(), [2, 3], 'part 1 is 5 km away');
    s.stop();
  });
});

describe('the note that parts of the picture are missing', () => {
  it('ignores a tile that reaches the picture only with the sphere around it', () => {
    const told: boolean[] = [], missing = new MissingTiles(value => told.push(value));
    const view = { eye: EYE, height: 871, forward: DOWN, lens: LENS };
    missing.judge(view, [box(1, [400, 0, -5000], [900, 20, 5000])], true, () => true, () => true);
    assert.deepEqual(told, [false]);
    missing.viewChanged();
    missing.judge(view, [ground(2, 60)], true, () => true, () => true);
    assert.deepEqual(told, [false, true]);
  });
});
