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

function packU32Slices(...slices) {
  let total = 0;
  for (const s of slices) total += 1 + s.length;
  const out = new Uint32Array(total);
  let at = 0;
  for (const s of slices) {
    out[at++] = s.length;
    out.set(s, at);
    at += s.length;
  }
  return out;
}

const EMPTY_F64 = new Float64Array(0);
const EMPTY_U32 = new Uint32Array(0);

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

  it('scanEntityIndexShard interns typeIndices and typeStrings only when asked', async () => {
    const api = await loadApi();
    try {
      const bytes = new TextEncoder().encode(SAMPLE_IFC);
      const plain = api.scanEntityIndexShard(bytes, 0, bytes.byteLength);
      assert.equal(plain.typeIndices, undefined, 'the whole-file sharded load does not pay for type columns');
      assert.equal(plain.typeStrings, undefined);
      assert.ok(plain.malformedStarts instanceof Uint32Array, 'malformedStarts must be Uint32Array');
      assert.equal(plain.malformedStarts.length, 0);
      const shard = api.scanEntityIndexShard(bytes, 0, bytes.byteLength, true);
      assert.deepEqual(Array.from(shard.ids), Array.from(plain.ids), 'interning leaves the record columns unchanged');
      assert.deepEqual(Array.from(shard.starts), Array.from(plain.starts));
      assert.deepEqual(Array.from(shard.classes), Array.from(plain.classes));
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
      assert.equal(byId.get(41), 'IFCWALL');
      assert.equal(byId.get(60), 'IFCWALLTYPE');
    } finally {
      api.free();
    }
  });

  it('scanEntityIndexShard reports the record a window cut, whose string text then scans as records', async () => {
    const api = await loadApi();
    try {
      // A window that ends after the string but before the record's `)`: the
      // scanner drops #2 and re-hunts inside it, finding #3 in the string.
      const text = "#1=IFCWALL($);\n#2=IFCLABELLIST('a #3=IFCWALL($); b',(";
      const bytes = new TextEncoder().encode(text);
      const shard = api.scanEntityIndexShard(bytes, 0, bytes.byteLength);
      assert.deepEqual(Array.from(shard.malformedStarts), [text.indexOf('#2=')]);
      assert.ok(Array.from(shard.ids).includes(3), 'the string text scans as a record; the host must refuse this window');
    } finally {
      api.free();
    }
  });

  it('sparsePrepass executes stages 0-3 with miss tracking, absent suppression, and placement-bounds refusal', async () => {
    const api = await loadApi();
    try {
      const bytes = new TextEncoder().encode(SAMPLE_IFC);
      const shard = api.scanEntityIndexShard(bytes, 0, bytes.byteLength, true);
      const spans = new Map();
      for (let i = 0; i < shard.ids.length; i++) {
        spans.set(shard.ids[i], [shard.starts[i], shard.lengths[i]]);
      }
      const header = bytes.subarray(0, shard.starts[0]);
      // Stage 0 fails loudly when no sparse session is active (matching Stages 1-3).
      assert.throws(
        () => api.sparsePrepass(0, packU32Slices(Uint32Array.of(12), Uint32Array.of(5)), EMPTY_F64),
        /no sparse session/,
      );
      api.sparseBegin(header, 0);

      const installIds = (ids) => {
        const present = ids.filter((id) => spans.has(id));
        const triples = new Uint32Array(present.length * 3);
        let at = 0;
        for (const id of present) {
          const [start, len] = spans.get(id);
          triples[at++] = id;
          triples[at++] = start;
          triples[at++] = len;
        }
        if (present.length > 0) api.sparseInstall(triples, bytes);
      };

      // Stage 0: sparsePrepass(0) expands only requested slots and honors sparseMarkAbsent.
      installIds([12]);
      assert.deepEqual(
        Array.from(api.sparsePrepass(0, packU32Slices(Uint32Array.of(12), Uint32Array.of(5, 6)), EMPTY_F64)),
        [6, 99999],
      );
      api.sparseMarkAbsent(Uint32Array.of(99999));
      assert.deepEqual(
        Array.from(api.sparsePrepass(0, packU32Slices(Uint32Array.of(12), Uint32Array.of(5, 6)), EMPTY_F64)),
        [6],
      );

      // Stage 1 without an explicit IfcProject id refuses sparse pre-pass instead of
      // scanning the partial arena or silently defaulting to metres (unitScale = 1.0).
      const noProjectStage1 = api.sparsePrepass(
        1,
        packU32Slices(
          Uint32Array.of(0, 0, 1, 7, shard.ids.length, shard.ids.length, 0),
          Uint32Array.of(41),
          EMPTY_U32,
          Uint32Array.of(7),
          Uint32Array.of(30),
          EMPTY_U32,
        ),
        EMPTY_F64,
      );
      assert.equal(noProjectStage1.misses.length, 0);
      assert.match(noProjectStage1.sparseFacts.unsupported, /missing IfcProject id/);

      // Stage 1 before installing #1/#7 reports BOTH #1 and #7 as misses and does not
      // prematurely refuse placement fallback while misses are still outstanding.
      const missStage1 = api.sparsePrepass(
        1,
        packU32Slices(
          Uint32Array.of(1, 1, 1, 7, shard.ids.length, shard.ids.length, 1),
          Uint32Array.of(41),
          Uint32Array.of(1),
          Uint32Array.of(7),
          Uint32Array.of(30),
          EMPTY_U32,
        ),
        EMPTY_F64,
      );
      assert.ok(missStage1.misses.includes(1), 'missing project #1 reported in misses');
      assert.ok(missStage1.misses.includes(7), 'missing site #7 reported in misses');
      assert.ok(missStage1.misses.includes(41), 'missing RTC candidate #41 reported in misses');
      assert.ok(missStage1.misses.includes(30), 'missing colour map #30 reported in misses');
      assert.equal(missStage1.sparseFacts.unsupported, undefined, 'misses must not trigger premature placement-fallback refusal');

      // Install everything EXCEPT #20 and #25 (the geometry targets of #11 and #22),
      // and omit #61 initially so Stage 3 miss reporting is exercised too.
      installIds(Array.from(shard.ids).filter((id) => id !== 12 && id !== 20 && id !== 25 && id !== 61));

      // When rtc_candidate_ids yields 0 usable samples:
      // - allowPlacementFallback=false leaves unsupported unset (host may expand more candidates)
      // - allowPlacementFallback=true refuses sparse pre-pass so host falls back to whole-file scan
      const zeroNoFallback = api.sparsePrepass(
        1,
        packU32Slices(
          Uint32Array.of(1, 1, 1, 7, shard.ids.length, shard.ids.length, 0),
          Uint32Array.of(7),
          Uint32Array.of(1),
          Uint32Array.of(7),
          Uint32Array.of(30),
          EMPTY_U32,
        ),
        EMPTY_F64,
      );
      assert.equal(zeroNoFallback.misses.length, 0);
      assert.equal(zeroNoFallback.rtcSampleCount, 0);
      assert.equal(zeroNoFallback.sparseFacts.unsupported, undefined);

      const zeroWithFallback = api.sparsePrepass(
        1,
        packU32Slices(
          Uint32Array.of(1, 1, 1, 7, shard.ids.length, shard.ids.length, 1),
          Uint32Array.of(7),
          Uint32Array.of(1),
          Uint32Array.of(7),
          Uint32Array.of(30),
          EMPTY_U32,
        ),
        EMPTY_F64,
      );
      assert.equal(zeroWithFallback.misses.length, 0);
      assert.equal(zeroWithFallback.rtcSampleCount, 0);
      assert.match(zeroWithFallback.sparseFacts.unsupported, /placement-bounds RTC fallback/);

      const stage1 = api.sparsePrepass(
        1,
        packU32Slices(
          Uint32Array.of(1, 1, 1, 7, shard.ids.length, shard.ids.length, 1),
          Uint32Array.of(41),
          Uint32Array.of(1),
          Uint32Array.of(7),
          Uint32Array.of(30),
          EMPTY_U32,
        ),
        EMPTY_F64,
      );
      assert.equal(stage1.misses.length, 0);
      assert.equal(stage1.sparseFacts.unsupported, undefined);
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
      const stage2 = api.sparsePrepass(
        2,
        packU32Slices(
          Uint32Array.of(0),
          Uint32Array.of(11, 22, 52),
          Uint32Array.of(30),
          Uint32Array.of(50),
          Uint32Array.of(49),
          Uint32Array.of(47),
          EMPTY_U32,
          EMPTY_U32,
          EMPTY_U32,
          EMPTY_U32,
        ),
        Float64Array.of(stage1.meta.planeAngleToRadians ?? 1.0),
      );
      assert.equal(stage2.misses.length, 0, `unexpected Stage 2 misses: ${Array.from(stage2.misses)}`);
      assert.deepEqual(Array.from(stage2.styles.styleIds).sort((a, b) => a - b), [20, 41, 45, 48]);
      assert.deepEqual(Array.from(stage2.styles.voidKeys), [41]);
      assert.deepEqual(Array.from(stage2.styles.voidValues), [46]);
      assert.ok(stage2.styles.materialElementIds.includes(41), 'wall #41 acquires material colour from #49/#50');
      assert.equal(stage2.columns.type, 'prepass-columns');

      // Stage 2 reports a miss when a requested styled item (#99998) is uninstalled.
      const missStage2 = api.sparsePrepass(
        2,
        packU32Slices(
          Uint32Array.of(0),
          Uint32Array.of(99998),
          EMPTY_U32, EMPTY_U32, EMPTY_U32, EMPTY_U32, EMPTY_U32, EMPTY_U32, EMPTY_U32, EMPTY_U32,
        ),
        Float64Array.of(stage1.meta.planeAngleToRadians ?? 1.0),
      );
      assert.ok(missStage2.misses.includes(99998), 'uninstalled styled item reported in Stage 2 misses');

      // Stage 3 before installing #61 reports #61 as a miss.
      const missStage3 = api.sparsePrepass(
        3,
        packU32Slices(Uint32Array.of(60), EMPTY_U32, EMPTY_U32),
        Float64Array.of(stage1.meta.unitScale, stage1.meta.planeAngleToRadians ?? 1.0),
      );
      assert.ok(missStage3.misses.includes(61), 'missing RepresentationMap #61 reported in Stage 3 misses');

      // After installing #61, orphan IfcWallType #60 emits a real type job.
      installIds([61]);
      const stage3 = api.sparsePrepass(
        3,
        packU32Slices(Uint32Array.of(60), EMPTY_U32, EMPTY_U32),
        Float64Array.of(stage1.meta.unitScale, stage1.meta.planeAngleToRadians ?? 1.0),
      );
      assert.equal(stage3.misses.length, 0);
      assert.deepEqual(Array.from(stage3.typeJobIds), [60]);
      assert.equal(stage3.omittedTypeRecords, 0);

      // Malformed stage, truncated packed payload, or post-sparseEnd Stage 0 fails loudly.
      assert.throws(() => api.sparsePrepass(99, EMPTY_U32, EMPTY_F64), /unknown stage/);
      assert.throws(() => api.sparsePrepass(0, Uint32Array.of(5, 1), EMPTY_F64), /out of bounds/);
      api.sparseEnd();
      assert.throws(
        () => api.sparsePrepass(0, packU32Slices(Uint32Array.of(12), Uint32Array.of(5)), EMPTY_F64),
        /no sparse session/,
      );
    } finally {
      api.free();
    }
  });

  it('refuses projects in different units, which only the whole-file pre-pass can place (#14634)', async () => {
    const other = (prefix) => SAMPLE_IFC.replace('ENDSEC;\nEND-ISO', [
      "#70=IFCPROJECT('0000000000000000000070',$,'P2',$,$,$,$,(#40),#72);",
      `#71=IFCSIUNIT(*,.LENGTHUNIT.,${prefix},.METRE.);`, '#72=IFCUNITASSIGNMENT((#71));', 'ENDSEC;\nEND-ISO',
    ].join('\n'));
    for (const [prefix, refusal] of [['$', 'projects in different units'], ['.MILLI.', undefined]]) {
      const api = await loadApi();
      try {
        const bytes = new TextEncoder().encode(other(prefix));
        const shard = api.scanEntityIndexShard(bytes, 0, bytes.byteLength, true);
        api.sparseBegin(bytes.subarray(0, shard.starts[0]), 0);
        const install = (wanted) => api.sparseInstall(
          Uint32Array.from(Array.from(shard.ids).flatMap((id, i) => (wanted(id) ? [id, shard.starts[i], shard.lengths[i]] : []))), bytes,
        );
        const stage1 = () => api.sparsePrepass(1, packU32Slices(
          // The header's tail names the projects after the first.
          Uint32Array.of(1, 1, 1, 7, shard.ids.length, shard.ids.length, 0, 70),
          Uint32Array.of(41), Uint32Array.of(1), Uint32Array.of(7), EMPTY_U32, EMPTY_U32,
        ), EMPTY_F64);
        install((id) => id < 70);
        const missing = stage1();
        assert.ok(missing.misses.includes(70), 'the second project is asked for like any other record');
        assert.equal(missing.sparseFacts.unsupported, undefined, 'nothing is refused while records are missing');
        install((id) => id >= 70);
        const complete = stage1();
        assert.equal(complete.misses.length, 0);
        assert.equal(complete.sparseFacts.unsupported, refusal);
      } finally {
        api.free();
      }
    }
  });

  it('reports an unknown unit prefix once, however often the units are read (#14565)', async () => {
    const api = await loadApi();
    const warn = console.warn;
    const warnings = [];
    console.warn = (message) => warnings.push(message);
    try {
      const bytes = new TextEncoder().encode(SAMPLE_IFC.replace('.MILLI.', '.BANANA.'));
      const shard = api.scanEntityIndexShard(bytes, 0, bytes.byteLength, true);
      api.sparseBegin(bytes.subarray(0, shard.starts[0]), 0);
      const install = (wanted) => api.sparseInstall(
        Uint32Array.from(Array.from(shard.ids).flatMap((id, i) => (wanted(id) ? [id, shard.starts[i], shard.lengths[i]] : []))), bytes,
      );
      const readUnits = () => api.sparsePrepass(1, packU32Slices(
        Uint32Array.of(1, 1, 1, 7, shard.ids.length, shard.ids.length, 0),
        Uint32Array.of(41), Uint32Array.of(1), Uint32Array.of(7), EMPTY_U32, EMPTY_U32,
      ), EMPTY_F64);
      install((id) => id !== 7);
      assert.ok(readUnits().misses.includes(7), 'the first attempt lacks the site');
      install((id) => id === 7);
      assert.equal(readUnits().misses.length, 0);
      readUnits();
      for (let run = 0; run < 2; run++) {
        api.sparsePrepass(2, packU32Slices(Uint32Array.of(0), ...Array(9).fill(EMPTY_U32)), Float64Array.of(1));
      }
      assert.deepEqual(warnings, [], 'nothing is said before sparse pre-pass commits');
      // Aborting after stage 2 (fallback to whole-file pre-pass) drops held warnings rather than repeating them.
      api.sparseEnd();
      assert.deepEqual(warnings, []);

      // A committed sparse pre-pass emits the warning once, even if commit is called again.
      api.sparseBegin(bytes.subarray(0, shard.starts[0]), 0);
      install(() => true);
      assert.equal(readUnits().misses.length, 0);
      api.sparsePrepass(4, EMPTY_U32, EMPTY_F64);
      api.sparsePrepass(4, EMPTY_U32, EMPTY_F64);
      assert.equal(warnings.length, 1, warnings.join('\n'));
      assert.match(warnings[0], /Unrecognized SI prefix "BANANA" on unit #2/);
    } finally {
      console.warn = warn;
      api.free();
    }
  });
});
