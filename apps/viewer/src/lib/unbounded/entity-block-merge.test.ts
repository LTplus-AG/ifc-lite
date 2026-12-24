/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { deserializeBlocksFromBuffer, EntityBlockIndex, serializeBlocksToBuffer } from './entity-block-index.js';
import type { SideData } from './sparse-tile-closure.js';
import { encodeTilePayload } from './tile-codec.js';

const KIB = 1024, WINDOW = 8 * KIB * KIB, FAR = 5_000_000;
const header = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;\n";
const end = 'ENDSEC;END-ISO-10303-21;\n';
const frame = { rtcZup: [0, 0, 0] as [number, number, number], needsShift: false, lengthScale: 1 };
const wasmPath = new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
const skip = !existsSync(wasmPath) && 'Run pnpm build:wasm to exercise the scanner boundary';

/** Blocks of `length` bytes, one behind the other, each with one row of `ranges`. */
function indexOf(ranges: [number, number][], length: number, limit?: number): EntityBlockIndex {
  const index = new EntityBlockIndex(64, limit);
  index.appendBatch(
    Uint32Array.from(ranges, range => range[0]), Uint32Array.from(ranges, range => range[1]),
    Uint32Array.from(ranges, (_, i) => i * length % 2 ** 32), Uint32Array.from(ranges, (_, i) => Math.floor(i * length / 2 ** 32)),
    new Uint32Array(ranges.length).fill(length),
  );
  index.finalize();
  return index;
}

describe('a block index that is full (#14661)', () => {
  it('leaves the blocks alone while they fit, and joins them behind 4 GiB without losing a byte', () => {
    const count = 4096, length = 64, first = Math.ceil(2 ** 32 / length) - 1000;
    // Ids that go down by one with each block.
    const append = (limit: number) => {
      const index = new EntityBlockIndex(64, limit), at = Array.from({ length: count }, (_, i) => (first + i) * length);
      const ids = Uint32Array.from(at, (_, i) => count - i);
      index.appendBatch(ids, ids, Uint32Array.from(at, v => v % 2 ** 32), Uint32Array.from(at, v => Math.floor(v / 2 ** 32)), new Uint32Array(count).fill(length));
      index.finalize();
      return index;
    };
    assert.equal(append(count).blockCount, count);
    const joined = append(count - 1);
    assert.ok(joined.blockCount < count / 4, `${joined.blockCount} blocks`);
    for (let id = 1; id <= count; id++) {
      const spans = joined.findSpansForId(id), start = (first + count - id) * length;
      assert.equal(spans.length, 1);
      assert.ok(spans[0]!.start <= start && start + length <= spans[0]!.start + spans[0]!.byteLength, `#${id}`);
      assert.ok(spans[0]!.byteLength <= KIB);
    }
  });

  it('does not join blocks whose ids are far apart while others make room', () => {
    // Ids that go down from far, and from the middle of the file on from near.
    const ranges = Array.from({ length: 4096 }, (_, i): [number, number] => { const id = (i < 2050 ? FAR : 0) + 5000 - i; return [id, id]; });
    const index = indexOf(ranges, 64, 1024);
    assert.ok(index.blockCount <= 1024);
    for (const [id] of ranges) assert.equal(index.findSpansForId(id).length, 1, `#${id}`);
    assert.deepEqual(index.findSpansForId(FAR / 2), [], 'no block between the two');
  });

  it('says that the limit is reached when blocks of the full size do not fit', () => {
    const ranges = Array.from({ length: 300 }, (_, i): [number, number] => [10 * i + 1, 10 * i + 9]);
    assert.throws(() => indexOf(ranges, 256 * KIB, 256), /^RangeError: IFC block index budget exceeded$/);
    // The last place that joining can free is used. The two short blocks become one.
    const index8 = new EntityBlockIndex(64, 8), lengths = [...new Array<number>(6).fill(256 * KIB), 64, 64, 64];
    const ids = Uint32Array.from(lengths, (_, i) => i + 1), starts = Uint32Array.from(lengths, (_, i) => lengths.slice(0, i).reduce((a, b) => a + b, 0));
    index8.appendBatch(ids, ids, starts, new Uint32Array(9), Uint32Array.from(lengths));
    index8.finalize();
    assert.equal(index8.blockCount, 8);
    assert.deepEqual(index8.findSpansForId(8), [{ start: 6 * 256 * KIB, byteLength: 128 }]);
    // Unrelated ids are joined as well before that.
    const scattered = Array.from({ length: 4096 }, (_, i): [number, number] => [1 + i * 1_000_003 % 4_000_037, 1 + i * 1_000_003 % 4_000_037]);
    const index = indexOf(scattered, 64, 256);
    assert.ok(index.blockCount <= 256);
    for (const [i, [id]] of scattered.entries()) {
      assert.ok(index.findSpansForId(id).some(span => span.start <= 64 * i && 64 * i < span.start + span.byteLength), `#${id}`);
    }
  });
});

