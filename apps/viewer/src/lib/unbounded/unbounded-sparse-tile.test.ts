/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { EntityBlockIndex } from './entity-block-index.js';
import { scoutLookup } from './sparse-tile-closure.js';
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

async function run(records: string, products: Uint32Array, source = geometry) {
  const wasm = await import('@ifc-lite/wasm');
  wasm.initSync({ module: readFileSync(wasmPath) });
  const { scoutFile } = await import('./unbounded-file-scan.js');
  const { meshSparseTile } = await import('./unbounded-sparse-tile.js');
  const file = new File([header, source, records, end], 'glass.ifc');
  const scout = await scoutFile(file);
  const lookup = scoutLookup(scout);
  const visited = new Set<number>();
  const result = await meshSparseTile({
    file, index: EntityBlockIndex.fromSerialized(scout.blocks),
    lookup(ids) {
      for (const id of ids) visited.add(id);
      return lookup(ids);
    },
  }, scout, { tileId: 1, productIds: products, originYup: [0, 0, 0] });
  assert.equal(result.missingDependencies, 0);
  assert.equal(result.missingProducts.length, 0);
  assert.equal(result.failedProducts.length, 0);
  const tile = decodeTilePayload(encodeTilePayload(result.tile));
  assert.ok(tile);
  return { tile, visited };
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
