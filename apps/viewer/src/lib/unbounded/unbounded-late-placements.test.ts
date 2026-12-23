/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { deserializeTilesMeta, serializeTilesMeta, type UnboundedTileMeta } from './tile-codec.js';

const wasmPath = new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
const skip = !existsSync(wasmPath) && 'Run pnpm build:wasm to exercise the scanner boundary';

const WINDOW = 8 * 1024 * 1024;
const header = "ISO-10303-21;HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;DATA;\n";
const end = 'ENDSEC;END-ISO-10303-21;\n';
const frame = { rtcZup: [0, 0, 0] as [number, number, number], needsShift: false, lengthScale: 1 };

const wall = (id: number, placement: number) => `#${id}=IFCWALL($,$,'Wall ${id}',$,$,#${placement},#9999,$);\n`;
/** Placement `id`, its axis `id + 1` and its point `id + 2`. */
const placement = (id: number, xyz: string, parent = '$') =>
  `#${id}=IFCLOCALPLACEMENT(${parent},#${id + 1});\n#${id + 1}=IFCAXIS2PLACEMENT3D(#${id + 2},$,$);\n#${id + 2}=IFCCARTESIANPOINT((${xyz}));\n`;

/** One read window for each text, the header in front of the first. Other records fill each window up. */
function fileOf(...windows: string[]): File {
  const line = (id: number, length: number) => `#${id}=IFCLABEL('${'x'.repeat(length - 22)}');\n`;
  const parts = windows.map((text, i) => {
    const all = (i ? '' : header) + text;
    if (i === windows.length - 1) return all + end;
    const rest = WINDOW - all.length, n = Math.floor(rest / 1000), first = 1_000_000 + 10_000 * i;
    return all + Array.from({ length: n }, (_, k) => line(first + k, k ? 1000 : rest - 1000 * (n - 1))).join('');
  });
  return new File(parts, 'late.ifc');
}

function meter(file: File) {
  const reads: number[] = [];
  const metered: Pick<File, 'size' | 'slice'> = { size: file.size, slice: (from = 0, to) => { reads.push(from); return file.slice(from, to); } };
  return { reads, metered };
}

