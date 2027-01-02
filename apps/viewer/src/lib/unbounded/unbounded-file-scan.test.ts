/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { IfcParser } from '@ifc-lite/parser';
import { EntityBlockIndex } from './entity-block-index.js';
import { findStepRecordInBlock, findStepRecordsInBlock, readStepPreamble, scanStepRecordsBytesWithState, splitStepArgs } from './step-record-decode.js';
import { addPlacementElevations } from './storey-placement-elevation.js';
import { detectUnitsFromHeadTail } from './step-unit-decode.js';
import { selectDemandTiles } from './unbounded-demand-scheduler.js';
import { scanTransfers } from './unbounded-scan-protocol.js';
import { buildSpatialHierarchyFacade, SPATIAL_STOREY } from './unbounded-spatial-tree.js';
import { verifyFileStripeHashes } from './unbounded-stripe-hash.js';

const enc = new TextEncoder();
const header = "ISO-10303-21;HEADER;FILE_DESCRIPTION(('Étage'' DATA;'),'2;1');" +
  "FILE_SCHEMA(('IFC4'));ENDSEC;/* DATA; */DATA /* records */;";
const end = 'ENDSEC;END-ISO-10303-21;';
const model = [
  '#1=IFCCARTESIANPOINT((12000.,20.,30.));',
  '#2=IFCAXIS2PLACEMENT3D(#1,$,$);',
  '#3=IFCLOCALPLACEMENT($,#2);',
  "#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);",
  '#5=IFCMAPPEDITEM(#500,#6);',
  "#7=IFCSHAPEREPRESENTATION(#4,'Body',$,(#5));",
  '#8=IFCPRODUCTDEFINITIONSHAPE($,$,(#7));',
  '#500=IFCREPRESENTATIONMAP(#2,#9);',
  "#10=IFCSITE($,$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);",
  "#11=IFCBUILDINGSTOREY($,$,'Storey',$,$,$,$,$,.ELEMENT.,3.);",
  '#12=IFCRELAGGREGATES($,$,$,$,#10,(#11));',
  '#13=IFCRELCONTAINEDINSPATIALSTRUCTURE($,$,$,$,(#20),#11);',
  "#20=IFCWALL('0123456789abcdefghijkl',$,'Wall',$,$,#3,#8,$);",
  '#21=IFCRELDEFINESBYPROPERTIES($,$,$,$,(#20),#30);',
].join('\n');

