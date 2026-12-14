/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { EntityBlockIndex } from './entity-block-index.js';
import { findStepRecordInBlock, readStepPreamble, scanStepRecordsBytesWithState, splitStepArgs } from './step-record-decode.js';
import { detectUnitsFromHeadTail } from './step-unit-decode.js';
import { scanTransfers } from './unbounded-scan-protocol.js';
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
    assert.deepEqual(second.value.batch.tileProductIds, Uint32Array.of(22));
    const done = await scan.next();
    assert.equal(done.done, true);
    assert.equal(done.value.truncatedRecordCount, 1);
    assert.equal(done.value.oversizedIdCount, 1);
    assert.equal(done.value.totalProducts, 2);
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
