/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it, mock } from 'node:test';
import { EntityBlockIndex } from './entity-block-index.js';
import { scoutLookup, type SideData } from './sparse-tile-closure.js';
import { decodeTilePayload, encodeTilePayload } from './tile-codec.js';

// #13165: a material association with a second product must not make that
// product (or its dependencies) a geometry root. The orphan style has alpha
// 0.25, distinct from the default IfcWindow alpha of 0.4.
const header = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;";
const geometry = `
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCDIRECTION((1.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);
#5=IFCLOCALPLACEMENT($,#4);
#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.0,0.1);
#21=IFCEXTRUDEDAREASOLID(#20,#4,#2,2.0);
#22=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#21));
#23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));
#24=IFCWINDOW('1123456789abcdefghijkl',$,'GlassWindow',$,$,#5,#23,$);
#25=IFCMATERIAL('Glass');
#26=IFCCOLOURRGB($,0.2,0.5,0.9);
#27=IFCSURFACESTYLERENDERING(#26,0.75,$,$,$,$,$,$,.NOTDEFINED.);
#28=IFCSURFACESTYLE('BlueGlass',.BOTH.,(#27));
#29=IFCSTYLEDITEM($,(#28),$);
#30=IFCSTYLEDREPRESENTATION($,'Style','Material',(#29));
#31=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#30),#25);
#32=IFCRELASSOCIATESMATERIAL('2123456789abcdefghijkl',$,$,$,(#24,#900),#33);
#900=IFCWALL($,$,'Other',$,$,#5,#23,$);`;
const end = 'ENDSEC;END-ISO-10303-21;';
const wasmPath = new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
const skip = !existsSync(wasmPath) && 'Run pnpm build:wasm to exercise real sparse tiles';

async function run(records: string, products: Uint32Array, source = geometry, uncut: number[] | null = [], more: {
  change?: (sides: SideData, ids: Uint32Array) => SideData; failed?: number[]; maxBytes?: number;
} = {}) {
  const wasm = await import('@ifc-lite/wasm');
  wasm.initSync({ module: readFileSync(wasmPath) });
  const { scoutFile } = await import('./unbounded-file-scan.js');
  const { meshSparseTile } = await import('./unbounded-sparse-tile.js');
  const file = new File([header, source, records, end], 'glass.ifc');
  const scout = await scoutFile(file);
  const lookup = scoutLookup(scout);
  const visited = new Set<number>();
  let lookups = 0;
  const result = await meshSparseTile({
    file, index: EntityBlockIndex.fromSerialized(scout.blocks),
    lookup(ids) {
      lookups++;
      for (const id of ids) visited.add(id);
      return Promise.resolve(lookup(ids)).then(sides => more.change?.(sides, ids) ?? sides);
    },
  }, scout, { tileId: 1, productIds: products, originYup: [0, 0, 0] }, more.maxBytes);
  assert.equal(result.missingDependencies, 0);
  assert.equal(result.missingProducts.length, 0);
  assert.deepEqual([...result.failedProducts].sort((a, b) => a - b), more.failed ?? []);
  const tile = decodeTilePayload(encodeTilePayload(result.tile));
  assert.ok(tile);
  if (uncut) assert.deepEqual([...tile.uncutProductIds ?? []].sort((a, b) => a - b), uncut);
  return { tile, visited, lookups };
}