describe('STEP window protocol (#13165)', () => {
  it('retains exact header bytes and ignores quoted or commented DATA markers', () => {
    assert.deepEqual(readStepPreamble(enc.encode(header + model)), enc.encode(header));
    assert.throws(() => readStepPreamble(enc.encode("HEADER;NAME('DATA;');ENDSEC;/* DATA; */")), /DATA/);
  });

  it('keeps PAGE apostrophes inside STEP literals through preamble, units and hydration', () => {
    const preamble = "\uFEFFISO-10303-21;HEADER;FILE_DESCRIPTION(('A\\S\\';DATA;'),'2;1');" +
      "FILE_SCHEMA(('IFC2X3'));ENDSEC;DATA('part',('IFC2X3'));";
    const name = "'5\\S\\',;/*text*/'";
    const bytes = enc.encode(preamble + "#1=IFCDOCUMENTREFERENCE($," + name + ",'5\\S\\'');" + end);
    assert.deepEqual(readStepPreamble(bytes), enc.encode(preamble));
    assert.equal(detectUnitsFromHeadTail(bytes, new Uint8Array()).schema, 'IFC2X3');
    const record = findStepRecordInBlock(bytes, 1);
    assert.ok(record);
    assert.deepEqual(splitStepArgs(record.body), ['$', name, "'5\\S\\''"]);
  });

  it('carries a STEP PAGE operand across every split without inventing records (#13165 r4906046594)', () => {
    const literal = "'x\\S\\';#42=IFCWALL();'";
    const input = enc.encode(literal + ';#43=IFCWALL();');
    for (const split of [5, 4, 3]) {
      const seen: number[] = [];
      const onRecord = ({ expressId }: { expressId: number }) => { seen.push(expressId); };
      const prefix = scanStepRecordsBytesWithState(input.subarray(0, split), { onRecord });
      assert.equal(prefix.endedInQuote, true);
      const end = scanStepRecordsBytesWithState(input.subarray(split), {
        initialInQuote: prefix.endedInQuote, initialPagePrefix: prefix.endedPagePrefix, onRecord,
      });
      assert.deepEqual(seen, [43], 'split at byte ' + split);
      assert.equal(end.endedInQuote, false);
    }
    const seen: number[] = [];
    scanStepRecordsBytesWithState(enc.encode("';#44=IFCWALL();"), {
      initialInQuote: true, initialPagePrefix: new Uint8Array(),
      onRecord: rec => { seen.push(rec.expressId); },
    });
    assert.deepEqual(seen, [44], 'an ordinary closing apostrophe still ends the string');
  });

  it('keeps bounded PAGE context over one-byte slices and ignores decoy units (#13165)', () => {
    const start = enc.encode("'prefix\\S\\");
    const seen: number[] = [];
    const onRecord = ({ expressId }: { expressId: number }) => { seen.push(expressId); };
    let state = scanStepRecordsBytesWithState(start.subarray(0, 7), { onRecord });
    for (const byte of start.subarray(7)) {
      state = scanStepRecordsBytesWithState(Uint8Array.of(byte), {
        initialInQuote: state.endedInQuote, initialPagePrefix: state.endedPagePrefix, onRecord,
      });
      assert.ok(state.endedPagePrefix && state.endedPagePrefix.byteLength <= 3);
    }
    const tail = enc.encode("';#42=IFCSIUNIT(*,.LENGTHUNIT.,.DECA.,.METRE.);');" +
      "#43=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);");
    scanStepRecordsBytesWithState(tail, {
      initialInQuote: state.endedInQuote, initialPagePrefix: state.endedPagePrefix, onRecord,
    });
    assert.deepEqual(seen, [43]);
    assert.equal(detectUnitsFromHeadTail(enc.encode(header), tail, start.subarray(-3)).lengthScale, 0.001);
  });

  it('rejects a decoy unit before PAGE operands even when the first pass ends outside quotes (#13434)', () => {
    const decoy = ';#42=IFCSIUNIT(*,.LENGTHUNIT.,.DECA.,.METRE.);';
    const suffix = decoy + "\\S\\' \\S\\' ');" + '#43=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);' + end;
    const head = enc.encode(header);
    assert.equal(detectUnitsFromHeadTail(head, enc.encode(suffix)).lengthScale, 0.001);
    // The retry must also consume a PAGE apostrophe split across the read boundary.
    const bytes = enc.encode("\\S\\'" + suffix);
    for (const split of [1, 2, 3]) {
      assert.equal(detectUnitsFromHeadTail(head, bytes.subarray(split), bytes.subarray(0, split)).lengthScale, 0.001);
    }
  });

  it('finds DATA and the schema behind an apostrophe that is not doubled', () => {
    const schema = "\nFILE_SCHEMA(('IFC2X3'));";
    const strings: [string, string][] = [
      ["FILE_NAME('Bob's.ifc','2020-01-01',(''),(''),'','','');" + schema, 'IFC2X3'],
      ["FILE_NAME('Rock 'n' roll; DATA;','',(''),(''),'','','');" + schema, 'IFC2X3'],
      ["FILE_NAME('C:/*/Bob's.ifc','',(''),(''),'','','');" + schema, 'IFC2X3'],
      ["FILE_NAME('Bob' /* it's */ s.ifc','',(''),(''),'','','');" + schema, 'IFC2X3'],
      ["FILE_NAME('a','',(''),(''),'','','');" + schema + "\nENDSEC;\nANCHOR;\n<a>='x';\n<b>='y';", 'IFC2X3'],
      // A string that never closes hides what follows it, up to DATA.
      [schema + "FILE_NAME('the Smiths'','',(''),(''),'','','');", 'IFC2X3'],
      [schema + "FILE_NAME('Bob's.ifc);", 'IFC2X3'],
      ["FILE_NAME('a.ifc);" + schema, 'IFC4'],
      ["FILE_SCHEMA(('IFC2X3'", 'IFC4'],
    ];
    for (const [text, schemaName] of strings) {
      for (const data of ['\nENDSEC;\nDATA;', "\r\n ENDSEC ;/* it's 'data', */ data /**/ ;", "\nENDSEC;\nDATA('it',('IFC4'));",
        '\n/* end */ ENDSEC;\nDATA;', '\n /* a *//**/\n\tENDSEC;DATA;']) {
        const preamble = 'ISO-10303-21;\nHEADER;\n' + text + data;
        const file = enc.encode(preamble + "\n#1=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n#2=IFCWALL(', ','a');\n" + end);
        assert.deepEqual(readStepPreamble(file), enc.encode(preamble), text + data);
        const units = detectUnitsFromHeadTail(file, new Uint8Array());
        assert.deepEqual([units.schema, units.lengthScale], [schemaName, 0.001], text + data);
      }
    }
    assert.throws(() => readStepPreamble(enc.encode("HEADER;\nFILE_NAME('Bob's.ifc);\nENDSEC;\n/* DATA;")), /DATA/);
    // Text that only looks like the start of DATA, or like a comment.
    for (const name of ["'a\nENDSEC / ;\nDATA;'", "'Bob'\n/ENDSEC;\nDATA;'", "'a\n/* b'", "'a\n/* b\nc'"]) {
      const preamble = `HEADER;\nFILE_NAME(${name},'');\nENDSEC;\nDATA;`;
      assert.deepEqual(readStepPreamble(enc.encode(preamble + "\n#1=IFCWALL('a');\n")), enc.encode(preamble), name);
    }
  });

  it('reads every record of a block that the scanner indexes behind a damaged one', () => {
    const wall = (id: number, name: string) => `#${id}=IFCWALL('g${id}',$,'${name}',$);\n`;
    const found = (block: string, targets = [1, 2, 3, 4, 5]) => {
      const records = [...findStepRecordsInBlock(enc.encode(block), new Set(targets)).values()];
      for (const rec of records) assert.ok(block.startsWith('#' + rec.expressId, rec.localOffset));
      return records.map(rec => rec.expressId);
    };
    for (const name of ["it's", "rock 'n' roll", "it's (big", "it's /* big", "it's; big", "it's\n#9\nbig", "it'\n#8 s", "it' /* \n#4=IFCWALL('4'); */ s"]) {
      const block = wall(1, 'a') + wall(2, name) + wall(3, 'c') + wall(4, 'd') + wall(5, 'e');
      assert.deepEqual(found(block), [1, 3, 4, 5], name);
      assert.deepEqual(found(block, [5]), [5], name + ', not asked for');
    }
    for (const bad of ["#2=IFC'WALL('b');", "#2=IFCWALL'b');", "#2='IFCWALL('b');", "#2'=IFCWALL('b');", "'", "it's"]) {
      assert.deepEqual(found(wall(1, 'a') + bad + '\n' + wall(3, 'c') + wall(4, 'd')), [1, 3, 4], bad);
    }
    // The apostrophe reads as a doubled quote, so the string ends at the next one.
    const points = '#6=IFCCARTESIANPOINT((0.,0.));\n#7=IFCCARTESIANPOINT((0.,0.));\n';
    assert.deepEqual(found(wall(1, "Smiths'") + points + wall(2, 'b') + wall(3, 'c'), [1, 2, 3, 6, 7]), [3]);
    // Declarations that need no line of their own, and a '' that a writer wrapped.
    assert.deepEqual(found("#1=IFCWALL('it's');#2 =IFCWALL('b');#3/*c*/=IFCWALL('it'\r\n's' /* ' */,$);"), [2, 3]);
  });

  it('reads the units of a damaged tail, wherever the tail starts', () => {
    const unit = '#43=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n';
    const record = "#41=IFCWALL('a; #42=IFCSIUNIT(*,.LENGTHUNIT.,.DECA.,.METRE.); ','b');\n";
    const damaged = "#44=IFCWALL('it's');\n";
    for (const tail of [record + unit, record + damaged + unit, record + unit + damaged, record + damaged + unit + damaged]) {
      const bytes = enc.encode(tail + "#45=IFCWALL('c','d');\n" + end);
      for (let split = 3; split < record.length; split++) {
        const units = detectUnitsFromHeadTail(enc.encode(header), bytes.subarray(split), bytes.subarray(split - 3, split));
        assert.equal(units.lengthScale, 0.001, `${tail} from ${split}`);
      }
    }
  });

  it('reads the units of a tail that starts in a string or holds text that looks like a comment', () => {
    const unit = '#43=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n';
    const wall = (name: string) => `#41=IFCWALL('a','${name}');\n`;
    for (const tail of [
      wall('/* big') + unit, wall('5\\S\\\'') + unit + "ENDSEC;\nDATA('y',('IFC4'));\n#44=IFCWALL($);\n",
      wall('a') + "#44=IFCWALL('it's /* big');\n" + unit,
      wall('a') + unit + "ENDSEC;\nDATA('/* y',('IFC4'));\n", wall('a') + unit + "ENDSEC;\nDATA('5\\S\\'',('IFC4'));\n",
    ]) {
      const bytes = enc.encode(tail + end);
      for (let split = 3; split < tail.indexOf('\n'); split++) {
        const units = detectUnitsFromHeadTail(enc.encode(header), bytes.subarray(split), bytes.subarray(split - 3, split));
        assert.equal(units.lengthScale, 0.001, `${tail} from ${split}`);
      }
    }
  });

  it('transfers aliased columns exactly once without detaching unrelated buffers', () => {
    const ids = Uint32Array.of(1, 42);
    const other = Uint32Array.of(18);
    const payload = { a: ids.subarray(0, 1), b: ids.subarray(1) };
    const copy = structuredClone(payload, { transfer: scanTransfers(payload) });
    assert.equal(ids.byteLength, 0);
    assert.equal(copy.b[0], 42);
    assert.equal(other[0], 18);
  });
});

