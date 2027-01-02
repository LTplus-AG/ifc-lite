/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MisplacedProducts } from './unbounded-misplaced-products.js';
import { SpatialTileBinner } from './unbounded-tile-binning.js';

type Corner = [number, number, number];
const frame = { lengthScale: 1, needsShift: false, rtcZup: [0, 0, 0] as Corner };

/** Products at the origin, each drawn in a box with this corner and size, in the axes of the file. */
function products(first: number, boxes: ReadonlyArray<{ at: Corner; size: number }>) {
  const prodPoints = new Float32Array(9 * boxes.length);
  boxes.forEach(({ at, size }, i) => prodPoints.set([...at, ...at, ...at.map(v => v + size)], 9 * i));
  return {
    prodIds: Uint32Array.from(boxes, (_, i) => first + i), prodRgba8: Uint32Array.from(boxes, (_, i) => i),
    prodUnresolvedParent: new Uint32Array(boxes.length), prodWorldXyz: new Float32Array(3 * boxes.length), prodPoints,
  };
}
const rows = (n: number) => Array.from({ length: n }, (_, i) => i);
const byTile = ({ tileKeys, tileProductIds }: { tileKeys: Uint32Array; tileProductIds: Uint32Array }) => {
  const tiles = new Map<number, number[]>();
  tileKeys.forEach((key, i) => tiles.set(key, [...tiles.get(key) ?? [], tileProductIds[i]!]));
  return tiles;
};

describe('Products drawn away from their placement (#14545)', () => {
  it('puts neighbours into the same tile, whatever their order in the file', () => {
    // Two districts 8 km apart, their buildings taking turns in the file.
    const city = Array.from({ length: 4096 }, (_, i) => ({
      at: [(i % 2) * 8000 + 20 * ((i >> 1) % 45), 20 * Math.floor((i >> 1) / 45), 0] as Corner, size: 10,
    }));
    const aside = new MisplacedProducts(frame), binner = new SpatialTileBinner(1e9);
    assert.equal(aside.take(products(100, city), rows(city.length)).prodIds.length, 0);
    const tiles = byTile(aside.group(binner));
    assert.deepEqual([...tiles.values()].map(ids => ids.length), [1024, 1024, 1024, 1024]);
    assert.deepEqual([...tiles.values()].flat().sort((a, b) => a - b), rows(city.length).map(i => 100 + i), 'each product is in one tile');
    for (const [key, ids] of tiles) {
      const tile = binner.tiles[key - 1]!;
      assert.equal(new Set(ids.map(id => (id - 100) % 2)).size, 1, 'a tile stays in one district');
      assert.ok(tile.max[0] - tile.min[0] <= 1000);
      assert.deepEqual([tile.productCount, tile.sampleProductId, tile.suppressHlod], [1024, ids[0], true]);
      for (const id of ids) {
        const [x, y] = city[id - 100]!.at;
        assert.ok(tile.min[0] <= x && x + 10 <= tile.max[0] && tile.min[2] <= -y - 10 && -y <= tile.max[2], 'its box holds its products');
      }
    }
    assert.equal(binner.totalProducts, city.length);
  });

  it('keeps ground that spans many blocks out of the tiles of the buildings', () => {
    const ground = { at: [0, 0, 0] as Corner, size: 4000 };
    const aside = new MisplacedProducts(frame), binner = new SpatialTileBinner(1e9);
    aside.take(products(1, [ground, { at: [100, 100, 0], size: 10 }, { at: [120, 100, 0], size: 10 }]), rows(3));
    assert.deepEqual([...byTile(aside.group(binner)).values()], [[2, 3], [1]]);
    assert.deepEqual([binner.tiles[0]!.min, binner.tiles[0]!.max], [[100, 0, -110], [130, 10, -100]]);
  });

  it('applies the length unit and the shift of the model', () => {
    const aside = new MisplacedProducts({ lengthScale: 0.001, needsShift: true, rtcZup: [1000, 2000, 3] }), binner = new SpatialTileBinner(1e9);
    aside.take(products(1, [{ at: [1_000_000, 2_000_000, 3000], size: 8000 }]), [0]);
    aside.group(binner);
    assert.deepEqual([binner.tiles[0]!.min, binner.tiles[0]!.max], [[0, 0, -8], [8, 8, 0]]);
  });

  it('leaves the other products of a batch in their order, and starts afresh after each group', () => {
    const aside = new MisplacedProducts(frame, 2), binner = new SpatialTileBinner(1e9);
    const batch = products(1, rows(4).map(i => ({ at: [100 * i, 0, 0] as Corner, size: 1 })));
    assert.equal(aside.take(batch, []), batch);
    assert.deepEqual([...aside.take(batch, [1]).prodIds], [1, 3, 4]);
    assert.equal(aside.full, false);
    aside.take(products(5, [{ at: [50, 0, 0], size: 1 }]), [0]);
    assert.equal(aside.full, true);
    assert.deepEqual([...aside.group(binner).tileProductIds].sort(), [2, 5]);
    assert.equal(aside.full, false);
    assert.equal(aside.group(binner).tileKeys.length, 0);
    assert.equal(binner.tileCount, 1);
  });
});
