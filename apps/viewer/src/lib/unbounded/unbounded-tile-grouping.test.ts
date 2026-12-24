/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { UnboundedTileMeta } from './tile-codec.js';
import type { ProductColumns } from './unbounded-late-placements.js';
import type { ScanFrame } from './unbounded-scan-protocol.js';
import { SpatialTileBinner } from './unbounded-tile-binning.js';
import { joinCells, TileGrouping } from './unbounded-tile-grouping.js';

type Point = [number, number, number];
/** An object of a file, IFC axes in file units. Without `placed` its placement is missing, without `size` its points are not known. */
interface Thing { placed: Point | null; first?: Point; size?: Point }

const METRES: ScanFrame = { lengthScale: 1, needsShift: false, rtcZup: [0, 0, 0] };
const FIRST_ID = 100;

function columns(things: readonly Thing[], firstId = FIRST_ID): ProductColumns {
  const none = [NaN, NaN, NaN];
  return {
    prodIds: Uint32Array.from(things, (_, i) => firstId + i), prodRgba8: Uint32Array.from(things, (_, i) => 0xff000000 + i),
    prodUnresolvedParent: Uint32Array.from(things, thing => thing.placed ? 0 : 7),
    prodWorldXyz: Float32Array.from(things.flatMap(thing => thing.placed ?? [0, 0, 0])),
    prodPoints: Float32Array.from(things.flatMap(({ first, size = [1, 1, 1] }) => first ? [...first, ...first, ...first.map((v, axis) => v + size[axis]!)] : [...none, ...none, ...none])),
  };
}

/** The columns and tiles that the grid alone makes, as before #14545. */
function gridAlone(batches: readonly ProductColumns[], frame = METRES, fileSize = 1e6) {
  const grid = new SpatialTileBinner(fileSize), tileOf = new Map<number, number>();
  const [effRtcX, effRtcY, effRtcZ] = frame.needsShift ? frame.rtcZup : [0, 0, 0];
  for (const { prodPoints: _, ...batch } of batches) {
    const { tileKeys, tileProductIds } = grid.assignBatch({ ...batch, lengthScale: frame.lengthScale, effRtcX, effRtcY, effRtcZ });
    tileProductIds.forEach((id, i) => tileOf.set(id, tileKeys[i]!));
  }
  return { tileOf, tiles: grid.tiles, min: grid.getBoundsMinYup(), max: grid.getBoundsMaxYup(), total: grid.totalProducts };
}

function group(batches: readonly ProductColumns[], frame = METRES, fileSize = 1e6, maxHeld?: number) {
  const grouping = new TileGrouping(fileSize, frame, maxHeld), tileOf = new Map<number, number>(), sent: number[] = [];
  const take = (all: Iterable<{ tileKeys: Uint32Array; tileProductIds: Uint32Array }>) => {
    for (const { tileKeys, tileProductIds } of all) {
      sent.push(tileProductIds.length);
      tileProductIds.forEach((id, i) => {
        assert.ok(!tileOf.has(id), `object ${id} is in two tiles`);
        tileOf.set(id, tileKeys[i]!);
      });
      // What is handed over belongs to the other thread from then on.
      structuredClone([tileKeys, tileProductIds], { transfer: [tileKeys.buffer as ArrayBuffer, tileProductIds.buffer as ArrayBuffer] });
    }
  };
  for (const batch of batches) take(grouping.add(batch));
  const early = sent.length, { columns: rest, tiles, boundsMinYup: min, boundsMaxYup: max, totalProducts: total } = grouping.finish();
  take(rest);
  return { tileOf, tiles, min, max, total, early };
}

/** Every object is in one tile, the tiles are numbered from 1, know how many objects they have and are not overfull. */
function checkTiles({ tileOf, tiles }: { tileOf: Map<number, number>; tiles: UnboundedTileMeta[] }, objects: number): void {
  assert.equal(tileOf.size, objects);
  assert.deepEqual(tiles.map(tile => tile.tileId), tiles.map((_, i) => i + 1));
  const counts = new Map<number, number>();
  for (const tile of tileOf.values()) counts.set(tile, (counts.get(tile) ?? 0) + 1);
  for (const { tileId, productCount, sampleProductId } of tiles) {
    assert.equal(counts.get(tileId), productCount);
    assert.ok(productCount <= 1024);
    assert.equal(tileOf.get(sampleProductId), tileId);
  }
}

/** Every object has the tile that it has there, and the tiles are the same. A map of all of them takes a minute to print. */
function sameTiles(actual: ReturnType<typeof group>, expected: ReturnType<typeof gridAlone>): void {
  assert.equal(actual.tileOf.size, expected.tileOf.size);
  assert.equal([...expected.tileOf].find(([id, tile]) => actual.tileOf.get(id) !== tile), undefined, 'the first object in another tile');
  assert.deepEqual(actual.tiles, expected.tiles);
  assert.deepEqual([actual.min, actual.max, actual.total], [expected.min, expected.max, expected.total]);
}