const wasmPath = new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
const skip = !existsSync(wasmPath) && 'Run pnpm build:wasm to exercise the scanner boundary';

describe('File to OPFS scan batches (#13165)', { skip }, () => {
  async function loadScanner() {
    const wasm = await import('@ifc-lite/wasm');
    wasm.initSync({ module: readFileSync(wasmPath) });
    return import('./unbounded-file-scan.js');
  }

  it('keeps exact blocks, RTC, map IDs, relationship columns, spatial counts and stripe fingerprints', async () => {
    const { scoutFile, scanFile } = await loadScanner();
    const file = new File([header, model, end], 'scan.ifc');
    const scout = await scoutFile(file);
    assert.deepEqual(scout.firstProductIds, Uint32Array.of(20));
    assert.deepEqual(scout.rtcZup, [12000, 20, 30]);
    assert.deepEqual(scout.window0BoundsMin, [0, 0, 0]);
    assert.equal(scout.needsShift, true);
    assert.deepEqual(scout.preamble, enc.encode(header));
    const scan = scanFile(file, scout);
    const first = await scan.next();
    assert.equal(first.done, false);
    const batch = first.value.batch;
    assert.deepEqual(batch.tileProductIds, Uint32Array.of(20));
    assert.deepEqual(batch.tileKeys, Uint32Array.of(1));
    assert.deepEqual(batch.guidIds, Uint32Array.of(20));
    assert.deepEqual(batch.propKeys, Uint32Array.of(20));
    assert.deepEqual(batch.propVals, Uint32Array.of(30));
    structuredClone(batch, { transfer: scanTransfers(batch) });
    const done = await scan.next();
    assert.equal(done.done, true);
    const result = done.value;
    assert.equal(result.totalEntities, 14);
    assert.equal(result.totalProducts, 1);
    assert.deepEqual(result.knownRepMapIds, Uint32Array.of(500));
    assert.equal(result.truncatedRecordCount, 0);
    assert.equal(result.oversizedIdCount, 0);
    assert.equal(result.spatialTree.nodes.find(n => n.expressId === 11)?.parentId, 10);
    assert.equal(result.spatialTree.nodes.find(n => n.expressId === 11)?.containedCount, 1);
    assert.equal((await verifyFileStripeHashes(file, result.stripeHashes)).ok, true);
    const blocks = EntityBlockIndex.fromSerialized(result.blocks);
    const wall = enc.encode(header + model.slice(0, model.indexOf('#20=IFCWALL'))).length;
    assert.ok(blocks.findSpansForId(20).some(s => s.start <= wall && wall < s.start + s.byteLength));
  });

  it('gives a storey without Elevation the height the normal loader gives it (#14578)', async () => {
    const { scoutFile, scanFile } = await loadScanner();
    const storey = (id: number, placement: string, elevation = '$') =>
      `#${id}=IFCBUILDINGSTOREY('${String(id).padStart(22, '0')}',$,'S${id}',$,$,${placement},$,$,.ELEMENT.,${elevation});`;
    const placed = (id: number, point: string) => [
      `#${id}=IFCLOCALPLACEMENT(#1000,#${id + 1});`, `#${id + 1}=IFCAXIS2PLACEMENT3D(#${id + 2},$,$);`, `#${id + 2}=IFCCARTESIANPOINT(${point});`];
    const text = [header,
      '#1=IFCPROJECT(\'0000000000000000000001\',$,\'P\',$,$,$,$,(),#2);', '#2=IFCUNITASSIGNMENT((#3));',
      '#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
      '#4=IFCBUILDING(\'0000000000000000000004\',$,\'B\',$,$,#1000,$,$,.ELEMENT.,$,$,$);', '#5=IFCRELAGGREGATES($,$,$,$,#1,(#4));',
      '#6=IFCRELAGGREGATES($,$,$,$,#4,(#10,#11,#12,#13,#14,#15,#16));',
      ...placed(1000, '(0.,0.,90000.)'), // the building's own height does not count
      storey(10, '#100', '1500.'), ...placed(100, '(0.,0.,9000.)'), // Elevation wins
      storey(11, '#110'), ...placed(110, '(0.,0.,4500.)'),
      storey(12, '#120'), ...placed(120, '(0.,0.,-3000.)'),
      storey(13, '#130'), ...placed(130, '(0.,0.)'),
      storey(14, '$'),
      storey(15, '#150'), '#150=IFCLOCALPLACEMENT(#1000,#999);', // leads to no record
      storey(16, '#160'), ...placed(160, '(0.,0.,$)'),
      end].join('\n');
    const file = new File([text], 'heights.ifc');
    const frame = await scoutFile(file);
    const scan = scanFile(file, frame);
    let step = await scan.next();
    while (!step.done) step = await scan.next();
    await addPlacementElevations(file, step.value, new AbortController().signal);
    const streamed = buildSpatialHierarchyFacade(step.value.spatialTree, frame.lengthScale);
    const normal = (await new IfcParser().parseColumnar(enc.encode(text).buffer)).spatialHierarchy;
    assert.ok(normal);
    const heights = (hierarchy: { storeyElevations: ReadonlyMap<number, number> }) =>
      [...hierarchy.storeyElevations].sort(([a], [b]) => a - b);
    assert.deepEqual(heights(normal), [[10, 1.5], [11, 4.5], [12, -3], [13, 0]]);
    assert.deepEqual(heights(streamed), heights(normal));
    for (const z of [-3, 0, 1.5, 4.5, 90]) assert.equal(streamed.getStoreyByElevation(z), normal.getStoreyByElevation(z), `storey at ${z} m`);
    assert.equal(streamed.getStoreyByElevation(4.5), 11);
  });

  it('stops reading placements when the model is closed (#14578)', async () => {
    const storey = (id: number) => `#${id}=IFCBUILDINGSTOREY($,$,$,$,$,#${id + 10},$,$,.ELEMENT.,$);`;
    const placement = (id: number) => `#${id}=IFCLOCALPLACEMENT($,#${id + 10});`;
    // Too far apart to be fetched in one read.
    const text = [storey(10), ' '.repeat(100_000), storey(11), ' '.repeat(100_000), placement(20), placement(21)].join('');
    const ids = Uint32Array.of(10, 11, 20, 21);
    const starts = ids.map((id) => text.indexOf(`#${id}=`));
    const blocks = new EntityBlockIndex();
    blocks.appendBatch(ids, ids, starts, new Uint32Array(4), ids.map((_, i) => text.indexOf(';', starts[i]) + 1 - starts[i]!));
    const node = (expressId: number) =>
      ({ expressId, kind: SPATIAL_STOREY, elevation: Number.NaN, name: '', parentId: 0, containedCount: 0 });
    /** How many reads start when the model is closed during read `closeAt`. */
    const readsWhenClosed = async (closeAt: number) => {
      const closing = new AbortController();
      let reads = 0;
      const file = {
        size: text.length,
        slice: (start?: number, end?: number) => ({
          arrayBuffer: async () => {
            if (++reads === closeAt) closing.abort();
            return enc.encode(text.slice(start, end)).buffer;
          },
        }),
      };
      const index = { spatialTree: { nodes: [node(10), node(11)] }, blocks: blocks.finalize() };
      await assert.rejects(addPlacementElevations(file, index, closing.signal), { name: 'AbortError' });
      return reads;
    };
    assert.equal(await readsWhenClosed(1), 1, 'no second read in the same step');
    assert.equal(await readsWhenClosed(2), 2, 'no further step');
  });

  it('opens a file with an apostrophe that is not doubled in the header and in a record', async () => {
    const { scoutFile, scanFile } = await loadScanner();
    const preamble = header.replace("'2;1'", "'Bob's.ifc'");
    const file = new File([preamble, model, "\n#22=IFCWALL('it's',$,$,$,$,#3,#8,$);\n#23=IFCWALL($,$,'last',$,$,#3,#8,$);\n", end], 'bob.ifc');
    const scout = await scoutFile(file);
    assert.deepEqual(scout.preamble, enc.encode(preamble));
    assert.deepEqual(scout.firstProductIds, Uint32Array.of(20, 23));
    const scan = scanFile(file, scout);
    let step = await scan.next();
    while (!step.done) step = await scan.next();
    assert.equal(step.value.totalEntities, 15);
    assert.equal(step.value.truncatedRecordCount, 1);
    const [span] = EntityBlockIndex.fromSerialized(step.value.blocks).findSpansForId(23);
    assert.ok(span);
    const block = new Uint8Array(await file.slice(span.start, span.start + span.byteLength).arrayBuffer());
    assert.equal(findStepRecordInBlock(block, 23)?.upperType, 'IFCWALL');
  });

  it('splits a refused placement over the read window and keeps oversized record IDs separate', async () => {
    const { scanFile } = await loadScanner();
    const prefix = '#22=IFCWALL($,$,$,$,$,';
    const padding = 8 * 1024 * 1024 - enc.encode(header + model + prefix + '#429496729').length;
    const file = new File([header, model, ' '.repeat(padding), prefix, '#4294967296,#8,$);#4294967296=IFCWALL();', end], 'two.ifc');
    const scan = scanFile(file, { rtcZup: [0, 0, 0], needsShift: false, lengthScale: 1 });
    const first = await scan.next();
    assert.equal(first.done, false);
    assert.equal(first.value.bytesScanned, 8 * 1024 * 1024);
    const second = await scan.next();
    assert.equal(second.done, false);
    assert.deepEqual(second.value.batch.tileProductIds, Uint32Array.of(22), 'a refused placement cannot resolve later');
    const done = await scan.next();
    assert.equal(done.done, true);
    assert.equal(done.value.truncatedRecordCount, 1);
    assert.equal(done.value.oversizedIdCount, 1);
    assert.equal(done.value.totalProducts, 2);
    assert.equal(done.value.tiles[second.value.batch.tileKeys![0]! - 1]?.unplaced, true);
  });

  it('frames a displaced origin-placed model on open and after scan, with its neighbours in one tile (#14545)', async () => {
    const { scoutFile, scanFile } = await loadScanner();
    // A city in millimetres: every product shares one placement at the origin; real coordinates live in the point lists.
    const object = (id: number, x: number, y: number) => `#${id}=IFCCARTESIANPOINTLIST3D(((${x}.,${y}.,0.),(${x + 9000}.,${y}.,0.),(${x}.,${y + 9000}.,3000.)));\n`
      + `#${id + 1}=IFCTRIANGULATEDFACESET(#${id},$,.T.,((1,2,3)),$);\n#${id + 2}=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#${id + 1}));\n`
      + `#${id + 3}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${id + 2}));\n#${id + 4}=IFCBUILDINGELEMENTPROXY($,$,$,$,$,#3,#${id + 3},$,$);\n`;
    const unit = '#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCAXIS2PLACEMENT3D(#1,$,$);\n#3=IFCLOCALPLACEMENT($,#2);\n#4=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n';
    const side = 30, objects = Array.from({ length: side ** 2 }, (_, i) => object(10 + 10 * i, 400_000 * (i % side) - 6_000_000, 400_000 * Math.floor(i / side)));
    const file = new File([header, unit, ...objects, end], 'city.ifc');
    const frame = await scoutFile(file), city = [[-6000, 0, -11_609], [5609, 3, 0]];
    assert.deepEqual([frame.window0BoundsMin, frame.window0BoundsMax].map(corner => corner.map(v => Math.round(v) || 0)), city, 'the first view frames the city');
    assert.equal(frame.needsShift, false);
    const tileOf = new Map<number, number>(), scan = scanFile(file, frame);
    let step = await scan.next();
    for (; !step.done; step = await scan.next()) {
      const { tileKeys, tileProductIds } = step.value.batch;
      tileProductIds?.forEach((id, i) => { assert.ok(!tileOf.has(id)); tileOf.set(id, tileKeys![i]!); });
    }
    const { tiles, boundsMinYup, boundsMaxYup, totalProducts } = step.value;
    assert.deepEqual([boundsMinYup, boundsMaxYup].map(corner => corner.map(v => Math.round(v) || 0)), city, 'and so does the full scan');
    assert.deepEqual([tileOf.size, totalProducts], [side ** 2, side ** 2]);
    // The object of the grid at the origin is drawn at its placement and keeps its own tile. The others share one.
    assert.deepEqual(tiles.map(tile => tile.productCount), [1, side ** 2 - 1]);
    assert.deepEqual([tiles[0]!.min, tiles[0]!.max, tiles[0]!.suppressHlod], [[-1.5, -1.5, -1.5], [1.5, 1.5, 1.5], undefined]);
    assert.deepEqual([tiles[1]!.min, tiles[1]!.max].map(corner => corner.map(v => Math.round(v) || 0)), city);
    assert.equal(tiles[1]!.suppressHlod, true);
    // From the framed whole-city camera (~35 km away), demand still loads the displaced tile.
    const eye: [number, number, number] = [22_000, 18_000, 22_000];
    const forward: [number, number, number] = [-200 - eye[0], 1.5 - eye[1], -5800 - eye[2]];
    const chosen = selectDemandTiles({
      tiles, eye, forward, lens: { up: [0, 1, 0], fovY: Math.PI / 4, aspect: 1.03 },
      vpH: 871, residentTiles: 0, inFlightCount: 0, maxConcurrent: 96, hasTile: () => false, isInFlight: () => false,
    });
    assert.deepEqual(chosen.map(t => t.tileId), [2]);
  });

  it('frames the same triangle in every cyclic vertex order, including origin first (#14545)', async () => {
    const { scoutFile, scanFile } = await loadScanner();
    const placement = '#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#3=IFCLOCALPLACEMENT($,#2);'
      + '#4=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);';
    const vertices = ['(0.,0.,0.)', '(4000.,0.,0.)', '(4000.,100.,0.)'];
    const expected = [[0, 0, -100], [4000, 0, 0]];
    for (let first = 0; first < vertices.length; first++) {
      const points = [...vertices.slice(first), ...vertices.slice(0, first)].join(',');
      const body = `#10=IFCCARTESIANPOINTLIST3D((${points}));#11=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),$);`
        + "#12=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#11));#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));"
        + '#14=IFCBUILDINGELEMENTPROXY($,$,$,$,$,#3,#13,$,$);';
      const file = new File([header, placement, body, end], 'triangle.ifc');
      const frame = await scoutFile(file);
      assert.deepEqual([frame.window0BoundsMin, frame.window0BoundsMax], expected, `scout starting at ${first}`);
      const scan = scanFile(file, frame);
      let step = await scan.next();
      while (!step.done) step = await scan.next();
      const { boundsMinYup, boundsMaxYup, tiles } = step.value;
      assert.deepEqual([boundsMinYup, boundsMaxYup], expected, `scan starting at ${first}`);
      assert.deepEqual([tiles[0]?.min, tiles[0]?.max], expected);
      assert.equal(tiles[0]?.suppressHlod, true);
    }
  });

  it('keeps placement bounds and grid tiles unchanged when a model has valid placements (#14545)', async () => {
    const { scoutFile, scanFile } = await loadScanner();
    const unit = '#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n';
    const wall = (id: number, x: number) => `#${id}=IFCCARTESIANPOINT((${x}.,0.,0.));\n#${id + 1}=IFCAXIS2PLACEMENT3D(#${id},$,$);\n`
      + `#${id + 2}=IFCLOCALPLACEMENT($,#${id + 1});\n#${id + 3}=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(4.,0.,0.),(0.,3.,2.)));\n`
      + `#${id + 4}=IFCTRIANGULATEDFACESET(#${id + 3},$,.T.,((1,2,3)),$);\n#${id + 5}=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#${id + 4}));\n`
      + `#${id + 6}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${id + 5}));\n#${id + 7}=IFCWALL($,$,$,$,$,#${id + 2},#${id + 6},$,$);\n`;
    const file = new File([header, unit, wall(10, 0), wall(20, 100), end], 'valid.ifc');
    const frame = await scoutFile(file);
    assert.deepEqual([frame.window0BoundsMin, frame.window0BoundsMax], [[0, 0, 0], [100, 0, 0]]);
    const scan = scanFile(file, frame);
    let step = await scan.next();
    while (!step.done) step = await scan.next();
    assert.deepEqual([step.value.boundsMinYup, step.value.boundsMaxYup], [[-1.5, -1.5, -1.5], [101.5, 1.5, 1.5]]);
    assert.equal(step.value.tiles.length, 2);
    assert.equal(step.value.tiles.every(tile => !tile.suppressHlod), true);
  });

  it('keeps non-displaced tiles intact in a mixed file with > 1/10 displaced products (#14545)', async () => {
    const { scoutFile, scanFile } = await loadScanner();
    const unit = '#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCAXIS2PLACEMENT3D(#1,$,$);\n#3=IFCLOCALPLACEMENT($,#2);\n#4=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n';
    const valid = '#10=IFCCARTESIANPOINT((500.,0.,0.));\n#11=IFCAXIS2PLACEMENT3D(#10,$,$);\n#12=IFCLOCALPLACEMENT($,#11);\n'
      + '#13=IFCCARTESIANPOINTLIST3D(((1.,0.,0.),(5.,0.,0.),(1.,4.,4.)));\n#14=IFCTRIANGULATEDFACESET(#13,$,.T.,((1,2,3)),$);\n'
      + "#15=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#14));\n#16=IFCPRODUCTDEFINITIONSHAPE($,$,(#15));\n#17=IFCWALL($,$,$,$,$,#12,#16,$,$);\n";
    const displaced = Array.from({ length: 15 }, (_, i) => {
      const id = 100 + i * 10, x = 200 + i * 50;
      return `#${id}=IFCCARTESIANPOINTLIST3D(((${x}.,100.,0.),(${x + 10}.,100.,0.),(${x}.,110.,10.)));\n`
        + `#${id + 1}=IFCTRIANGULATEDFACESET(#${id},$,.T.,((1,2,3)),$);\n#${id + 2}=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#${id + 1}));\n`
        + `#${id + 3}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${id + 2}));\n#${id + 4}=IFCBUILDINGELEMENTPROXY($,$,$,$,$,#3,#${id + 3},$,$);\n`;
    });
    const file = new File([header, unit, valid, ...displaced, end], 'mixed.ifc');
    const frame = await scoutFile(file);
    const scan = scanFile(file, frame);
    let step = await scan.next();
    while (!step.done) step = await scan.next();
    const validTile = step.value.tiles.find(t => t.sampleProductId === 17)!;
    const displacedTile = step.value.tiles.find(t => t.sampleProductId === 104)!;
    assert.equal(validTile.suppressHlod, undefined, 'valid-placement tile keeps its own HLOD box');
    assert.deepEqual(validTile.min, [498.5, -1.5, -1.5]);
    assert.equal(displacedTile.suppressHlod, true);
    assert.deepEqual([displacedTile.min, displacedTile.max], [[200, 0, -110], [910, 10, -100]], 'and the displaced ones share a tile where they are drawn');
  });

  /** Metres, one placement at the origin. Every product with an `x` is drawn there, 2 m wide. */
  const drawnAtX = (xs: readonly number[]) => [
    '#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCAXIS2PLACEMENT3D(#1,$,$);\n#3=IFCLOCALPLACEMENT($,#2);\n#4=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n',
    ...xs.map((x, i) => {
      const id = 10 + 10 * i;
      return `#${id}=IFCCARTESIANPOINTLIST3D(((${x}.,0.,0.),(${x + 2}.,0.,0.),(${x}.,2.,2.)));\n#${id + 1}=IFCTRIANGULATEDFACESET(#${id},$,.T.,((1,2,3)),$);\n`
        + `#${id + 2}=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#${id + 1}));\n#${id + 3}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${id + 2}));\n`
        + `#${id + 4}=IFCBUILDINGELEMENTPROXY($,$,$,$,$,#3,#${id + 3},$,$);\n`;
    }),
  ];

  async function scanTiles(parts: string[], maxAside?: number) {
    const { scoutFile, scanFile } = await loadScanner();
    const file = new File([header, ...parts, end], 'aside.ifc'), tileOf = new Map<number, number>();
    const scan = scanFile(file, await scoutFile(file), undefined, undefined, undefined, maxAside);
    let step = await scan.next();
    for (; !step.done; step = await scan.next()) {
      const { tileKeys, tileProductIds } = step.value.batch;
      tileProductIds?.forEach((id, i) => { assert.ok(!tileOf.has(id), 'a product is in one tile'); tileOf.set(id, tileKeys![i]!); });
    }
    return { tileOf, ...step.value };
  }

  it('gives two far districts at one placement their own tiles, so the camera loads the near one first (#14545)', async () => {
    // More than one tile full in each, taking turns in the file.
    const xs = Array.from({ length: 4096 }, (_, i) => (i % 2 ? 1 : -1) * (4000 + (i >> 1) % 500));
    const { tiles, tileOf, totalProducts } = await scanTiles(drawnAtX(xs));
    assert.deepEqual([tiles.length, tileOf.size, totalProducts], [4, 4096, 4096]);
    assert.ok(tiles.every(tile => tile.max[0] - tile.min[0] < 600), 'no tile spans both districts');
    for (const side of [-1, 1]) {
      const chosen = selectDemandTiles({
        tiles, eye: [side * 4250, 50, 400], forward: [0, 0, -1], vpH: 900, residentTiles: 0, inFlightCount: 0,
        maxConcurrent: 2, hasTile: () => false, isInFlight: () => false,
      });
      assert.deepEqual(chosen.map(tile => Math.sign(tile.min[0])), [side, side]);
    }
  });

  it('groups in rounds when too many products are set aside, without losing one (#14545)', async () => {
    const xs = Array.from({ length: 50 }, (_, i) => 1000 + 100 * i), all = await scanTiles(drawnAtX(xs)), rounds = await scanTiles(drawnAtX(xs), 1);
    assert.deepEqual([...rounds.tileOf.keys()].sort((a, b) => a - b), xs.map((_, i) => 14 + 10 * i));
    assert.deepEqual([rounds.totalProducts, rounds.boundsMinYup, rounds.boundsMaxYup], [50, all.boundsMinYup, all.boundsMaxYup]);
    assert.equal(rounds.tiles.reduce((sum, tile) => sum + tile.productCount, 0), 50);
  });

  it('assigns by placement as before when only a few products are drawn elsewhere (#14545)', async () => {
    // The first one is far, so it is set aside until the rest of the file shows that it is an exception.
    const { tiles, boundsMaxYup } = await scanTiles(drawnAtX([3000, ...Array.from({ length: 30 }, () => 1)]));
    assert.deepEqual(tiles.map(tile => [tile.productCount, tile.max[0], tile.suppressHlod]), [[31, 1.5, undefined]]);
    assert.equal(boundsMaxYup[0], 1.5);
  });

  it('rejects incomplete full scans and short reads instead of yielding a final manifest', async () => {
    const { scanFile } = await loadScanner();
    const file = new File([header, model, 'ENDSEC;'], 'cut.ifc');
    const frame = { lengthScale: 1, needsShift: false, rtcZup: [0, 0, 0] } satisfies import('./unbounded-scan-protocol.js').ScanFrame;
    const scan = scanFile(file, frame);
    assert.equal((await scan.next()).done, false);
    await assert.rejects(scan.next(), /Incomplete STEP/);
    const short = scanFile({ size: file.size + 1, slice: file.slice.bind(file) }, frame);
    await assert.rejects(short.next(), /Short IFC read/);
  });
});