describe('placements the scanner cannot follow', { skip }, () => {
  async function load() {
    const wasm = await import('@ifc-lite/wasm');
    wasm.initSync({ module: readFileSync(wasmPath) });
    return import('./unbounded-file-scan.js');
  }

  /** `batches` holds the products of each batch, `at` the middle of the tile of a product, IFC axes. */
  async function scan(file: Pick<File, 'size' | 'slice'>) {
    const { scanFile } = await load();
    const batches: number[][] = [], tileOf = new Map<number, number>();
    const steps = scanFile(file, frame);
    let step = await steps.next();
    for (; !step.done; step = await steps.next()) {
      const { tileKeys, tileProductIds } = step.value.batch;
      assert.ok(tileKeys && tileProductIds);
      batches.push([...tileProductIds]);
      tileProductIds.forEach((id, i) => {
        assert.ok(!tileOf.has(id), `product ${id} is assigned twice`);
        tileOf.set(id, tileKeys[i]!);
      });
    }
    const { tiles } = step.value;
    const tile = (id: number): UnboundedTileMeta => tiles[tileOf.get(id)! - 1]!;
    const at = (id: number) => {
      const { min, max } = tile(id);
      const [x, y, z] = [0, 1, 2].map(axis => (min[axis]! + max[axis]!) / 2);
      return [x, 0 - z!, y];
    };
    return { batches, tiles, tile, at, result: step.value };
  }

  it('finds placements that come long after their products as Archicad writes them', async () => {
    const file = fileOf(
      wall(10, 100) + wall(11, 110) + wall(12, 120) + placement(120, '5.,6.,7.'),
      wall(13, 110),
      placement(100, '100.,20.,30.') + placement(130, '100.,20.,30.'),
      placement(110, '3.,200.,0.', '#130'),
    );
    const { batches, tiles, at, result } = await scan(file);
    assert.deepEqual(at(10), [100, 20, 30]);
    assert.deepEqual(at(11), [103, 220, 30]);
    assert.deepEqual(at(12), [5, 6, 7]);
    assert.deepEqual(at(13), [103, 220, 30]);
    assert.equal(tiles.length, 3);
    assert.equal(result.totalProducts, 4);
    assert.deepEqual(result.boundsMinYup, [3.5, 5.5, -221.5]);
    assert.deepEqual(result.boundsMaxYup, [104.5, 31.5, -4.5]);
    assert.deepEqual(batches[0], [12], 'the product with a known position does not wait for the others');
  });

  it('finds the points and directions that all placements share at the start of the file as Revit writes them', async () => {
    const shared = '#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCDIRECTION((0.,0.,1.));\n#3=IFCDIRECTION((0.,1.,0.));\n';
    // So many points and directions that the scanner drops those from before.
    const many = Array.from({ length: 80_000 }, (_, i) => i % 4 ? `#${2_000_000 + i}=IFCCARTESIANPOINT((1.,2.,3.));\n` : `#${2_000_000 + i}=IFCDIRECTION((1.,0.,0.));\n`).join('');
    // The parent turns by 90 degrees: x of the child points to y.
    const turned = '#50=IFCLOCALPLACEMENT($,#51);\n#51=IFCAXIS2PLACEMENT3D(#52,#2,#3);\n#52=IFCCARTESIANPOINT((1000.,0.,0.));\n';
    const near = '#60=IFCLOCALPLACEMENT(#50,#61);\n#61=IFCAXIS2PLACEMENT3D(#62,#2,#3);\n#62=IFCCARTESIANPOINT((40.,0.,2.));\n';
    const origin = '#70=IFCLOCALPLACEMENT($,#71);\n#71=IFCAXIS2PLACEMENT3D(#1,$,$);\n';
    const file = fileOf(shared, many, turned + near + wall(80, 60) + origin + wall(81, 70), '', '');
    const { reads, metered } = meter(file);
    const { batches, at } = await scan(metered);
    assert.deepEqual(at(80), [1000, 40, 2]);
    assert.deepEqual(at(81), [0, 0, 0]);
    assert.deepEqual(batches[2]!.sort((a, b) => a - b), [80, 81], 'found with their window');
    assert.equal(reads.length, 5 + 1, 'only the shared records are read again');
  });

  it('goes on from the part of the way up that the scanner could follow', async () => {
    // The parent turns by 90 degrees: x of the child points to y.
    const parent = '#100=IFCLOCALPLACEMENT($,#101);\n#101=IFCAXIS2PLACEMENT3D(#102,#103,#104);\n#102=IFCCARTESIANPOINT((100.,20.,30.));\n' +
      '#103=IFCDIRECTION((0.,0.,1.));\n#104=IFCDIRECTION((0.,1.,0.));\n';
    const { at } = await scan(fileOf(placement(110, '7.,0.5,2.', '#100') + wall(10, 110), '', parent));
    assert.deepEqual(at(10), [99.5, 27, 32]);
  });

  const broken = {
    missing: wall(500, 7777),
    'missing further up': wall(500, 200) + placement(200, '900.,0.,0.', '#7777'),
    circular: wall(500, 200) + placement(200, '900.,0.,0.', '#210') + placement(210, '900.,0.,0.', '#200'),
    'its own parent': wall(500, 200) + placement(200, '900.,0.,0.', '#200'),
    'of another type': wall(500, 200) + "#200=IFCPERSON($,'#201',$,$,$,$,$,$);\n",
    damaged: wall(500, 200) + '#200=IFCLOCALPLACEMENT(#,;\n',
    'damaged point': wall(500, 200) + '#200=IFCLOCALPLACEMENT($,#201);\n#201=IFCAXIS2PLACEMENT3D(#202,$,$);\n#202=IFCCARTESIANPOINT(());\n',
  };
  for (const [name, text] of Object.entries(broken)) {
    it(`keeps a product whose placement is ${name}`, async () => {
      const { tile, at, result } = await scan(fileOf(wall(10, 100) + placement(100, '50.,0.,0.') + text, wall(11, 100)));
      assert.equal(result.totalProducts, 3);
      assert.deepEqual(at(10), [50, 0, 0]);
      assert.equal(tile(10).unplaced, undefined);
      assert.equal(tile(500).unplaced, true);
      assert.deepEqual([tile(500).min, tile(500).max], [result.boundsMinYup, result.boundsMaxYup]);
      assert.deepEqual(result.boundsMaxYup, [51.5, 1.5, 1.5], 'an unknown position does not move the model box');
    });
  }

  it('puts products without a position into common tiles', async () => {
    const walls = Array.from({ length: 1500 }, (_, i) => wall(10_000 + i, 50_000 + i)).join('');
    const { tiles, tile } = await scan(fileOf(walls, wall(10, 100) + placement(100, '50.,0.,0.')));
    const unplaced = tiles.filter(t => t.unplaced);
    assert.deepEqual(unplaced.map(t => t.productCount), [1024, 476]);
    assert.ok(unplaced.every(t => t.suppressHlod), 'no box is drawn for them');
    assert.equal(tiles.length, 3);
    assert.equal(tile(10).unplaced, undefined);
    assert.deepEqual(deserializeTilesMeta(serializeTilesMeta(tiles)), tiles);
  });

  it('reads nothing twice in a file that needs no lookup', async () => {
    const file = fileOf(placement(100, '50.,0.,0.') + wall(10, 100), wall(11, 100));
    const { reads, metered } = meter(file);
    await scan(metered);
    assert.deepEqual(reads, [0, WINDOW]);
  });

  it('stops reading at its limit and still hands out every product', async () => {
    const { EntityBlockIndex } = await import('./entity-block-index.js');
    const { LatePlacements } = await import('./unbounded-late-placements.js');
    const { UnboundedStreamScanner } = await import('@ifc-lite/wasm');
    const text = new TextEncoder().encode(placement(100, '50.,0.,0.'));
    for (const [limit, unresolved] of [[text.length, 0], [text.length - 1, 100]] as const) {
      const late = new LatePlacements(async (from, to) => text.subarray(from, to), limit), index = new EntityBlockIndex(64);
      const scanner = new UnboundedStreamScanner(true);
      const out = scanner.pushChunk(new TextEncoder().encode(wall(10, 100)), 0, 0);
      scanner.free();
      assert.equal((await late.take({ ...out, blockMinIds: new Uint32Array(), blockLens: new Uint32Array() }, new Uint8Array(), 0, index)).prodIds.length, 0);
      index.appendBatch(Uint32Array.of(100), Uint32Array.of(102), Uint32Array.of(0), Uint32Array.of(0), Uint32Array.of(text.length));
      index.finalize();
      const rest = [];
      for await (const products of late.rest(index)) rest.push(...products.prodIds, ...products.prodUnresolvedParent);
      assert.deepEqual(rest, [10, unresolved]);
    }
  });

  it('finds every record of a block and none that only looks like one', async () => {
    const { findInBlock } = await import('./unbounded-late-placements.js');
    const lines = Array.from({ length: 5000 }, (_, i) => `#${3 * i + 1} = IFCLABEL('${'x'.repeat(i % 97)};');`);
    lines[1234] = "#3703=IFCLABEL('\n#3704=IFCLABEL();');";
    const block = new TextEncoder().encode(lines.join('\n'));
    const text = new TextDecoder();
    for (let i = 0; i < lines.length; i++) {
      const found = findInBlock(block, 3 * i + 1);
      assert.equal(found && text.decode(found), lines[i]);
      assert.equal(findInBlock(block, 3 * i + 3), undefined);
    }
  });
});