describe('files whose ids often jump back (#14661)', { skip }, () => {
  async function load() {
    const wasm = await import('@ifc-lite/wasm');
    wasm.initSync({ module: readFileSync(wasmPath) });
    return import('./unbounded-file-scan.js');
  }

  async function blocksOf(file: File, maxBlocks?: number) {
    const { scanFile } = await load();
    const scan = scanFile(file, frame, maxBlocks);
    let step = await scan.next();
    while (!step.done) step = await scan.next();
    // As they come back from the disk.
    const blocks = deserializeBlocksFromBuffer(serializeBlocksToBuffer(step.value.blocks));
    assert.ok(blocks);
    return { blocks, index: EntityBlockIndex.fromSerialized(blocks) };
  }

  const COUNT = 3000;
  const orders: Record<string, (i: number) => number> = {
    'ids that go down at every record': i => COUNT - i,
    'ids that jump back a little, as Archicad writes them': i => 3 * Math.floor(i / 3) + [2, 3, 1][i % 3]!,
    'near and far ids in turn': i => i % 2 ? FAR + i : COUNT - i,
    'numbers that come twice': i => 1 + (COUNT - i) % (COUNT / 2),
    'unrelated ids': i => 1 + i * 1_234_567 % 4_000_037,
  };
  for (const [name, idOf] of Object.entries(orders)) {
    it('finds each record as with an index of any size: ' + name, async () => {
      const { fetchStepRecords } = await import('./step-record-fetch.js');
      const ids = Array.from({ length: COUNT }, (_, i) => idOf(i));
      const lines = ids.map((id, i) => `#${id}=IFCLABEL('${i} #1=IFCLABEL($);');${i % 50 ? '' : '/* #2=IFCLABEL($); */'}\n`);
      const half = lines.slice(0, COUNT / 2).join('');
      // The records stand on both sides of the end of a read window.
      const blanks = ' '.repeat(WINDOW - header.length - half.length + 20);
      const file = new File([header, blanks, half, ...lines.slice(COUNT / 2), end], 'jumps.ifc');
      const all = await blocksOf(file), limited = await blocksOf(file, 256);
      assert.ok(all.blocks.count > 900, `${all.blocks.count} blocks`);
      assert.ok(limited.blocks.count <= 256, `${limited.blocks.count} blocks`);
      const wanted = new Map<number, number>();
      ids.forEach((id, i) => { if (!wanted.has(id)) wanted.set(id, i); });
      for (const { index } of [all, limited]) {
        const { records, truncated } = await fetchStepRecords(file, index, [...wanted.keys()], 2 ** 30);
        assert.equal(truncated, false);
        assert.equal(records.size, wanted.size);
        for (const [id, i] of wanted) assert.ok(records.get(id)?.body.includes(`'${i} `), `#${id} is record ${i}`);
      }
      // Here an id says next to nothing about its place, whatever the size of the index.
      if (name === 'unrelated ids' || name === 'near and far ids in turn') return;
      const twice = name === 'numbers that come twice' ? 2 : 1;
      for (const id of wanted.keys()) {
        const read = limited.index.findSpansForId(id).reduce((sum, span) => sum + span.byteLength, 0);
        assert.ok(read <= 3 * twice * 4 * KIB, `${read} bytes for #${id}`);
      }
    });
  }

  /** `length` records whose ids go down from `first`. */
  const down = (first: number, length: number) => Array.from({ length }, (_, i) => `#${first - i}=IFCLABEL('${first - i}');\n`).join('');
  /** A wall with ids `id` to `id + 9`, the highest first, and `between` behind them. */
  const wall = (id: number, between: string) => [
    `#${id + 9}=IFCWALL('1123456789abcdefghijkl',$,'Wall',$,$,#${id + 4},#${id + 8},$);`, `#${id + 8}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${id + 7}));`,
    `#${id + 7}=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#${id + 6}));`, `#${id + 6}=IFCEXTRUDEDAREASOLID(#${id + 5},#${id + 3},#${id + 1},2.0);`,
    `#${id + 5}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.0,0.1);`, `#${id + 4}=IFCLOCALPLACEMENT($,#${id + 3});`,
    `#${id + 3}=IFCAXIS2PLACEMENT3D(#${id},#${id + 1},#${id + 2});`, `#${id + 2}=IFCDIRECTION((1.,0.,0.));`, `#${id + 1}=IFCDIRECTION((0.,0.,1.));`,
    `#${id}=IFCCARTESIANPOINT((0.,0.,0.));`,
  ].join('\n') + between;

  for (const skipped of ['\n#4294967296=IFCWALL();\n', '#4294967296=;']) {
    it(`draws the walls on both sides of a record that the scanner leaves out: ${skipped.trim()}`, async () => {
      const { meshSparseTile } = await import('./unbounded-sparse-tile.js');
      const file = new File([header, wall(40, skipped), wall(20, '\n'), down(19, 19), end], 'skipped.ifc');
      const { blocks, index } = await blocksOf(file, 20);
      assert.ok(blocks.count <= 20, `${blocks.count} blocks`);
      const none = new Uint32Array();
      const sides: SideData = { voidKeys: none, voidVals: none, styleKeys: none, styleVals: none, matKeys: none, matVals: none, typeKeys: none, typeVals: none };
      const source = { ...frame, preamble: new TextEncoder().encode(header), planeAngleToRadians: 1, repMapIds: none };
      for (const id of [49, 29]) {
        const result = await meshSparseTile({ file, index, lookup: async () => sides }, source, { tileId: 1, productIds: Uint32Array.of(id), originYup: [0, 0, 0] });
        assert.deepEqual([result.missingDependencies, result.failedProducts.length, [...result.tile.productIds]], [0, 0, [id]]);
      }
    });
  }

  it('still joins the blocks of a file that breaks its lines like Windows or indents them', async () => {
    for (const lineBreak of ['\n', '\r\n', '\r\n\r\n', '\n        ']) {
      const { blocks } = await blocksOf(new File([header, down(3000, 3000).replaceAll('\n', lineBreak), end], 'lines.ifc'), 256);
      assert.ok(blocks.count <= 256);
    }
  });

  it('ends with an error when comments keep all blocks apart', async () => {
    const file = new File([header, down(3000, 3000).replaceAll('\n', '/* a comment */\n'), end], 'comments.ifc');
    assert.equal((await blocksOf(file)).blocks.count, 3000);
    await assert.rejects(blocksOf(file, 256), /^RangeError: IFC block index budget exceeded$/);
  });

  for (const [length, readable] of [[3, true], [5, false]] as const) {
    it(`never takes the second record with a number when a comment of ${length} MiB stands before the first`, async () => {
      const { UnboundedDataStore } = await import('./unbounded-data-store.js');
      const { fetchStepRecords } = await import('./step-record-fetch.js');
      const file = new File([header, "#5=IFCLABEL('five');\n/*", ' '.repeat(length * KIB * KIB), "*/\n#90=IFCLABEL('first');\n#80=IFCLABEL('b');\n#90=IFCLABEL('second');\n", end], 'comment.ifc');
      const { index } = await blocksOf(file);
      assert.equal(index.findSpansForId(90).length, 2);
      const { records, truncated } = await fetchStepRecords(file, index, [5, 80, 90], 2 ** 20);
      const store = new UnboundedDataStore(file, index, {} as never, 'IFC4', 1);
      assert.match(records.get(5)!.body, /five/);
      if (readable) {
        assert.equal(truncated, false);
        assert.match(records.get(90)!.body, /first/);
        assert.match((await store.fetchStepRecord(90))!.body, /first/);
      } else {
        assert.equal(truncated, true);
        assert.equal(records.has(90), false);
        await assert.rejects(store.fetchStepRecord(90), /#90 could not be looked for/);
      }
    });
  }

  it('leaves the index of a file with ascending ids as it is', async () => {
    const lines = Array.from({ length: 9000 }, (_, i) => `#${i + 1}=IFCLABEL('${'x'.repeat(100)}');\n`);
    const file = new File([header, ...lines, end], 'ascending.ifc');
    const { blocks } = await blocksOf(file);
    assert.ok(blocks.count > 2);
    assert.deepEqual((await blocksOf(file, blocks.count)).blocks, blocks);
  });

  it('takes the first of two records with one number for a single object too', async () => {
    const { UnboundedDataStore } = await import('./unbounded-data-store.js');
    // The second one stands in the block whose ids begin later.
    const file = new File([header, "#5=IFCLABEL('a');\n#90=IFCLABEL('first');\n", "#80=IFCLABEL('b');\n#90=IFCLABEL('second');\n", end], 'twice.ifc');
    const { index } = await blocksOf(file);
    assert.equal(index.findSpansForId(90).length, 2);
    const store = new UnboundedDataStore(file, index, {} as never, 'IFC4', 1);
    assert.match((await store.fetchStepRecord(90))!.body, /first/);
  });

  it('meshes the same tile over joined blocks', async () => {
    const { meshSparseTile } = await import('./unbounded-sparse-tile.js');
    const records = [
      '#1=IFCCARTESIANPOINT((0.,0.,0.));', '#2=IFCDIRECTION((0.,0.,1.));', '#3=IFCDIRECTION((1.,0.,0.));',
      '#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);', '#5=IFCLOCALPLACEMENT($,#4);', '#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.0,0.1);',
      '#21=IFCEXTRUDEDAREASOLID(#20,#4,#2,2.0);', "#22=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#21));",
      '#23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));', "#24=IFCWALL('1123456789abcdefghijkl',$,'Wall',$,$,#5,#23,$);",
    ].reverse();
    // The mesher takes the first profile, 1 m wide. The second is ten times as wide.
    const file = new File([header, records.join('\n'), '\n#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,10.0,0.1);\n', end], 'wall.ifc');
    const all = await blocksOf(file), limited = await blocksOf(file, 8);
    assert.deepEqual([all.blocks.count, limited.blocks.count < 8], [10, true]);
    const none = new Uint32Array();
    const sides: SideData = { voidKeys: none, voidVals: none, styleKeys: none, styleVals: none, matKeys: none, matVals: none, typeKeys: none, typeVals: none };
    const source = { ...frame, preamble: new TextEncoder().encode(header), planeAngleToRadians: 1, repMapIds: none };
    const mesh = async (index: EntityBlockIndex) => {
      const result = await meshSparseTile({ file, index, lookup: async () => sides }, source, { tileId: 1, productIds: Uint32Array.of(24), originYup: [0, 0, 0] });
      assert.deepEqual([result.missingDependencies, result.missingProducts.length, result.failedProducts.length], [0, 0, 0]);
      return result.tile;
    };
    const tile = await mesh(limited.index);
    assert.ok(tile.flatTriangles > 0);
    assert.ok(tile.boundsMax[0] - tile.boundsMin[0] < 2);
    assert.deepEqual(new Uint8Array(encodeTilePayload(tile)), new Uint8Array(encodeTilePayload(await mesh(all.index))));
  });
});
