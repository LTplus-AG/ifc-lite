/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it, mock } from 'node:test';
import type { UnboundedTileMeta } from './tile-codec.js';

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
  const suffix = "');\n";
  const line = (id: number, length: number) => `#${id}=IFCLABEL('`.padEnd(length - suffix.length, 'x') + suffix;
  const parts = windows.map((text, i) => {
    const all = (i ? '' : header) + text;
    if (i === windows.length - 1) return all + end;
    const rest = WINDOW - all.length, n = Math.floor(rest / 1000), first = 1_000_000 + 10_000 * i;
    const part = all + Array.from({ length: n }, (_, k) => line(first + k, k ? 1000 : rest - 1000 * (n - 1))).join('');
    assert.equal(part.length, WINDOW, 'each padded ASCII section must fill exactly one scan window');
    return part;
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

  /** `batches` holds the products of each batch, `at` the middle of the tile of a product, IFC axes, `lost` those without a position. */
  async function scan(file: Pick<File, 'size' | 'slice'>, maxBlocks?: number, scanFrame = frame) {
    const { scanFile } = await load();
    const { SpatialTileBinner } = await import('./unbounded-tile-binning.js');
    const original = SpatialTileBinner.prototype.assignBatch;
    const lost = new Set<number>(), spy = mock.method(SpatialTileBinner.prototype, 'assignBatch', function (this: InstanceType<typeof SpatialTileBinner>, args: Parameters<typeof SpatialTileBinner.prototype.assignBatch>[0]) {
      args.prodIds.forEach((id, i) => { if (args.prodUnresolvedParent[i]) lost.add(id); });
      return original.call(this, args);
    });
    const batches: number[][] = [], tileOf = new Map<number, number>();
    const steps = scanFile(file, scanFrame, maxBlocks);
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
    spy.mock.restore();
    const { tiles } = step.value;
    const tile = (id: number): UnboundedTileMeta => tiles[tileOf.get(id)! - 1]!;
    const at = (id: number) => {
      const { min, max } = tile(id);
      const [x, y, z] = [0, 1, 2].map(axis => (min[axis]! + max[axis]!) / 2);
      return [x, 0 - z!, y];
    };
    return { batches, tiles, tile, at, lost, result: step.value };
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

  // The rotations cancel. Reboxing after the first rotation would enlarge the
  // extents, and replaying only the child translation would turn the triangle.
  const childPlacement = '#1=IFCCARTESIANPOINT((5.,0.,2.));#2=IFCAXIS2PLACEMENT3D(#1,#4,#5);#3=IFCLOCALPLACEMENT(#100,#2);'
    + '#4=IFCDIRECTION((0.,0.,1.));#5=IFCDIRECTION((3.,4.,0.));#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);';
  const face = '#10=IFCCARTESIANPOINTLIST3D(((107.,18.,3.),(120.,12.,7.),(100.,10.,1.)));#11=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),$);'
    + "#12=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#11));#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));"
    + '#14=IFCWALL($,$,$,$,$,#3,#13,$);';
  const child = childPlacement + face;
  const lateParent = '#100=IFCLOCALPLACEMENT($,#101);#101=IFCAXIS2PLACEMENT3D(#102,#103,#104);'
    + '#102=IFCCARTESIANPOINT((100.,20.,30.));#103=IFCDIRECTION((0.,0.,1.));';
  const direction = '#104=IFCDIRECTION((3.,-4.,0.));';
  const expected = [[203, 33, -34], [223, 39, -26]];

  it('frames a displaced face set on opening and Home even when its rotated parent arrives late (#14545)', async () => {
    const { scoutFile } = await load();
    const parent = lateParent + direction;
    // Evict #104 before the second push. take() must recover it with the
    // product window, whereas a later parent requires rest() after the scan.
    const directions = Array.from({ length: 8_200 }, (_, i) => '#' + (200 + i) + '=IFCDIRECTION((1.,0.,0.));').join('');
    for (const [file, batch] of [
      [fileOf(child + parent), 0],
      [fileOf(child, parent), 2],
      [fileOf(direction + directions, child + lateParent), 1],
    ] as const) {
      const scout = await scoutFile(file);
      assert.deepEqual([scout.window0BoundsMin, scout.window0BoundsMax], expected);
      assert.deepEqual([...scout.firstProductIds], [14]);
      const { metered, reads } = meter(file);
      const { batches, tile, result } = await scan(metered);
      // It is drawn far from its placement, so it is assigned once, after the scan, with its neighbours.
      assert.deepEqual(batches.flat(), [14]);
      if (batch === 1) assert.ok(reads.length > 2, 'the earlier direction was recovered by a lookup');
      assert.deepEqual([result.boundsMinYup, result.boundsMaxYup], expected);
      assert.deepEqual([tile(14).min, tile(14).max], expected);
      assert.equal(tile(14).suppressHlod, true);
    }
  });

  it('frames both distant face sets of one Body on open and Home in either order (#14545)', async () => {
    const { scoutFile } = await load();
    const sets = '#10=IFCCARTESIANPOINTLIST3D(((2000.,1.,2.),(2010.,9.,1.),(2003.,3.,8.)));'
      + '#11=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),$);'
      + '#30=IFCCARTESIANPOINTLIST3D(((5000.,-4.,0.),(5007.,6.,10.),(4997.,2.,-2.)));'
      + '#31=IFCTRIANGULATEDFACESET(#30,$,.F.,((1,2,3)),$);';
    // The two rotations cancel, leaving a translation of (103, 16, 32) in IFC axes.
    const bounds = [[2103, 30, -25], [5110, 42, -12]];
    const parent = lateParent + direction;
    for (const items of ['#11,#31', '#31,#11']) {
      const product = childPlacement + sets
        + `#12=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(${items}));`
        + '#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));#14=IFCWALL($,$,$,$,$,#3,#13,$);';
      for (const file of [fileOf(product + parent), fileOf(product, parent)]) {
        const scout = await scoutFile(file);
        assert.deepEqual([scout.window0BoundsMin, scout.window0BoundsMax], bounds, items);
        const { batches, result, tile } = await scan(file);
        assert.deepEqual(batches.flat(), [14]);
        assert.deepEqual([result.boundsMinYup, result.boundsMaxYup], bounds, items);
        assert.deepEqual([tile(14).min, tile(14).max], bounds, items);
      }
    }
  });

  it('preserves face bounds when both placement levels follow the product in separate windows (#14545)', async () => {
    // Neither placement is present when the face is scanned. The scout sees
    // the child, but only the full scan can compose both rotations.
    const { scoutFile } = await load();
    const file = fileOf(face, childPlacement, lateParent + direction);
    const scout = await scoutFile(file);
    assert.deepEqual([...scout.firstProductIds], [14]);
    assert.deepEqual([scout.window0BoundsMin, scout.window0BoundsMax], [[-50, -50, -50], [50, 50, 50]]);

    const { batches, lost, result, tile } = await scan(file, undefined, scout);
    assert.deepEqual(batches.slice(0, 2).flat(), [], 'the product waits for the complete placement chain');
    assert.deepEqual(batches.flat(), [14]);
    assert.equal(lost.has(14), false);
    assert.deepEqual([tile(14).min, tile(14).max], expected);
    assert.deepEqual([result.boundsMinYup, result.boundsMaxYup], expected);
    assert.equal(tile(14).suppressHlod, true);
  });

  it('keeps sparse face bounds with their product when late parents are looked up out of order (#14545)', async () => {
    // The first product has no list and lies inside the triangle bounds.
    // Parent #100 sorts before #300 but its product must still be emitted second.
    const file = fileOf(wall(200, 300), child, lateParent + direction + placement(300, '210.,30.,35.'));
    const { batches, result, tile } = await scan(file);
    assert.deepEqual(batches.flat(), [200, 14]);
    assert.equal(tile(14).suppressHlod, true);
    assert.deepEqual(result.boundsMinYup, [203, 33, -34]);
    assert.deepEqual(result.boundsMaxYup, [223, 39, -26]);
  });

  it('never frames local coordinates when the rotated parent stays unknown (#14545)', async () => {
    const { scoutFile } = await load();
    const file = fileOf(child, lateParent);
    const scout = await scoutFile(file);
    const { lost, tile, result } = await scan(file);
    const fallback = [[-50, -50, -50], [50, 50, 50]];
    assert.deepEqual([...lost], [14]);
    assert.equal(tile(14).unplaced, true);
    assert.deepEqual([scout.window0BoundsMin, scout.window0BoundsMax], fallback);
    assert.deepEqual([result.boundsMinYup, result.boundsMaxYup], fallback);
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
      const { tile, at, lost, result } = await scan(fileOf(wall(10, 100) + placement(100, '50.,0.,0.') + text, wall(11, 100)));
      assert.equal(result.totalProducts, 3);
      assert.deepEqual(at(10), [50, 0, 0]);
      assert.deepEqual([...lost], [500]);
      assert.equal(tile(500).productCount, 1, 'it has a tile of its own');
    });
  }

  it('reads nothing twice in a file that needs no lookup', async () => {
    const file = fileOf(placement(100, '50.,0.,0.') + wall(10, 100), wall(11, 100));
    const { reads, metered } = meter(file);
    await scan(metered);
    assert.deepEqual(reads, [0, WINDOW]);
  });

  it('marks placement $ as unplaced without extra reads and keeps real origin placements (#14994)', async () => {
    const noPlaceWall = (id: number) => `#${id}=IFCWALL($,$,'NoPlace ${id}',$,$,$,#9999,$);\n`;
    const mixed = fileOf(
      noPlaceWall(10) + wall(11, 100) + placement(120, '0.,0.,0.') + wall(12, 120),
      placement(100, '50.,0.,0.'),
    );
    const { tile, at, lost, result } = await scan(mixed);
    assert.equal(result.totalProducts, 3, 'absent-placement wall must not be dropped beside a waiting wall');
    assert.deepEqual([...lost], [10]);
    assert.equal(tile(10).unplaced, true);
    assert.equal(tile(12).unplaced, undefined);
    assert.deepEqual(at(12), [0, 0, 0], 'real placement at the origin keeps its position');
    assert.deepEqual(at(11), [50, 0, 0]);

    const many = Array.from({ length: 200 }, (_, i) => noPlaceWall(1000 + i)).join('');
    const { reads, metered } = meter(fileOf(many, noPlaceWall(2000)));
    const scanned = await scan(metered);
    assert.equal(scanned.result.totalProducts, 201);
    assert.equal(scanned.lost.size, 201);
    assert.deepEqual(reads, [0, WINDOW], 'absent placements must trigger zero extra reads');
  });

  it('stops reading at its limit and still hands out every product', async () => {
    const { EntityBlockIndex } = await import('./entity-block-index.js');
    const { LatePlacements } = await import('./unbounded-late-placements.js');
    const { UnboundedStreamScanner } = await import('@ifc-lite/wasm');
    const text = new TextEncoder().encode(placement(100, '50.,0.,0.'));
    for (const [limit, unresolved] of [[text.length, 0], [text.length - 1, 100]] as const) {
      const late = new LatePlacements(async (from, to) => text.subarray(from, to), { read: limit, records: 2 ** 20, shared: 2 ** 20 }), index = new EntityBlockIndex(64);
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

  // Text that looks like a record, in a string or in a comment. `it's` holds a quote that opens nothing.
  const inText: Record<string, (text: string) => string> = {
    'a string, at the start of a line': text => `IFCLABEL('see\n${text}\n');\n`,
    'a string, behind a semicolon': text => `IFCLABEL('see;${text}');\n`,
    'a string with doubled apostrophes and /*': text => `IFCLABEL('it''s /* ''\n${text}''');\n`,
    'a comment, at the start of a line': text => `IFCLABEL('a');\n/* it's\n${text}\n*/\n`,
    'a comment, behind a semicolon': text => `IFCLABEL('a');\n/* see;${text} */\n`,
    'a comment inside a record': text => `IFCLABEL(/* it's\n${text}\n*/'a');\n`,
  };
  const point = (id: number, xyz: string) => `#${id}=IFCCARTESIANPOINT((${xyz}));`;
  const labels = (first: number, n: number) => Array.from({ length: n }, (_, i) => `#${first + i}=IFCLABEL('${'x'.repeat(80)}');\n`).join('');

  for (const [name, hide] of Object.entries(inText)) {
    it(`takes no position from ${name}`, async () => {
      const walls: string[] = [], blocks: string[] = [], known: number[] = [], unknown: number[] = [];
      let id = 900_000;
      // Ids that go down put each of these into a block of its own. Text and block of many lengths, since a search can pass the text by chance.
      const add = (length: number, text: (first: number) => string, real: boolean, around = 0) => {
        id -= 5000;
        const wallId = id / 5000;
        walls.push(wall(wallId, id + 1001));
        (real ? known : unknown).push(wallId);
        blocks.push(`#${id}=IFCLABEL('${'p'.repeat(length)}');\n` + labels(id + 1, around) +
          `#${id + 1001}=IFCLOCALPLACEMENT($,#${id + 1002});\n#${id + 1002}=IFCAXIS2PLACEMENT3D(#${id + 1009},$,$);\n#${id + 1003}=` + hide(text(id)) +
          (real ? point(id + 1009, '500.,600.,7.') + '\n' : '') + `#${id + 1010}=IFCLABEL('z');\n` + labels(id + 1011, around));
      };
      const wanted = (first: number) => point(first + 1009, '1.,2.,3.'), higher = (first: number) => point(first + 4000, '1.,2.,3.');
      for (let length = 0; length < 320; length += 8) add(length, wanted, true);
      for (let length = 0; length < 320; length += 40) {
        add(length, higher, true);
        add(length, wanted, true, 900);
        add(length, higher, true, 900);
        add(length, wanted, false);
        add(length, wanted, false, 900);
      }
      const { at, lost } = await scan(fileOf(walls.join(''), blocks.join('')));
      const placeOf = (wallId: number) => lost.has(wallId) ? 'unknown' : at(wallId).join();
      assert.deepEqual(known.map(placeOf), known.map(() => '500,600,7'));
      assert.deepEqual(unknown.map(placeOf), unknown.map(() => 'unknown'), 'a record that only the text holds is missing');
    });

    it(`takes no position from ${name} when a read window ends in it`, async () => {
      const text = `#200=IFCLOCALPLACEMENT($,#201);\n#201=IFCAXIS2PLACEMENT3D(#209,$,$);\n#202=` + hide('CUT' + point(209, '1.,2.,3.'));
      const cut = text.indexOf('CUT'), before = text.slice(0, cut), behind = text.slice(cut + 3);
      const first = header + wall(10, 200) + wall(11, 300);
      const start = first + `#100=IFCLABEL('${'x'.repeat(WINDOW - first.length - before.length - 19)}');\n` + before;
      assert.equal(start.length, WINDOW);
      const real = point(209, '500.,600.,7.') + '\n', far = placement(300, '5.,6.,7.');
      // The block goes on in the second window, and is closed there or not.
      for (const more of ['', labels(400, 5000)]) {
        const { at } = await scan(new File([start, behind, real, far, more, wall(20_000, 200), end], 'cut.ifc'));
        for (const id of [10, 20_000]) assert.deepEqual(at(id), [500, 600, 7]);
        assert.deepEqual(at(11), [5, 6, 7]);
      }
    });
  }

  it('gives a product whose record is missing no position of another product', async () => {
    const near = placement(200, '40.,50.,60.', '#300') + wall(100, 200) + placement(210, '7.,8.,9.', '#400') + wall(110, 210);
    // Both go on in a later window. Wall 110 misses a record there, of any id that the lookup could use for lines of its own.
    for (let missing = 1; missing < 12; missing++) {
      for (const broken of [placement(400, '2.,2.,2.', `#${missing}`), `#400=IFCLOCALPLACEMENT($,#401);\n#401=IFCAXIS2PLACEMENT3D(#${missing},$,$);\n`]) {
        const { at, lost } = await scan(fileOf(near, placement(300, '1.,1.,1.') + broken));
        assert.deepEqual(at(100), [41, 51, 61]);
        assert.deepEqual([...lost], [110], `#${missing} is missing`);
      }
    }
  });

  describe('when two records have the same number', () => {
    const first = point(209, '500.,600.,7.') + '\n', last = point(209, '1.,2.,3.') + '\n', other = "#209=IFCPERSON($,'#1',$,$,$,$,$,$);\n";
    const axis = '#200=IFCLOCALPLACEMENT($,#201);\n#201=IFCAXIS2PLACEMENT3D(#209,$,$);\n';
    // An id that goes down closes a block. The index lists the block that begins with the higher id first.
    const blocks = (a: string, b: string) => `#150=IFCLABEL('a');\n${a}#151=IFCLABEL('b');\n${b}#152=IFCLABEL('c');\n`;
    // So many points that the scanner drops those from before.
    const many = Array.from({ length: 80_000 }, (_, i) => `#${2_000_000 + i}=IFCCARTESIANPOINT((1.,2.,3.));\n`).join('');
    const axes = Array.from({ length: 20_000 }, (_, i) => `#${3_000_000 + i}=IFCAXIS2PLACEMENT3D(#1,$,$);\n`).join('');
    // Again with an index that is full, so that blocks are joined whose ids go down (#14661).
    const jumps = Array.from({ length: 900 }, (_, i) => `#${900_000 - i}=IFCLABEL($);\n`).join('');
    async function check(windows: string[], limit?: number) {
      const found = await scan(fileOf(...windows.map(text => (limit ? jumps : '') + text)), limit);
      if (limit) assert.ok(found.result.blocks.count <= limit, `${found.result.blocks.count} blocks`);
      return found;
    }
    const files: Record<string, (a: string, b: string) => string[]> = {
      'read again for one window': (a, b) => [blocks(a, b), many, axis + wall(10, 200)],
      'read at the end': (a, b) => [wall(10, 200), axis, blocks(a, b)],
      'read at the end, far from each other': (a, b) => [wall(10, 200), axis, blocks(a, ''), blocks('', b)],
    };
    for (const [name, windows] of Object.entries(files)) for (const limit of [undefined, 600]) {
      it(`takes the first in the file, ${name}${limit ? ', in joined blocks' : ''}`, async () => {
        for (const b of [last, other]) assert.deepEqual((await check(windows(first, b), limit)).at(10), [500, 600, 7]);
        assert.deepEqual([...(await check(windows(other, last), limit)).lost], [10], 'the first is no point');
      });
    }

    // Records that a later one follows, so that their block is closed.
    const low = (text: string) => `#150=IFCLABEL('a');\n${text}#151=IFCLABEL('b');\n`;
    const empty = (n: number) => Array.from({ length: n }, () => '');
    const spread: Record<string, (a: string, b: string) => string[]> = {
      'in an earlier window than the axis, the second next to it': (a, b) => [wall(10, 200) + low(a), axis + b],
      'in an earlier window than the axis, the second behind it in the open block': (a, b) => [wall(10, 200) + low(a), axis, wall(11, 200) + '#152=IFCLABEL(\'c\');\n' + b],
      // The scanner has dropped the axis when it comes to the wall, and says that the wall misses #200.
      'long before the axis, the second in the window of the wall': (a, b) => [low(a) + many, axis + axes, b + wall(10, 200)],
      'behind the axis and an earlier lookup, the second in the open block': (a, b) => [
        point(309, '1.,1.,1.') + many, axis + '#300=IFCLOCALPLACEMENT($,#301);\n#301=IFCAXIS2PLACEMENT3D(#309,$,$);\n' + axes, ...empty(4), wall(12, 300), low(a) + many, wall(10, 200) + b,
      ],
      'in a block that is read for another record of the axis': (a, b) => [wall(10, 200), low(a), '#150=IFCLABEL(\'d\');\n' + axis + b + '#152=IFCLABEL(\'e\');\n'],
    };
    for (const [name, windows] of Object.entries(spread)) for (const limit of [undefined, 600]) {
      it(`takes the first in the file, ${name}${limit ? ', in joined blocks' : ''}`, async () => {
        for (const b of [last, other]) {
          const { at, lost } = await check(windows(first, b), limit);
          assert.deepEqual([at(10), [...lost]], [[500, 600, 7], []]);
        }
        assert.ok((await check(windows(other, last), limit)).lost.has(10), 'the first is no point');
      });
    }

    it('takes none behind a block that is too long to read', async () => {
      const long = `#150=IFCLABEL('a');\n#209=IFCLABEL('${'x'.repeat(2 * 1024 * 1024)}');\n#151=IFCLABEL('b');\n`;
      assert.deepEqual([...(await scan(fileOf(wall(10, 200) + long, axis + last))).lost], [10]);
    });
  });

  describe('when two products have the same number during the tentative scan (#14796, #14979)', () => {
    const near = placement(200, '0.,0.,0.'), far = placement(300, '100.,0.,0.');
    // The first has to wait for its placement, the second has one at once.
    const files: Record<string, string[]> = {
      'in one window': [near + far + wall(10, 200) + wall(10, 300) + wall(11, 300)],
      'in two windows': [near + far + wall(10, 200) + wall(11, 300), wall(10, 300)],
      'when the first waits for its placement': [far + wall(10, 200) + wall(10, 300) + wall(11, 300), near],
      'when only the second has a placement': [far + wall(10, 9000) + wall(10, 300) + wall(11, 300)],
    };
    for (const [name, windows] of Object.entries(files)) {
      it(`assigns only the first in the file, ${name}`, async () => {
        const { at, lost, batches, result } = await scan(fileOf(...windows));
        assert.deepEqual(batches.flat().sort(), [10, 11]);
        if (name.includes('only')) assert.deepEqual([...lost], [10]);
        else assert.deepEqual(at(10), [0, 0, 0]);
        assert.deepEqual([at(11), result.totalProducts], [[100, 0, 0], 2]);
      });
    }
  });

  it('finds placements in joined blocks whose ids go down (#14661)', async () => {
    const placed = new Map([100, 200, 300].flatMap(id => placement(id, `${id}.,0.,5.`).trim().split('\n').map((line, i) => [id + i, line] as const)));
    const down = (first: number, n: number) => Array.from({ length: n }, (_, i) => (placed.get(first - i) ?? `#${first - i}=IFCLABEL($);`) + '\n').join('');
    const file = fileOf(wall(10, 100) + wall(11, 200) + wall(12, 300), down(1000, 980) + down(900_000, 900));
    const { at, lost, result } = await scan(file, 600);
    assert.ok(result.blocks.count <= 600, `${result.blocks.count} blocks`);
    assert.deepEqual([...lost], []);
    assert.deepEqual([10, 11, 12].map(at), [[100, 0, 5], [200, 0, 5], [300, 0, 5]]);
  });

  it('hands out the products that stay without a position in the order of the file', async () => {
    // Equally ranked tiles go by their number. Main gives it in the order of the file.
    const ids = Array.from({ length: 97 }, (_, i) => 10 + i), found = (id: number) => id % 10 === 3;
    const { tile, lost } = await scan(fileOf(ids.map(id => wall(id, 9000 - 10 * id)).join(''), ids.filter(found).map(id => placement(9000 - 10 * id, '900.,0.,0.')).join('')));
    const left = ids.filter(id => !found(id));
    assert.deepEqual([...lost], left);
    const numbers = left.map(id => tile(id).tileId);
    assert.deepEqual(numbers, [...numbers].sort((a, b) => a - b));
  });

  it('asks for a limited number of records at once, however many blocks can hold them', async () => {
    const { MAX_ASKED, reads } = await import('./late-placement-blocks.js');
    const ids = 100_000, blocks = Array.from({ length: 192 }, (_, i) => ({ start: i * 1000, byteLength: 1000 }));
    const asked = new Uint8Array(ids);
    let looked = 0, before = 0, most = 0;
    for (const read of reads(Array.from({ length: ids }, (_, i) => i).values(), () => { looked++; return blocks; })) {
      // What was looked up since the last read is held together.
      if (looked > before) most = Math.max(most, (looked - before) * blocks.length);
      before = looked;
      for (const id of read.ids) asked[id] = 1;
    }
    assert.ok(most <= MAX_ASKED + blocks.length, `${most} at once`);
    assert.equal(asked.indexOf(0), -1, 'and yet for all');
  });

  it('limits the memory for one lookup, whatever blanks the records hold', async () => {
    const { LatePlacements } = await import('./unbounded-late-placements.js');
    const n = 40, blanks = ' '.repeat(10_000), some = Array.from({ length: n }, (_, i) => i);
    const text = some.map(i => placement(100 + 3 * i, `${i}.,0.,0.`).replaceAll('=', '=' + blanks)).join('');
    const { EntityBlockIndex } = await import('./entity-block-index.js');
    const { UnboundedStreamScanner } = await import('@ifc-lite/wasm');
    await load();
    const run = async (records: number) => {
      const source = new TextEncoder().encode(some.map(i => wall(10_000 + i, 100 + 3 * i)).join('')), bytes = new TextEncoder().encode(text);
      const scanner = new UnboundedStreamScanner(true), index = new EntityBlockIndex(64);
      const out = scanner.pushChunk(source, 0, 0), found = scanner.pushChunk(bytes, source.length, 0), closed = scanner.finish();
      scanner.free();
      const whole = new Uint8Array(source.length + bytes.length);
      whole.set(source);
      whole.set(bytes, source.length);
      const late = new LatePlacements(async (from, to) => whole.subarray(from, to), { read: 2 ** 30, records, shared: 2 ** 20 });
      const none = new Uint32Array(), sizes: number[] = [], push = UnboundedStreamScanner.prototype.pushChunk;
      await late.take({ ...out, blockMinIds: none, blockMaxIds: none, blockStartLo: none, blockStartHi: none, blockLens: none }, source, 0, index);
      for (const { blockMinIds, blockMaxIds, blockStartLo, blockStartHi, blockLens } of [found, closed]) index.appendBatch(blockMinIds, blockMaxIds, blockStartLo, blockStartHi, blockLens);
      index.finalize();
      const spy = mock.method(UnboundedStreamScanner.prototype, 'pushChunk', function (this: InstanceType<typeof UnboundedStreamScanner>, input: Uint8Array, lo: number, hi: number) {
        sizes.push(input.length);
        return push.call(this, input, lo, hi);
      });
      let lost = 0, products = 0;
      for await (const batch of late.rest(index)) { products += batch.prodIds.length; lost += batch.prodUnresolvedParent.filter(Boolean).length; }
      spy.mock.restore();
      return { lost, products, copied: Math.max(0, ...sizes) };
    };
    assert.deepEqual((({ lost, products }) => [lost, products])(await run(2 * text.length)), [0, n]);
    const { lost, products, copied } = await run(500_000);
    assert.equal(products, n);
    assert.ok(lost > 0 && copied < 520_000, `${lost} lost, ${copied} bytes copied`);
    assert.ok((await run(text.length + 3 * n * 200)).lost > 0, 'the ids that a record names count too');
  });

  it('draws the object where its tile stands, not where the text says', async () => {
    const shape = '#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,2.);\n#21=IFCEXTRUDEDAREASOLID(#20,$,#22,2.);\n#22=IFCDIRECTION((0.,0.,1.));\n' +
      "#23=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#21));\n#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));\n";
    const axis = '#200=IFCLOCALPLACEMENT($,#201);\n#201=IFCAXIS2PLACEMENT3D(#209,$,$);\n#202=';
    const real = point(209, '500.,600.,7.') + '\n', wrong = point(209, '1.,2.,3.');
    // The last one holds #209 twice, in two blocks.
    const placements = [...Object.values(inText).map(hide => axis + hide(wrong) + real), "#150=IFCLABEL('a');\n" + real + axis + "IFCLABEL('b');\n" + wrong];
    for (const text of placements) {
      const file = fileOf(shape + "#10=IFCWALL($,$,'Wall',$,$,#200,#24,$);\n", text);
      const { tile, result } = await scan(file);
      const { EntityBlockIndex } = await import('./entity-block-index.js');
      const { meshSparseTile } = await import('./unbounded-sparse-tile.js');
      const { scoutLookup } = await import('./sparse-tile-closure.js');
      const none = new Uint32Array(), { min, max, tileId } = tile(10);
      const sides = { voidKeys: none, voidVals: none, styleKeys: none, styleVals: none, matKeys: none, matVals: none, typeKeys: none, typeVals: none };
      const originYup = [0, 1, 2].map(axis => (min[axis]! + max[axis]!) / 2) as [number, number, number];
      const mesh = await meshSparseTile(
        { file, index: EntityBlockIndex.fromSerialized(result.blocks), lookup: scoutLookup(sides) },
        { ...frame, preamble: new TextEncoder().encode(header), planeAngleToRadians: 1, repMapIds: none },
        { tileId, productIds: Uint32Array.of(10), originYup },
      );
      assert.deepEqual([mesh.missingProducts.length, mesh.failedProducts.length], [0, 0]);
      const drawn = [0, 1, 2].map(axis => (mesh.tile.boundsMin[axis]! + mesh.tile.boundsMax[axis]!) / 2);
      assert.deepEqual(drawn, [500, 8, -600], 'the middle of the wall, 2 m high');
      assert.deepEqual(originYup, [500, 7, -600]);
    }
  });

  it('gets blocks from the scanner that begin and end at a record, never inside a text', async () => {
    const { UnboundedStreamScanner } = await import('@ifc-lite/wasm');
    await load();
    const blocksOf = (text: string, size: number) => {
      const scanner = new UnboundedStreamScanner(true), bytes = new TextEncoder().encode(text), blocks: string[] = [];
      const push = (out: { blockStartLo: Uint32Array; blockLens: Uint32Array }) =>
        out.blockStartLo.forEach((start, i) => blocks.push(text.slice(start, start + out.blockLens[i]!)));
      for (let at = 0; at < bytes.length; at += size) push(scanner.pushChunk(bytes.subarray(at, at + size), at, 0));
      push(scanner.finish());
      scanner.free();
      return blocks;
    };
    const BLOCK = 256 * 1024;
    for (const hide of Object.values(inText)) {
      const holder = '#5000=' + hide(point(4999, '1.,2.,3.')), record = holder.startsWith("#5000=IFCLABEL('a');") ? "#5000=IFCLABEL('a');" : holder.trimEnd();
      const later = "#6000=IFCLABEL('z');";
      // An id that goes down closes a block, here with any cut through the text.
      for (let size = 1; size < holder.length; size++) assert.deepEqual(blocksOf(later + holder + point(8, '0.,0.,0.'), size), [later, record, point(8, '0.,0.,0.')]);
      // A block that is full closes too. The text begins before its 256 KiB are full and ends behind.
      for (let left = 1; left < record.length; left += 5) {
        const first = `#1=IFCLABEL('${'x'.repeat(BLOCK - left - 16)}');`;
        const blocks = blocksOf(first + holder + later, 100_000);
        assert.deepEqual([blocks.length, blocks[0]!.length, blocks[1]], [2, BLOCK - left + record.length, later]);
        assert.ok(blocks[0]!.endsWith(record));
      }
    }
  });

  it('finds the records of a block that the scanner finds, whatever the text', async () => {
    const { scanStepRecordsBytes } = await import('./step-record-decode.js');
    const { UnboundedStreamScanner } = await import('@ifc-lite/wasm');
    await load();
    const inside = ['x', ' ', ';', '\n', ',', '(', ')', '=', '/*', '*/', '\\', '#ID=IFCDIRECTION((1.,0.));', '\n#ID=IFCDIRECTION((1.,0.));', '\n#ID /* c */ =IFCX('];
    let seed = 14689, found = 0;
    const next = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
    for (let round = 0; round < 20_000; round++) {
      // Ids that go down: the scanner reports each record as a block of its own.
      let id = 1000, text = '#1000=IFCLABEL($);';
      const some = (extra: string[]) => Array.from({ length: next(5) }, () => { const all = [...inside, ...extra]; return all[next(all.length)]!; }).join('');
      // Every other round has apostrophes that are not doubled. There the scanner still sees where a section ends and passes over a lone `/`, the reader does not.
      const string = () => `'${some(["''", "\\S\\'", ...(round % 2 ? ["'"] : ['/', 'ENDSEC;', 'DATA;'])])}'`, comment = () => `/*${some(["'", "''"]).replaceAll('*/', '')}*/`;
      const gap = () => ['', '', ' ', '\n', '\r\n', comment()][next(6)]!;
      for (let n = next(8); n >= 0; n--) {
        text += [
          () => `#ID${gap()}=${gap()}IFCLABEL${gap()}(${gap()}${string()}${gap()},$,${string()}${gap()})${gap()};`,
          () => '#ID=IFCDIRECTION((1.,0.));', () => '#0=IFCX();', () => '#4294967297=IFCX();', () => '\n#99999999999=IFCX();',
          () => round % 2 ? '' : `ENDSEC;${gap()}DATA;`, () => round % 2 ? '' : `ENDSEC;${gap()}DATA('x',(''));`, comment, gap, () => '#ID=IFCDIRECTION((1.,0.));' + (round % 2 ? "'" : ''),
        ][next(10)]!();
      }
      text = text.replace(/#ID/g, () => '#' + --id);
      const bytes = new TextEncoder().encode(text), scanner = new UnboundedStreamScanner(true);
      const out = [scanner.pushChunk(bytes, 0, 0), scanner.finish()];
      scanner.free();
      const wanted = out.flatMap(({ blockMinIds, blockStartLo, blockLens }) => Array.from(blockMinIds, (blockId, i) =>
        [blockId, text.slice(blockStartLo[i], blockStartLo[i]! + blockLens[i]!)] as const));
      const mine: Array<readonly [number, string]> = [];
      scanStepRecordsBytes(bytes, {
        initialInData: true,
        onSpan(recordId, start, stop) { if (recordId < 2 ** 32) mine.push([recordId, text.slice(start, stop)]); return false; },
      });
      assert.deepEqual(mine, wanted, JSON.stringify(text));
      found += mine.length;
    }
    assert.ok(found > 20_000);
  });

  it('finds the same records whatever the order they are asked for in', async () => {
    const { BlockRecords } = await import('./late-placement-blocks.js');
    const { scanStepRecordsBytes } = await import('./step-record-decode.js');
    let seed = 7, found = 0;
    const next = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
    for (let round = 0; round < 20_000; round++) {
      let id = 0, text = '';
      for (let n = next(12); n >= 0; n--) {
        const fake = `#${id + next(6)}=IFCDIRECTION((1.,0.));`;
        text += [
          () => `#${id += 1 + next(3)}=IFCLABEL('${['a', "''", '\n' + fake, ';' + fake][next(4)]}');`,
          () => `#${id += 1 + next(3)}=IFCLABEL($)${["", "'"][next(2)]};`, () => `/*\n${fake}*/`, () => '\r\n',
          () => '#4294967297=IFCX();', () => `#${Math.max(1, id)}=IFCX('twice');`, () => 'ENDSEC;DATA;', () => `/*'*/`,
        ][next(8)]!();
      }
      // The scanner closes a block where the ids go down. One that was joined from several goes on.
      const joined = round % 2 === 1;
      if (joined) text += text.replaceAll('IFCLABEL', 'IFCTWICE') + `#${1 + next(id + 2)}=IFCX('down');`;
      let last = 0, cut = text.length;
      scanStepRecordsBytes(new TextEncoder().encode(text), {
        initialInData: true,
        onSpan(recordId, start) { if (recordId >= 2 ** 32) return false; if (recordId < last && !joined) cut = start; last = recordId; return cut < text.length; },
      });
      text = text.slice(0, cut);
      const bytes = new TextEncoder().encode(text), wanted = new Map<number, string>();
      scanStepRecordsBytes(bytes, {
        initialInData: true,
        onSpan(recordId, start, stop) { if (!wanted.has(recordId)) wanted.set(recordId, text.slice(start, stop)); return false; },
      });
      const records = new BlockRecords(bytes, !joined);
      for (let k = 0; k < 3 * (id + 2); k++) {
        const asked = next(id + 3), record = records.get(asked);
        assert.equal(record && new TextDecoder().decode(record), wanted.get(asked), `#${asked} of ${JSON.stringify(text)}`);
        if (record) found++;
      }
    }
    assert.ok(found > 20_000);
  });
});
