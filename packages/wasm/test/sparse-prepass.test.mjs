/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';

const packageDir = dirname(dirname(fileURLToPath(import.meta.url)));
const wasmPath = join(packageDir, 'pkg', 'ifc-lite_bg.wasm');
const wasmJsPath = join(packageDir, 'pkg', 'ifc-lite.js');

const SAMPLE_IFC = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('sparse.ifc','',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#3);",
  '#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
  '#3=IFCUNITASSIGNMENT((#2));',
  '#4=IFCCARTESIANPOINT((0.,0.,0.));',
  '#5=IFCAXIS2PLACEMENT3D(#4,$,$);',
  '#6=IFCLOCALPLACEMENT($,#5);',
  "#7=IFCSITE('0000000000000000000007',$,'S',$,$,#6,$,$,.ELEMENT.,$,$,$,$,$);",
  '#8=IFCCOLOURRGB($,1.,0.,0.);',
  '#9=IFCSURFACESTYLERENDERING(#8,0.,$,$,$,$,$,$,.NOTDEFINED.);',
  "#10=IFCSURFACESTYLE('Red',.BOTH.,(#9));",
  '#11=IFCSTYLEDITEM(#20,(#10),$);',
  '#12=IFCWALL(\'0000000000000000000012\',$,\'W\',$,$,#6,#99999,$);',
  '#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,100.,200.);',
  'ENDSEC;',
  'END-ISO-10303-21;',
].join('\n');

describe('sparse pre-pass WASM APIs', { skip: !existsSync(wasmPath) }, () => {
  async function loadApi() {
    const mod = await import(pathToFileURL(wasmJsPath).href);
    mod.initSync({ module: readFileSync(wasmPath) });
    return new mod.IfcAPI();
  }

  it('scanEntityIndexShard emits interned typeIndices and typeStrings matching record keywords', async () => {
    const api = await loadApi();
    try {
      const bytes = new TextEncoder().encode(SAMPLE_IFC);
      const shard = api.scanEntityIndexShard(bytes, 0, bytes.byteLength);
      assert.ok(shard.typeIndices instanceof Uint16Array, 'typeIndices must be Uint16Array');
      assert.ok(Array.isArray(shard.typeStrings), 'typeStrings must be Array');
      assert.equal(shard.typeIndices.length, shard.ids.length);
      const byId = new Map();
      for (let i = 0; i < shard.ids.length; i++) {
        byId.set(shard.ids[i], shard.typeStrings[shard.typeIndices[i]]);
      }
      assert.equal(byId.get(1), 'IFCPROJECT');
      assert.equal(byId.get(7), 'IFCSITE');
      assert.equal(byId.get(11), 'IFCSTYLEDITEM');
      assert.equal(byId.get(12), 'IFCWALL');
    } finally {
      api.free();
    }
  });

  it('sparseExpandRecordAttrs follows selected slots, respects mark_absent, and sparse pre-pass stages resolve meta/styles/type-jobs', async () => {
    const api = await loadApi();
    try {
      const bytes = new TextEncoder().encode(SAMPLE_IFC);
      const shard = api.scanEntityIndexShard(bytes, 0, bytes.byteLength);
      const headerEnd = SAMPLE_IFC.indexOf('#1=');
      const header = bytes.subarray(0, headerEnd);

      api.sparseBegin(header, 1024 * 1024);
      // Install only #12 (IFCWALL referencing #6 and dangling #99999) first.
      const rowOf = (id) => {
        for (let i = 0; i < shard.ids.length; i++) if (shard.ids[i] === id) return i;
        return -1;
      };
      const installIds = (ids) => {
        const spans = new Uint32Array(ids.length * 3);
        let at = 0;
        for (const id of ids) {
          const r = rowOf(id);
          assert.ok(r >= 0, `expected id #${id}`);
          spans[at++] = id;
          spans[at++] = shard.starts[r];
          spans[at++] = shard.lengths[r];
        }
        api.sparseInstall(spans, bytes);
      };

      installIds([12]);
      // Slot 5 = ObjectPlacement (#6), Slot 6 = Representation (#99999 dangling)
      assert.deepEqual(Array.from(api.sparseExpandRecordAttrs(Uint32Array.of(12), Uint32Array.of(5, 6))), [6, 99999]);
      api.sparseMarkAbsent(Uint32Array.of(99999));
      // After marking #99999 absent, only #6 remains missing!
      assert.deepEqual(Array.from(api.sparseExpandRecordAttrs(Uint32Array.of(12), Uint32Array.of(5, 6))), [6]);

      // Calling Stage 1 before installing #1/#7 reports #1 and #7 as misses.
      const missStage1 = api.sparsePrepassMetaAndFacts(
        1, 7, Uint32Array.of(1), Uint32Array.of(7),
        new Uint32Array(0), new Uint32Array(0),
        shard.ids.length, shard.ids.length, undefined, false,
      );
      assert.ok(missStage1.misses.includes(1) || missStage1.misses.includes(7), 'missing project/site reported in misses');

      // Install all records and verify Stage 1, Stage 2, and Stage 3 complete with zero misses.
      installIds(Array.from(shard.ids).filter((id) => id !== 12));
      const stage1 = api.sparsePrepassMetaAndFacts(
        1, 7, Uint32Array.of(1), Uint32Array.of(7),
        new Uint32Array(0), new Uint32Array(0),
        shard.ids.length, shard.ids.length, undefined, true,
      );
      assert.equal(stage1.misses.length, 0);
      assert.ok(Math.abs(stage1.meta.unitScale - 0.001) < 1e-9, `expected mm unitScale 0.001, got ${stage1.meta.unitScale}`);
      assert.ok(stage1.sparseFacts.preamble.byteLength > header.byteLength);

      const stage2 = api.sparsePrepassStylesAndColumns(
        Uint32Array.of(11), new Uint32Array(0), new Uint32Array(0), new Uint32Array(0),
        new Uint32Array(0), new Uint32Array(0), new Uint32Array(0), new Uint32Array(0),
        new Uint32Array(0), false, stage1.meta.planeAngleToRadians ?? 1.0,
      );
      assert.equal(stage2.misses.length, 0);
      assert.deepEqual(Array.from(stage2.styles.styleIds), [20]);

      const stage3 = api.sparsePrepassTypeJobs(new Uint32Array(0), new Uint32Array(0), new Uint32Array(0));
      assert.equal(stage3.misses.length, 0);
      assert.equal(stage3.typeJobIds.length, 0);
      assert.equal(stage3.omittedTypeRecords, 0);
    } finally {
      api.free();
    }
  });
});