describe('real scanner to sparse tile (#13165)', { skip }, () => {
  for (const [name, records] of [
    ['list', '#33=IFCMATERIALLIST((#25));'],
    ['layers', '#33=IFCMATERIALLAYERSETUSAGE(#34,.AXIS2.,.POSITIVE.,0.,$);' +
      '#34=IFCMATERIALLAYERSET((#35),$,$);#35=IFCMATERIALLAYER(#25,0.1,$,$,$,$,$);'],
    ['constituents', '#33=IFCMATERIALCONSTITUENTSET($,$,(#34));#34=IFCMATERIALCONSTITUENT($,$,#25,$,$);'],
  ] as const) {
    it('restores glass colour through ' + name + ' without walking sibling products', async () => {
      const { tile, visited } = await run(records, Uint32Array.of(24));
      assert.equal(visited.has(900), false);
      assert.ok(visited.has(25) && visited.has(31) && visited.has(26));
      assert.equal(tile.productColors[tile.productIds.indexOf(24)], 0x40e68033);
      assert.ok(tile.transparentPages.length > 0);
    });
  }

  it('inherits the type material without expanding other occurrences and honors a direct override', async () => {
    const typed = geometry.replace('(#24,#900),#33', '(#40),#33');
    const relations = "#33=IFCMATERIALLIST((#25));#40=IFCWINDOWTYPE('t',$,'Window',$,$,$,$,$,$,$,$);" +
      "#41=IFCRELDEFINESBYTYPE('r',$,$,$,(#24,#900),#40);";
    const ids = Uint32Array.of(24);
    const { tile, visited } = await run(relations, ids, typed);
    assert.ok(visited.has(40) && visited.has(25));
    assert.equal(visited.has(900), false);
    assert.equal(tile.productColors[tile.productIds.indexOf(24)], 0x40e68033);
    const direct = "#42=IFCRELASSOCIATESMATERIAL('a',$,$,$,(#24),#43);#43=IFCMATERIAL('Tinted');" +
      "#44=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#45),#43);#45=IFCSTYLEDREPRESENTATION($,'Style','Material',(#46));" +
      "#46=IFCSTYLEDITEM($,(#47),$);#47=IFCSURFACESTYLE('Other',.BOTH.,(#48));" +
      '#48=IFCSURFACESTYLERENDERING(#26,0.5,$,$,$,$,$,$,.NOTDEFINED.);';
    const override = await run(relations + direct, ids, typed);
    assert.equal(override.tile.productColors[override.tile.productIds.indexOf(24)], 0x80e68033);
    assert.equal(override.visited.has(900), false);
  });

  it('deduplicates a prototype across batch resets and retains each untagged product ID', async () => {
    const products = Uint32Array.from({ length: 65 }, (_, i) => 100 + i);
    const chairs = Array.from(products, id => '#' + id + '=IFCFURNISHINGELEMENT($,$,$,$,$,#5,#51,$);').join('');
    const { tile } = await run(
      '#47=IFCREPRESENTATIONMAP(#4,#22);#48=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);' +
      '#49=IFCMAPPEDITEM(#47,#48);#50=IFCSHAPEREPRESENTATION($,\'Body\',\'MappedRepresentation\',(#49));' +
      '#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#50));' + chairs,
      products,
    );
    assert.equal(tile.instanceCount, products.length);
    assert.equal(tile.prototypes.length, 1);
    assert.equal(tile.instancedGroups.length, 1);
    const group = tile.instancedGroups[0]!;
    assert.equal(group.hashLo, tile.prototypes[0]!.hashLo);
    assert.equal(group.hashHi, tile.prototypes[0]!.hashHi);
    assert.equal(group.instances.length, products.length * 56);
    const view = new DataView(group.instances.buffer, group.instances.byteOffset, group.instances.byteLength);
    assert.deepEqual(Array.from(products, (_, i) => view.getUint32(i * 56 + 52, true)), Array.from(products));
  });

  it('splits a batch on side-data budget RangeError and isolates a single oversized product', async () => {
    const wasm = await import('@ifc-lite/wasm');
    wasm.initSync({ module: readFileSync(wasmPath) });
    const { scoutFile } = await import('./unbounded-file-scan.js');
    const { meshSparseTile } = await import('./unbounded-sparse-tile.js');
    const file = new File([header, geometry, '#33=IFCMATERIALLIST((#25));', end], 'split.ifc');
    const scout = await scoutFile(file);
    const baseLookup = scoutLookup(scout);
    let splits = 0;
    const result = await meshSparseTile({
      file,
      index: EntityBlockIndex.fromSerialized(scout.blocks),
      async lookup(ids) {
        // Simulate an oversized multi-product batch AND an oversized single product #900.
        if (ids.includes(900)) {
          splits++;
          throw new RangeError('IFC tile side-data budget exceeded');
        }
        return baseLookup(ids);
      },
    }, scout, { tileId: 7, productIds: Uint32Array.of(24, 900), originYup: [0, 0, 0] });
    assert.ok(splits >= 2, 'must split multi-product batch and retry individual products');
    assert.deepEqual([...result.tile.productIds], [24], 'healthy sibling product #24 must still mesh');
    assert.deepEqual([...result.failedProducts], [900], 'oversized single product #900 must be isolated as failed');
  });

  it('splits and isolates a product whose block span exceeds the 4 MiB record limit while meshing siblings', async () => {
    const wasm = await import('@ifc-lite/wasm');
    wasm.initSync({ module: readFileSync(wasmPath) });
    const { scoutFile } = await import('./unbounded-file-scan.js');
    const { meshSparseTile } = await import('./unbounded-sparse-tile.js');
    const file = new File([header, geometry, '#33=IFCMATERIALLIST((#25));', end], 'oversized-record.ifc');
    const scout = await scoutFile(file);
    const index = EntityBlockIndex.fromSerialized(scout.blocks);
    // Append a synthetic block for #900 exceeding MAX_INSTALL (4 MiB) to exercise the real planSparseReads throw.
    index.appendBatch(
      Uint32Array.of(900), Uint32Array.of(900),
      Uint32Array.of(file.size >>> 0), Uint32Array.of(Math.floor(file.size / 2 ** 32)),
      Uint32Array.of(5 * 1024 * 1024),
    );
    index.finalize();
    const result = await meshSparseTile(
      { file, index, lookup: scoutLookup(scout) },
      scout,
      { tileId: 8, productIds: Uint32Array.of(24, 900), originYup: [0, 0, 0] },
    );
    assert.deepEqual([...result.tile.productIds], [24], 'healthy sibling #24 must mesh after splitting around oversized #900');
    assert.deepEqual([...result.failedProducts], [900], 'oversized 5 MiB record #900 must be isolated as failed');
  });

  describe('aggregated walls (#845)', () => {
    // Wall #100 has no body. Its layers #110 and #120 are 4 x 0.15 x 3 m, #120 through a part of a part.
    const wall = `
#200=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,0.15);
#201=IFCEXTRUDEDAREASOLID(#200,#4,#2,3.);
#202=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#201));
#203=IFCPRODUCTDEFINITIONSHAPE($,$,(#202));
#204=IFCCARTESIANPOINT((0.,0.,1.));
#205=IFCAXIS2PLACEMENT3D(#204,#2,#3);
#206=IFCLOCALPLACEMENT(#5,#205);
#207=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);
#208=IFCEXTRUDEDAREASOLID(#207,#4,#2,1.);
#209=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#208));
#210=IFCPRODUCTDEFINITIONSHAPE($,$,(#209));
#100=IFCWALL($,$,$,$,$,#5,$,$);
#110=IFCBUILDINGELEMENTPART($,$,$,$,$,#5,#203,$,$);
#115=IFCELEMENTASSEMBLY($,$,$,$,$,#5,$,$,$,$);
#120=IFCBUILDINGELEMENTPART($,$,$,$,$,#5,#203,$,$);
#130=IFCRELAGGREGATES($,$,$,$,#100,(#110,#115));
#131=IFCRELAGGREGATES($,$,$,$,#115,(#120));
#132=IFCRELVOIDSELEMENT($,$,$,$,#100,#140);`;

    function volume(tile: Awaited<ReturnType<typeof run>>['tile'], product: number): number {
      const slot = tile.productIds.indexOf(product);
      let sum = 0;
      for (const { vertices, indices } of [...tile.opaquePages, ...tile.transparentPages]) {
        const v = new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength);
        for (let i = 0; i < indices.length; i += 3) {
          const [a, b, c] = [0, 1, 2].map(k => 20 * indices[i + k]!) as [number, number, number];
          if (v.getUint32(a + 16, true) !== slot) continue;
          const [p, q, r] = [a, b, c].map(o => [0, 4, 8].map(k => v.getFloat32(o + k, true))) as [number[], number[], number[]];
          sum += (p[0]! * (q[1]! * r[2]! - q[2]! * r[1]!) - p[1]! * (q[0]! * r[2]! - q[2]! * r[0]!)
            + p[2]! * (q[0]! * r[1]! - q[1]! * r[0]!)) / 6;
        }
      }
      return Math.abs(sum);
    }

    it('cuts the opening of the wall out of every layer', async () => {
      const { tile } = await run('#140=IFCOPENINGELEMENT($,$,$,$,$,#206,#210,$,$);', Uint32Array.of(110, 120), geometry + wall);
      for (const layer of [110, 120]) {
        const got = volume(tile, layer);
        assert.ok(Math.abs(got - (4 * 3 - 1) * 0.15) < 1e-4, `layer #${layer} has ${got} m³`);
      }
    });

    /** `count` openings of 0.1 x 1 x 1 m through #host, the first at `x`, one every `step` m, ids from `id` on. */
    const row = (host: number, id: number, count: number, x: number, step: number) =>
      Array.from({ length: count }, (_, i) => id + i * 5).map((n, i) =>
        `#${n}=IFCCARTESIANPOINT((${(x + i * step).toFixed(4)},0.,1.));#${n + 1}=IFCAXIS2PLACEMENT3D(#${n},#2,#3);` +
        `#${n + 2}=IFCLOCALPLACEMENT(#5,#${n + 1});#${n + 3}=IFCOPENINGELEMENT($,$,$,$,$,#${n + 2},#214,$,$);` +
        `#${n + 4}=IFCRELVOIDSELEMENT($,$,$,$,#${host},#${n + 3});`).join('');
    const opening = '#140=IFCOPENINGELEMENT($,$,$,$,$,#206,#210,$,$);' +
      '#211=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.1,1.);#212=IFCEXTRUDEDAREASOLID(#211,#4,#2,1.);' +
      "#213=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#212));#214=IFCPRODUCTDEFINITIONSHAPE($,$,(#213));";
    const near = (got: number, want: number) => assert.ok(Math.abs(got - want) < 1e-4, `${got} m³, not ${want}`);

    it('cuts a part whose whole has many openings that do not reach it (#14136)', async () => {
      const { tile } = await run(opening + row(100, 1000, 200, 50, 1), Uint32Array.of(110), geometry + wall);
      near(volume(tile, 110), 1.65);
    });

    it('cuts a plain layer with more openings than the unchecked number (#14136)', async () => {
      const { tile } = await run(
        opening + row(100, 1000, 7, -1.9, 0.15) + row(100, 1100, 7, 0.9, 0.15), Uint32Array.of(110), geometry + wall,
      );
      near(volume(tile, 110), 1.65 - 14 * 0.1 * 0.15);
    });

    it('leaves a part uncut and lists it when too many openings touch it, but keeps its own (#14136)', async () => {
      const own = '#141=IFCRELVOIDSELEMENT($,$,$,$,#110,#142);#142=IFCOPENINGELEMENT($,$,$,$,$,#206,#210,$,$);';
      const { tile } = await run(opening + own + row(100, 1000, 151, -1.95, 0.02), Uint32Array.of(110), geometry + wall, [110]);
      near(volume(tile, 110), 1.65);
    });

    /** The material of window #24, and wholes above wall #100 that are beyond a limit. */
    const glass = '#33=IFCMATERIALLIST((#25));';
    const chain = Array.from({ length: 80 }, (_, i) =>
      `#${3000 + i}=IFCRELAGGREGATES($,$,$,$,#${2000 + i},(#${i ? 1999 + i : 100}));`).join('');

    it('draws a part uncut instead of losing it when the openings of its wholes are beyond a budget (#14136)', async () => {
      const own = '#141=IFCRELVOIDSELEMENT($,$,$,$,#110,#142);#142=IFCOPENINGELEMENT($,$,$,$,$,#206,#210,$,$);';
      const { tile } = await run(glass + opening + own + chain, Uint32Array.of(24, 110, 120), geometry + wall, [110, 120]);
      near(volume(tile, 110), 1.65);
      near(volume(tile, 120), 1.8);
      assert.ok(volume(tile, 24) > 0, 'a product without wholes is drawn and not listed');
    });

    /** Opening #140 of the wall as a record that cannot be installed. */
    const large = `#140=IFCOPENINGELEMENT($,$,'${'x'.repeat(5 * 1024 * 1024)}',$,$,#206,#210,$,$);`;

    it('draws a part uncut when an inherited opening cannot be installed (#14136)', async () => {
      const { tile } = await run(large, Uint32Array.of(110), geometry + wall, [110]);
      near(volume(tile, 110), 1.8);
    });

    /** Parts like #110, each in an assembly of its own below wall #100. */
    const parts = (count: number) => Array.from({ length: count }, (_, i) => 5000 + i);
    const nested = (count: number) => parts(count).map(id => `#${id}=IFCBUILDINGELEMENTPART($,$,$,$,$,#5,#203,$,$);` +
      `#${id + 1000}=IFCRELAGGREGATES($,$,$,$,#100,(#${id + 2000}));#${id + 3000}=IFCRELAGGREGATES($,$,$,$,#${id + 2000},(#${id}));`).join('');

    it('uses what it finds out about a wall for the whole tile (#14136)', async () => {
      const count = async (n: number) => (await run(large + nested(n), Uint32Array.from(parts(n)), geometry + wall, parts(n))).lookups;
      const [one, many] = [await count(32), await count(96)];
      // Two more batches: each finds its lenders and is meshed, without another attempt.
      assert.ok(many - one <= 30, `${one} lookups for one batch, ${many} for three`);
    });

    const part = (id: number) => `#${id}=IFCBUILDINGELEMENTPART($,$,$,$,$,#5,#203,$,$);`;
    const batches = (count: number) => Math.ceil(count / 32);
    /** Closures needed for `count` parts, of which each is drawn once. */
    const closures = async (records: string, count: number, uncut: number[] | null, more?: Parameters<typeof run>[4]) => {
      const { IfcAPI } = await import('@ifc-lite/wasm');
      const spy = mock.method(IfcAPI.prototype, 'sparseEndTile');
      try {
        const { tile } = await run(records, Uint32Array.from(parts(count)), geometry + wall, uncut, more);
        const failed = new Set(more?.failed);
        assert.deepEqual([...tile.productIds].sort((a, b) => a - b), parts(count).filter(id => !failed.has(id)));
        return { closures: spy.mock.callCount(), uncut: tile.uncutProductIds?.length ?? 0 };
      } finally {
        spy.mock.restore();
      }
    };

    for (const [name, most, records] of [
      ['A', 40, large + nested(192) + parts(192).map(id => `#${id + 4000}=IFCRELVOIDSELEMENT($,$,$,$,#${id + 2000},#${id + 5000});` +
        `#${id + 5000}=IFCOPENINGELEMENT($,$,$,$,$,#206,#210,$,$);`).join('')],
      ['B', 12, opening + Array.from({ length: 300 }, (_, i) =>
        `#${8000 + i}=IFCRELAGGREGATES($,$,$,$,#${7001 + i},(#${7000 + i}));`).join('') +
        parts(192).map((id, i) => part(id) + `#${id + 1000}=IFCRELAGGREGATES($,$,$,$,#${7000 + i},(#${id}));`).join('')],
      ['C', 96, large + parts(192).map(id => part(id) + `#${id + 1000}=IFCRELAGGREGATES($,$,$,$,#${id + 2000},(#${id}));` +
        `#${id + 4000}=IFCRELVOIDSELEMENT($,$,$,$,#${id + 2000},#140);`).join('')],
    ] as const) {
      it(`bounds the attempts for one tile, model ${name} (#14136)`, async () => {
        const got = await closures(records, 192, parts(192));
        assert.ok(got.closures <= most + batches(192), `${got.closures} closures`);
      });
    }

    const model = (count: number, wholes: number) => opening + parts(count).map((id, i) =>
      part(id) + `#${id + 1000}=IFCRELAGGREGATES($,$,$,$,#${7000 + i % wholes},(#${id}));`).join('') +
      Array.from({ length: wholes }, (_, i) => `#${8000 + i}=IFCRELVOIDSELEMENT($,$,$,$,#${7000 + i},#140);`).join('');
    const change = (sides: SideData, ids: Uint32Array) => {
      if (ids.filter(id => id >= 7000 && id < 8000).length > 1) throw new RangeError('IFC tile side-data budget exceeded');
      return sides;
    };

    it('cuts every part, model D (#14136)', async () => {
      const got = await closures(model(192, 2), 192, [], { change });
      assert.ok(got.closures <= 6 + batches(192), `${got.closures} closures`);
    });

    it('bounds the attempts for one tile, model E (#14136)', async () => {
      const got = await closures(model(640, 640), 640, null, { change });
      assert.ok(got.uncut > 0 && got.uncut < 640, `${got.uncut} parts uncut`);
      assert.ok(got.closures <= 256 + (640 - got.uncut) + 2 * batches(640), `${got.closures} closures`);
    });

    it('bounds what the wholes add, model F (#14136)', async () => {
      const own = `#250=IFCPRODUCTDEFINITIONSHAPE('${'x'.repeat(5 * 1024 * 1024)}',$,(#202));`;
      const count = async (wholes: boolean) => (await closures(own + opening + (wholes ? nested(192) : parts(192).map(part).join(''))
        .replaceAll('#203', '#250'), 192, [], { failed: parts(192) })).closures;
      assert.equal(await count(true) - await count(false), 32);
    });

    /** Bytes of the meshes of a tile. */
    const size = ({ opaquePages, transparentPages }: Awaited<ReturnType<typeof run>>['tile']) =>
      [...opaquePages, ...transparentPages].reduce((sum, page) => sum + page.vertices.byteLength + page.indices.byteLength, 0);

    it('draws a batch without the openings of the wall when the cut meshes do not fit into the tile (#14136)', async () => {
      const ids = Uint32Array.of(110, 120), closed = wall.replace(/#132=.*;/, '');
      const maxBytes = size((await run(opening, ids, geometry + closed)).tile);
      const { tile } = await run(opening, ids, geometry + wall, [110, 120], { maxBytes });
      near(volume(tile, 110), 1.8);
      await assert.rejects(run(opening, ids, geometry + wall, [], { maxBytes: maxBytes - 1 }), /^RangeError: IFC tile mesh budget exceeded$/);
    });

    it('draws the tile without the openings of the wall when the cut batches leave no room for the others (#14136)', async () => {
      const records = opening + nested(40);
      const maxBytes = size((await run(records, Uint32Array.from(parts(32)), geometry + wall)).tile);
      const { tile } = await run(records, Uint32Array.from(parts(40)), geometry + wall, parts(40), { maxBytes });
      assert.equal(tile.productIds.length, 40);
      near(volume(tile, 5000), 1.8);
    });

    it('draws a part and does not list it when its whole has no openings (#14136)', async () => {
      const bare = wall.replace(/#132=.*;/, '');
      const { tile } = await run('', Uint32Array.of(110, 120), geometry + bare, [], { change: (sides, ids) => ids.includes(100)
        ? { ...sides, styleKeys: new Uint32Array(300_000).fill(100), styleVals: new Uint32Array(300_000).fill(1) } : sides });
      near(volume(tile, 110), 1.8);
      near(volume(tile, 120), 1.8);
    });

    it('meshes the openings of a wall once per tile for their boxes, and never too many at a time (#14136)', async () => {
      const { IfcAPI } = await import('@ifc-lite/wasm');
      const spy = mock.method(IfcAPI.prototype, 'meshUnboundedTileSparse');
      try {
        const { tile } = await run(opening + row(100, 10_000, 300, 50, 1) + nested(40), Uint32Array.from(parts(40)), geometry + wall);
        near(volume(tile, 5000), 1.65);
        near(volume(tile, 5039), 1.65);
        const calls = spy.mock.calls.map(call => [...call.arguments[0]]);
        assert.ok(calls.every(ids => ids.length <= 256));
        assert.equal(calls.flat().filter(id => id === 140 || id >= 10_000).length, 301);
      } finally {
        spy.mock.restore();
      }
    });

    it('does not list a part that has no shape (#14136)', async () => {
      await run(glass + opening + chain, Uint32Array.of(24, 115), geometry + wall);
    });

    it('finds the box of a part whose map has the same content as another (#14136)', async () => {
      const mapped = [0, 10].map(k => `#${400 + k}=IFCREPRESENTATIONMAP(#4,#202);` +
        `#${401 + k}=IFCMAPPEDITEM(#${400 + k},#${402 + k});#${402 + k}=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);` +
        `#${403 + k}=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#${401 + k}));` +
        `#${404 + k}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${403 + k}));` +
        `#${405 + k}=IFCBUILDINGELEMENTPART($,$,$,$,$,#5,#${404 + k},$,$);`).join('') +
        '#430=IFCRELAGGREGATES($,$,$,$,#100,(#405,#415));';
      // 200 openings of the wall are far away, and only #140 reaches the two parts.
      const { tile } = await run(opening + row(100, 1000, 200, 50, 1) + mapped, Uint32Array.of(405, 415), geometry + wall);
      near(volume(tile, 405), 1.65);
      near(volume(tile, 415), 1.65);
    });

    it('does not limit the openings of the product itself (#14136)', async () => {
      const { tile } = await run(opening + row(110, 1000, 151, -1.95, 0.02), Uint32Array.of(110), geometry + wall);
      near(volume(tile, 110), (4 * 3 - 3.1) * 0.15);
    });

    for (const type of ['IFCOPENINGELEMENT', 'IFCOPENINGSTANDARDCASE', 'IFCVOIDINGFEATURE']) {
      it(type + ' cuts and is not a product of a tile', async () => {
        const { scoutFile } = await import('./unbounded-file-scan.js');
        const opening = `#140=${type}($,$,$,$,$,#206,#210,$,$);`;
        const { tile } = await run(opening, Uint32Array.of(110), geometry + wall);
        assert.ok(Math.abs(volume(tile, 110) - 1.65) < 1e-4);
        const scout = await scoutFile(new File([header, geometry, wall, opening, end], 'wall.ifc'));
        assert.deepEqual([...scout.firstProductIds].sort((a, b) => a - b), [24, 110, 120, 900]);
      });
    }
  });
});
