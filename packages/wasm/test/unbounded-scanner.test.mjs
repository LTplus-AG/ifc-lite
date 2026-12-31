/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Real WASM-boundary contract tests for `UnboundedStreamScanner` (#13165 PR 2a).
 * Exercises `pushChunk`, `seedSharedPlacements`, `finish`, and `chunk_output_to_js`
 * marshalling across 64-bit offsets (> 50 GiB), tiny chunk splits, spatial
 * hierarchy extraction, and truncated-EOF detection.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';

const packageDir = dirname(dirname(fileURLToPath(import.meta.url)));
const wasmPath = join(packageDir, 'pkg', 'ifc-lite_bg.wasm');
const wasmJsPath = join(packageDir, 'pkg', 'ifc-lite.js');

const SAMPLE_IFC = `ISO-10303-21;
HEADER;
FILE_NAME('test''DATA; #999=IFCWALL();', '2026', ('a'), ('b'), '', '', '');
/* comment with DATA; #888=IFCSLAB(); */
MYDATA;
ENDSEC;
DATA;
#1=IFCPROJECT('0123456789abcdefghijkl',$,'Tower''A',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT(());
#3=IFCCARTESIANPOINT((100.0,200.0,30.0));
#4=IFCAXIS2PLACEMENT3D(#3,$,$);
#5=IFCLOCALPLACEMENT($,#4);
#6=IFCSITE('1123456789abcdefghijkl',$,$,$,$,#5,$,'Campus',.ELEMENT.,$,$,$,$,$);
#7=IFCBUILDING('2123456789abcdefghijkl',$,'Bldg 1',$,$,#5,$,$,.ELEMENT.,$,$,$);
#8=IFCBUILDINGSTOREY('3123456789abcdefghijkl',$,'Level 1',$,$,#5,$,$,.ELEMENT.,3.5);
#9=IFCRELAGGREGATES('4123456789abcdefghijkl',$,$,$,#1,(#6));
#10=IFCRELAGGREGATES('5123456789abcdefghijkl',$,$,$,#6,(#7));
#11=IFCRELAGGREGATES('6123456789abcdefghijkl',$,$,$,#7,(#8));
#20=IFCREPRESENTATIONMAP(#4,#21);
#21=IFCSHAPEREPRESENTATION($,'Body','Brep',(#22));
#22=IFCFACETEDBREP(#23);
#24=IFCMAPPEDITEM(#20,#25);
#26=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#24));
#27=IFCPRODUCTDEFINITIONSHAPE($,$,(#26));
#30=IFCWALL('7123456789abcdefghijkl',$,'Wall 1',$,$,#5,#27,$);
#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('8123456789abcdefghijkl',$,$,$,(#30),#8);
#32=IFCPROPERTYSET('9123456789abcdefghijkl',$,'Pset_WallCommon',$,());
#33=IFCRELDEFINESBYPROPERTIES('a123456789abcdefghijkl',$,$,$,(#30),#32);
#9999999999=IFCCARTESIANPOINT((0.,0.,0.));
ENDSEC;
END-ISO-10303-21;
`;

async function loadScanner() {
  const mod = await import(pathToFileURL(wasmJsPath).href);
  mod.initSync({ module: readFileSync(wasmPath) });
  return mod;
}

describe('@ifc-lite/wasm UnboundedStreamScanner', () => {
  // #13169 r4897731774: fail before consuming a pending record or its block.
  it('rejects an overflowing exclusive end and accepts a retry ending at u64::MAX', async (t) => {
    if (!existsSync(wasmPath) || !existsSync(wasmJsPath)) {
      t.skip('wasm bundle not built — run `bash scripts/build-wasm.sh` first');
      return;
    }
    const { UnboundedStreamScanner } = await loadScanner();
    const scanner = new UnboundedStreamScanner(true);
    try {
      const bytes = new TextEncoder().encode('#1=IFCCARTESIANPOINT((1.,2.,3.));');
      const max = (1n << 64n) - 1n;
      const start = max - BigInt(bytes.length);
      const push = (piece, offset) => scanner.pushChunk(piece, Number(offset & 0xffffffffn), Number(offset >> 32n));
      assert.throws(() => push(bytes, start + 1n), /STEP chunk end exceeds u64/);
      assert.equal(push(bytes.subarray(0, 4), start).entityCount, 0);
      assert.throws(() => push(bytes.subarray(4), start + 5n), /STEP chunk end exceeds u64/);
      assert.equal(push(bytes.subarray(4), start + 4n).entityCount, 1);
      const tail = scanner.finish();
      assert.equal(tail.truncatedEof, false);
      assert.deepEqual([...tail.blockMinIds], [1]);
      assert.deepEqual([...tail.blockLens], [bytes.length]);
      assert.equal((BigInt(tail.blockStartHi[0]) << 32n) | BigInt(tail.blockStartLo[0]), start);
    } finally {
      scanner.free();
    }
  });

  it('tells where the points of a product are when its placement does not (#14545)', async (t) => {
    if (!existsSync(wasmPath) || !existsSync(wasmJsPath)) {
      t.skip('wasm bundle not built — run `bash scripts/build-wasm.sh` first');
      return;
    }
    const { UnboundedStreamScanner } = await loadScanner();
    const scanner = new UnboundedStreamScanner(true);
    try {
      const out = scanner.pushChunk(new TextEncoder().encode(
        '#1=IFCCARTESIANPOINT((0.,0.,10.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#3=IFCLOCALPLACEMENT($,#2);' +
        '#4=IFCCARTESIANPOINTLIST3D(((3000.,400.,1.),(3005.,390.,0.),(3001.,401.,8.)));#5=IFCTRIANGULATEDFACESET(#4,$,.T.,((1,2,3)),$);' +
        "#6=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#5));#7=IFCPRODUCTDEFINITIONSHAPE($,$,(#6));" +
        '#8=IFCBUILDINGELEMENTPROXY($,$,$,$,$,#3,#7,$,$);'), 0, 0);
      assert.deepEqual([...out.prodWorldXyz], [0, 0, 10]);
      assert.ok(out.prodPoints instanceof Float32Array);
      assert.deepEqual([...out.prodPoints], [3000, 400, 11, 3000, 390, 10, 3005, 401, 18], 'first point, lowest corner, highest corner');
    } finally {
      scanner.free();
    }
  });

  it('includes a ninth-vertex extremum in one push and across a split coordinate (#14545)', async (t) => {
    if (!existsSync(wasmPath) || !existsSync(wasmJsPath)) {
      t.skip('wasm bundle not built — run `bash scripts/build-wasm.sh` first');
      return;
    }
    const { UnboundedStreamScanner } = await loadScanner();
    const src = '#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#3=IFCLOCALPLACEMENT($,#2);'
      + '#4=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(1.,1.,0.),(0.,1.,0.),(0.,0.,1.),'
      + '(1.,0.,1.),(1.,1.,1.),(0.,1.,1.),(5000.,-42.,30.),(2.,2.,2.)));'
      + '#5=IFCTRIANGULATEDFACESET(#4,$,.F.,((1,2,3),(4,5,6),(7,8,9),(8,9,10)),$);'
      + "#6=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#5));#7=IFCPRODUCTDEFINITIONSHAPE($,$,(#6));"
      + '#8=IFCBUILDINGELEMENTPROXY($,$,$,$,$,#3,#7,$,$);';
    const bytes = new TextEncoder().encode(src);
    for (const cut of [0, src.indexOf('5000.') + 2]) {
      const scanner = new UnboundedStreamScanner(true);
      try {
        if (cut) scanner.pushChunk(bytes.subarray(0, cut), 0, 0);
        const out = scanner.pushChunk(bytes.subarray(cut), cut, 0);
        assert.deepEqual([...out.prodPoints], [0, 0, 0, 0, -42, 0, 5000, 2, 30], `cut at ${cut}`);
      } finally {
        scanner.free();
      }
    }
  });

  it('streams chunks with 64-bit offsets, spatial hierarchy, and exact JS marshalling', async (t) => {
    if (!existsSync(wasmPath) || !existsSync(wasmJsPath)) {
      t.skip('wasm bundle not built — run `bash scripts/build-wasm.sh` first');
      return;
    }
    const { UnboundedStreamScanner } = await loadScanner();
    assert.equal(typeof UnboundedStreamScanner, 'function', 'UnboundedStreamScanner must be exported');

    const bytes = new TextEncoder().encode(SAMPLE_IFC);
    const base64 = 55_000_000_000n; // > 50 GiB
    const scanner = new UnboundedStreamScanner(false);
    try {
      let entityCount = 0;
      let oversizedIdCount = 0;
      const spatialIds = [];
      const spatialKinds = [];
      const spatialNames = [];
      const spatialElevs = [];
      const aggEdges = [];
      const containCounts = new Map();
      const blocks = [];
      const prodIds = [];
      const prodRepMaps = [];
      const prodPoints = [];

      for (let off = 0; off < bytes.length; off += 19) {
        const piece = bytes.subarray(off, Math.min(bytes.length, off + 19));
        const abs = base64 + BigInt(off);
        const out = scanner.pushChunk(piece, Number(abs & 0xffffffffn), Number(abs >> 32n));
        entityCount += out.entityCount;
        oversizedIdCount += out.oversizedIdCount;
        spatialIds.push(...out.spatialNodeIds);
        spatialKinds.push(...out.spatialNodeKinds);
        spatialNames.push(...out.spatialNodeNames);
        spatialElevs.push(...out.spatialNodeElevations);
        for (let i = 0; i < out.aggParents.length; i++) aggEdges.push([out.aggParents[i], out.aggChildren[i]]);
        for (let i = 0; i < out.spatialContainIds.length; i++) {
          const sid = out.spatialContainIds[i];
          containCounts.set(sid, (containCounts.get(sid) ?? 0) + out.spatialContainCounts[i]);
        }
        for (let i = 0; i < out.blockMinIds.length; i++) {
          const start = BigInt(out.blockStartLo[i]) | (BigInt(out.blockStartHi[i]) << 32n);
          blocks.push({ min: out.blockMinIds[i], max: out.blockMaxIds[i], start });
        }
        prodIds.push(...out.prodIds);
        prodRepMaps.push(...out.prodRepMapIds);
        prodPoints.push(...out.prodPoints);
      }

      const tail = scanner.finish();
      assert.equal(tail.truncatedEof, false);
      for (let i = 0; i < tail.blockMinIds.length; i++) {
        const start = BigInt(tail.blockStartLo[i]) | (BigInt(tail.blockStartHi[i]) << 32n);
        blocks.push({ min: tail.blockMinIds[i], max: tail.blockMaxIds[i], start });
      }

      assert.equal(entityCount, 22);
      assert.equal(oversizedIdCount, 1);
      assert.deepEqual(spatialIds, [1, 6, 7, 8]);
      assert.deepEqual(spatialKinds, [1, 2, 3, 4]);
      assert.deepEqual(spatialNames, ["Tower'A", 'Campus', 'Bldg 1', 'Level 1']);
      assert.ok(Math.abs(spatialElevs[3] - 3.5) < 1e-9);
      assert.deepEqual(aggEdges, [[1, 6], [6, 7], [7, 8]]);
      assert.equal(containCounts.get(8), 1);
      assert.deepEqual(prodIds, [30]);
      assert.deepEqual(prodRepMaps, [20]);
      assert.deepEqual(prodPoints, Array(9).fill(NaN), 'the points of a map are not in the frame of the product');
      assert.equal(blocks[0].start, base64 + BigInt(SAMPLE_IFC.indexOf('#1=IFCPROJECT')));
    } finally {
      scanner.free();
    }

    // Truncated EOF must set truncatedEof = true on finish().
    const trunc = new UnboundedStreamScanner(true);
    try {
      trunc.pushChunk(new TextEncoder().encode("#1=IFCWALL('unterminated"), 0, 0);
      assert.equal(trunc.finish().truncatedEof, true);
    } finally {
      trunc.free();
    }
  });
});