/** The same numbers every time. */
function random(seed = 1) {
  return () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
}

/** Objects over a square of 15 km, all with one placement at the origin, as the reported file has them. */
function city(n: number, placed: Point = [0, 0, 0]): Thing[] {
  const next = random();
  return Array.from({ length: n }, () => ({ placed, first: [15_000 * next() - 6000, 15_000 * next() - 6000, 60 * next()] }));
}

describe('grouping of streamed products into tiles (#14545)', () => {
  it('spreads objects with one placement over full tiles of neighbours', () => {
    const things = city(20_000), grouped = group([columns(things.slice(0, 7000)), columns(things.slice(7000), FIRST_ID + 7000)]);
    checkTiles(grouped, things.length);
    assert.equal(gridAlone([columns(things)]).tiles.filter(tile => tile.min[0] === -1.5).length, 20, 'the placements put all at the origin');
    assert.ok(grouped.tiles.length >= 20 && grouped.tiles.length <= 40, `${grouped.tiles.length} tiles`);
    things.forEach(({ first }, i) => {
      const { min, max, suppressHlod } = grouped.tiles[grouped.tileOf.get(FIRST_ID + i)! - 1]!, [x, y, z] = first!;
      [x, z, -y].forEach((v, axis) => assert.ok(min[axis]! <= v && v <= max[axis]!, 'the tile is where the object is'));
      assert.ok(suppressHlod, 'no solid box over an area with streets');
    });
    // Tiles split the area, so together they are not much larger than it.
    const area = grouped.tiles.reduce((sum, { min, max }) => sum + (max[0] - min[0]) * (max[2] - min[2]), 0);
    assert.ok(area < 1.05 * 15_000 ** 2);
    assert.ok(grouped.min[0] < -5900 && grouped.max[0] > 8900 && grouped.min[2] < -8900 && grouped.max[2] > 5900, 'the box of the model is that of the city');
  });

  const FEET: ScanFrame = { lengthScale: 0.3048, needsShift: true, rtcZup: [12, -5, 3] };
  /** Rooms of a building in feet with things in them. `points` tells whether their coordinates are known, and how far off they are. */
  function building(points: number | null): Thing[] {
    const next = random(7);
    return Array.from({ length: 60_000 }, () => {
      const placed: Point = [500 * next() ** 1.2, 250 * next(), 10 * Math.floor(8 * next())];
      return points === null ? { placed } : { placed, first: [placed[0] + points, placed[1], placed[2]] };
    });
  }

  for (const [name, things] of Object.entries({
    // Bodies are extrusions, mapped items and faceted breps, so no points are known.
    'Revit writes': building(null),
    // Bodies are polygonal face sets next to their own placement, and some placements come too late for the scanner.
    'Archicad writes': building(5).map((thing, i) => i % 9 ? thing : { placed: i % 2 ? thing.placed : null }),
    'has one object in eleven far from its placement': building(5).map((thing, i) => i % 11 ? thing : { ...thing, first: [900, 900, 0] as Point }),
  })) {
    it(`leaves the tiles as they are of a building that ${name}`, () => {
      const batches = [columns(things.slice(0, 9999)), columns(things.slice(9999), FIRST_ID + 9999)];
      const before = gridAlone(batches, FEET), grouped = group(batches, FEET);
      assert.ok(before.tiles.length > 96 && before.tiles.length < 236, `${before.tiles.length} tiles are more than are never joined`);
      sameTiles(grouped, before);
      assert.equal(grouped.early, 0);
    });
  }

  it('keeps the grid up to four times the full tiles and joins cells beyond that', () => {
    // 102,400 objects fill 100 tiles. One object more in a place of its own, and there are more than 400.
    const spread = (cells: number): Thing[] => Array.from({ length: 102_400 }, (_, i) => ({ placed: [100 * (i % cells), 0, 0] }));
    const at400 = [columns(spread(400))], at401 = [columns(spread(401))];
    assert.deepEqual(group(at400).tiles, gridAlone(at400).tiles);
    const joined = group(at401);
    checkTiles(joined, 102_400);
    assert.ok(joined.tiles.length <= 200, `${joined.tiles.length} tiles`);
  });

  it('does not join tiles that can all be loaded at once', () => {
    const batches = [columns(Array.from({ length: 96 }, (_, i) => ({ placed: [1000 * i, 0, 0] })))];
    sameTiles(group(batches), gridAlone(batches));
  });

  it('uses the grid at the right place for a building whose objects have one placement', () => {
    const things = building(0), batches = [columns(things.map(({ first }) => ({ placed: [0, 0, 0], first })))];
    const grouped = group(batches, FEET), right = gridAlone([columns(things)], FEET);
    // Rounding to 32 bits comes after the shift here, not before.
    const round = (tiles: UnboundedTileMeta[]) => tiles.map(tile => ({ ...tile, min: tile.min.map(v => Math.round(100 * v)), max: tile.max.map(v => Math.round(100 * v)) }));
    sameTiles({ ...grouped, tiles: round(grouped.tiles) as UnboundedTileMeta[], min: right.min, max: right.max }, { ...right, tiles: round(right.tiles) as UnboundedTileMeta[] });
  });

  it('gives long objects tiles of their own with their real box', () => {
    const things = city(3000), long: Thing[] = [
      { placed: [0, 0, 0], first: [-7000, 0, 0], size: [2500, 4, 1] }, { placed: [0, 0, 0], first: [-7010, 20, 0], size: [3, 1000, 2] },
    ];
    things[1000] = long[0]!;
    things[2000] = long[1]!;
    things[1500] = { placed: [0, 0, 0], first: [5, 5, 5], size: [990, 1, 1] };
    const grouped = group([columns(things)]), tile = grouped.tiles.at(-1)!;
    checkTiles(grouped, 3000);
    assert.deepEqual([...grouped.tileOf].filter(([, id]) => id === tile.tileId).map(([id]) => id), [FIRST_ID + 1000, FIRST_ID + 2000]);
    assert.deepEqual([tile.min, tile.max, tile.suppressHlod], [[-7010, 0, -1020], [-4500, 2, 0], true]);
    assert.equal(grouped.min[0], -7010, 'they count for the box of the model');
  });

  it('keeps objects without a position together and says so', () => {
    const things = city(4000).map((thing, i) => i % 2 ? thing : { placed: null, first: thing.first });
    const grouped = group([columns(things)]), { tileOf, tiles, min, max } = grouped;
    checkTiles(grouped, 4000);
    things.forEach(({ placed }, i) => assert.equal(!!tiles[tileOf.get(FIRST_ID + i)! - 1]!.unplaced, !placed));
    for (const tile of tiles.filter(tile => tile.unplaced)) assert.deepEqual([tile.min, tile.max, tile.suppressHlod], [min, max, true]);
    assert.equal(tiles.filter(tile => tile.unplaced).length, 2);
  });

  it('puts an object whose points are not known at its placement', () => {
    const things = city(2000);
    things[1999] = { placed: [40_000, 3, 1] };
    const { tiles, tileOf, max } = group([columns(things)]);
    assert.equal(tiles[tileOf.get(FIRST_ID + 1999)! - 1]!.max[0], 40_001.5);
    assert.equal(max[0], 40_001.5);
  });

  it('measures in metres and from the shifted origin', () => {
    const frame: ScanFrame = { lengthScale: 0.001, needsShift: true, rtcZup: [1000, 2000, 0] };
    const things: Thing[] = Array.from({ length: 200 }, (_, i) => ({ placed: [0, 0, 0], first: [1e6 + 1e5 * i, 2e6, 0], size: [i ? 1000 : 1e6, 1000, 1000] }));
    const { tiles, min, max } = group([columns(things)], frame);
    assert.deepEqual([min, max], [[0, 0, -1], [1000 * 19.901, 1, 0]].map(corner => corner.map(v => v || 0)));
    assert.deepEqual([tiles.at(-1)!.productCount, tiles.at(-1)!.min[0], tiles.at(-1)!.max[0]], [1, 0, 1000]);
  });

  it('goes on as before with a file of too many objects to hold', () => {
    const things = city(6000), batches = [0, 2000, 4000].map(from => columns(things.slice(from, from + 2000), FIRST_ID + from));
    const grouped = group(batches, METRES, 1e6, 4000);
    sameTiles(grouped, gridAlone(batches));
    assert.ok(grouped.early >= 2, 'nothing is held from then on');
    assert.notDeepEqual(group(batches, METRES, 1e6, 6000).tiles, grouped.tiles);
  });

  it('cuts between cells, and a cell only if it is too full', () => {
    const at: number[] = [];
    // Three cells of 5, 2 and 2 products, then one of 25 far away.
    [[0, 5], [100, 2], [200, 2], [9000, 25]].forEach(([x, n]) => { for (let i = 0; i < n!; i++) at.push(x! + 0.1 * i, 0, 0); });
    const rows = Uint32Array.from({ length: 34 }, (_, i) => i);
    const groups = joinCells(rows, Float32Array.from(at), 16, 10).map(({ rows, whole }) => [rows[0], rows.length, whole]);
    assert.deepEqual(groups, [[0, 7, false], [7, 2, true], [9, 10, true], [19, 10, false], [29, 5, false]]);
  });

  it('has nothing to say about a file without products', () => {
    const { tiles, total, min, max } = group([columns([])]);
    assert.deepEqual([tiles, total, min, max], [[], 0, [-50, -50, -50], [50, 50, 50]]);
  });
});
