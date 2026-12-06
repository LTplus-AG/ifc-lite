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
  "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#40),#3);",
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
  "#12=IFCWALL('0000000000000000000012',$,'W',$,$,#6,#99999,$);",
  '#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,100.,200.);',
  // Non-fill curve style referencing #25 (not installed during Stage 2) to prove
  // fill_style_from_styled_item checks attr 1 before decoding attr 0.
  '#21=IFCCURVESTYLE($,$,$,#8);',
  '#22=IFCSTYLEDITEM(#25,(#21),$);',
  '#25=IFCPOLYLINE((#4));',
  // Indexed colour map targeting #45 (inverse edge in Stage 1).
  '#30=IFCINDEXEDCOLOURMAP(#45,$,#31,(1));',
  '#31=IFCCOLOURRGBLIST(((0.,1.,0.)));',
  // Real body wall #41 + void #47 + material association #49.
  "#40=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);",
  "#41=IFCWALL('0000000000000000000041',$,'BodyWall',$,$,#6,#42,$);",
  '#42=IFCPRODUCTDEFINITIONSHAPE($,$,(#43));',
  "#43=IFCSHAPEREPRESENTATION(#40,'Body','Tessellation',(#45));",
  '#44=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1000.,0.,0.),(0.,1000.,0.)));',
  '#45=IFCTRIANGULATEDFACESET(#44,$,$,((1,2,3)),$);',
  "#46=IFCOPENINGELEMENT('0000000000000000000046',$,'Op',$,$,#6,$,$);",
  "#47=IFCRELVOIDSELEMENT('0000000000000000000047',$,$,$,#41,#46);",
  "#48=IFCMATERIAL('Concrete',$,$);",
  "#49=IFCRELASSOCIATESMATERIAL('0000000000000000000049',$,$,$,(#41),#48);",
  '#50=IFCMATERIALDEFINITIONREPRESENTATION($,$,(#51),#48);',
  "#51=IFCSTYLEDREPRESENTATION(#40,$,$,(#52));",
  '#52=IFCSTYLEDITEM($,(#10),$);',
  // Orphan IfcWallType #60 with an unreferenced RepresentationMap #61 for Stage 3.
  "#60=IFCWALLTYPE('0000000000000000000060',$,'OrphanType',$,$,$,(#61),$,$,.SOLIDWALL.);",
  '#61=IFCREPRESENTATIONMAP(#5,#43);',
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
      assert.equal(byId.get(60), 'IFCWALLTYPE');
    } finally {
      api.free();
    }
  });

  it('sparseExpandRecordAttrs and Stages 1-3 resolve meta, styles, columns, inverse edges, misses, and orphan type jobs', async () => {
    const api = await loadApi();
    try {
      const bytes = new TextEncoder().encode(SAMPLE_IFC);
      const shard = api.scanEntityIndexShard(bytes, 0, bytes.byteLength);
      const headerEnd = SAMPLE_IFC.indexOf('#1=');
      const header = bytes.subarray(0, headerEnd);

      api.sparseBegin(header, 1024 * 1024);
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
      assert.deepEqual(
        Array.from(api.sparseExpandRecordAttrs(Uint32Array.of(12), Uint32Array.of(5, 6))),
        [6, 99999],
      );
      api.sparseMarkAbsent(Uint32Array.of(99999));
      assert.deepEqual(
        Array.from(api.sparseExpandRecordAttrs(Uint32Array.of(12), Uint32Array.of(5, 6))),
        [6],
      );

      // Stage 1 before installing #1/#7 reports BOTH #1 and #7 as misses.
      const missStage1 = api.sparsePrepassMetaAndFacts(
        1, 7, Uint32Array.of(41), Uint32Array.of(1), Uint32Array.of(7),
        Uint32Array.of(30), new Uint32Array(0),
        shard.ids.length, shard.ids.length, undefined, false,
      );
      assert.ok(missStage1.misses.includes(1), 'missing project #1 reported in misses');
      assert.ok(missStage1.misses.includes(7), 'missing site #7 reported in misses');
      assert.ok(missStage1.misses.includes(41), 'missing RTC candidate #41 reported in misses');
      assert.ok(missStage1.misses.includes(30), 'missing colour map #30 reported in misses');

      // Install everything EXCEPT #20 and #25 (the geometry targets of #11 and #22),
      // and omit #61 initially so Stage 3 miss reporting is exercised too.
      installIds(Array.from(shard.ids).filter((id) => id !== 12 && id !== 20 && id !== 25 && id !== 61));

      const stage1 = api.sparsePrepassMetaAndFacts(
        1, 7, Uint32Array.of(41), Uint32Array.of(1), Uint32Array.of(7),
        Uint32Array.of(30), new Uint32Array(0),
        shard.ids.length, shard.ids.length, undefined, true,
      );
      assert.equal(stage1.misses.length, 0);
      assert.ok(Math.abs(stage1.meta.unitScale - 0.001) < 1e-9, `expected mm unitScale 0.001, got ${stage1.meta.unitScale}`);
      assert.equal(stage1.rtcSampleCount, 1, 'one usable body wall sampled');
      assert.equal(stage1.rtcResolved, false, 'fewer than 50 usable samples');
      assert.ok(stage1.sparseFacts.preamble.byteLength > header.byteLength);
      assert.deepEqual(Array.from(stage1.sparseFacts.inverseTargets), [45]);
      assert.deepEqual(Array.from(stage1.sparseFacts.inverseReferrers), [30]);

      // Stage 2: neither #20 (surface-styled item) nor #25 (curve-styled item)
      // is installed; fill_style_from_styled_item checks attr 1 first, so
      // Stage 2 must finish with ZERO misses while resolving styles, voids,
      // and material colours.
      const stage2 = api.sparsePrepassStylesAndColumns(
        Uint32Array.of(11, 22, 52), Uint32Array.of(30), Uint32Array.of(50), Uint32Array.of(49),
        Uint32Array.of(47), new Uint32Array(0), new Uint32Array(0), new Uint32Array(0),
        new Uint32Array(0), false, stage1.meta.planeAngleToRadians ?? 1.0,
      );
      assert.equal(stage2.misses.length, 0, `unexpected Stage 2 misses: ${Array.from(stage2.misses)}`);
      assert.deepEqual(Array.from(stage2.styles.styleIds).sort((a, b) => a - b), [20, 41, 45, 48]);
      assert.deepEqual(Array.from(stage2.styles.voidKeys), [41]);
      assert.deepEqual(Array.from(stage2.styles.voidValues), [46]);
      assert.ok(stage2.styles.materialElementIds.includes(41), 'wall #41 acquires material colour from #49/#50');
      assert.equal(stage2.columns.type, 'prepass-columns');

      // Stage 2 reports a miss when a requested styled item (#99998) is uninstalled.
      const missStage2 = api.sparsePrepassStylesAndColumns(
        Uint32Array.of(99998), new Uint32Array(0), new Uint32Array(0), new Uint32Array(0),
        new Uint32Array(0), new Uint32Array(0), new Uint32Array(0), new Uint32Array(0),
        new Uint32Array(0), false, stage1.meta.planeAngleToRadians ?? 1.0,
      );
      assert.ok(missStage2.misses.includes(99998), 'uninstalled styled item reported in Stage 2 misses');

      // Stage 3 before installing #61 reports #61 as a miss.
      const missStage3 = api.sparsePrepassTypeJobs(
        Uint32Array.of(60), new Uint32Array(0), new Uint32Array(0),
        stage1.meta.unitScale, stage1.meta.planeAngleToRadians ?? 1.0,
      );
      assert.ok(missStage3.misses.includes(61), 'missing RepresentationMap #61 reported in Stage 3 misses');

      // After installing #61, orphan IfcWallType #60 emits a real type job.
      installIds([61]);
      const stage3 = api.sparsePrepassTypeJobs(
        Uint32Array.of(60), new Uint32Array(0), new Uint32Array(0),
        stage1.meta.unitScale, stage1.meta.planeAngleToRadians ?? 1.0,
      );
      assert.equal(stage3.misses.length, 0);
      assert.deepEqual(Array.from(stage3.typeJobIds), [60]);
      assert.equal(stage3.omittedTypeRecords, 0);
    } finally {
      api.free();
    }
  });
});
