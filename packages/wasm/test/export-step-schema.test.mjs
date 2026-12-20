/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const wasm = new URL('../pkg/ifc-lite_bg.wasm', import.meta.url);
const extrasWasm = new URL('../pkg-extras/ifc-lite-extras_bg.wasm', import.meta.url);

const enc = new TextEncoder();
const dec = new TextDecoder();

function model(schemaToken, wallLine) {
  return enc.encode(
    `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\n`
    + `FILE_NAME('m.ifc','2026-01-01T00:00:00',('A'),('O'),'App','System','');\n`
    + `FILE_SCHEMA(('${schemaToken}'));\nENDSEC;\nDATA;\n`
    + `#1=IFCOWNERHISTORY($,$,$,.ADDED.,$,$,$,0);\n`
    + `${wallLine}\nENDSEC;\nEND-ISO-10303-21;\n`,
  );
}

const WALL_IFC2X3 = "#2=IFCWALL('3wkd_mjInDCfOthy7w_A6V',#1,'Wall',$,$,$,$,$);";
const WALL_IFC4 = "#2=IFCWALL('3wkd_mjInDCfOthy7w_A6V',#1,'Wall',$,$,$,$,$,.STANDARD.);";

function schemaLine(bytes) {
  const line = dec.decode(bytes).split('\n').find((l) => l.startsWith('FILE_SCHEMA('));
  assert.ok(line, 'exported STEP must carry a FILE_SCHEMA line');
  return line;
}

test('IfcAPI.exportStep and exportMerged reject unsupported explicit target schemas and preserve valid contracts', {
  skip: !existsSync(wasm) || !existsSync(extrasWasm) ? 'run pnpm build:wasm' : false,
}, async () => {
  const { IfcAPI, initSync, initExtras } = await import('../pkg/ifc-lite.js');
  initSync({ module: readFileSync(wasm) });
  await initExtras(readFileSync(extrasWasm));

  const api = new IfcAPI();
  try {
    const ifc2x3 = model('IFC2X3', WALL_IFC2X3);
    const ifc4 = model('IFC4', WALL_IFC4);
    const ifc4x3Add2 = model('IFC4X3_ADD2', WALL_IFC4);
    const ifc4x4Draft = model('IFC4X4_DEV_20250101', WALL_IFC4);

    for (const [label, src] of [
      ['IFC2X3', ifc2x3],
      ['IFC4', ifc4],
      ['IFC4X3_ADD2', ifc4x3Add2],
      ['IFC4X4_DEV_20250101', ifc4x4Draft],
    ]) {
      for (const bad of ['BOGUS_SCHEMA', '   ', 'IFC4FOO', 'IFC4_BOGUS', 'IFCX']) {
        assert.throws(
          () => api.exportStep(src, bad, undefined, ''),
          /exportStep: unsupported target schema/,
          `exportStep(${label}, ${JSON.stringify(bad)}) must throw`,
        );
        assert.throws(
          () => api.exportStep(src, bad, undefined, '{"mutations":[]}'),
          /exportStep: unsupported target schema/,
          `exportStep mutation log(${label}, ${JSON.stringify(bad)}) must throw`,
        );
        assert.throws(
          () => api.exportMerged(src, new Uint32Array([src.byteLength]), bad),
          /exportMerged: unsupported target schema/,
          `exportMerged(${label}, ${JSON.stringify(bad)}) must throw`,
        );
      }
    }

    // Implicit re-export (empty schema string) preserves exact source FILE_SCHEMA.
    assert.equal(schemaLine(api.exportStep(ifc2x3, '', undefined, '')), "FILE_SCHEMA(('IFC2X3'));");
    assert.equal(schemaLine(api.exportStep(ifc4x3Add2, '', undefined, '')), "FILE_SCHEMA(('IFC4X3_ADD2'));");
    assert.equal(schemaLine(api.exportStep(ifc4x4Draft, '', undefined, '')), "FILE_SCHEMA(('IFC4X4_DEV_20250101'));");
    assert.equal(
      schemaLine(api.exportMerged(ifc4x4Draft, new Uint32Array([ifc4x4Draft.byteLength]), '')),
      "FILE_SCHEMA(('IFC4X4_DEV_20250101'));",
    );

    // Valid explicit families/aliases/IFC5/draft contracts.
    assert.equal(schemaLine(api.exportStep(ifc2x3, 'IFC4', undefined, '')), "FILE_SCHEMA(('IFC4'));");
    assert.equal(schemaLine(api.exportStep(ifc2x3, 'IFC4X3', undefined, '')), "FILE_SCHEMA(('IFC4X3_ADD2'));");
    assert.equal(schemaLine(api.exportStep(ifc2x3, 'IFC4X3_ADD2', undefined, '')), "FILE_SCHEMA(('IFC4X3_ADD2'));");
    assert.equal(schemaLine(api.exportStep(ifc2x3, 'ifc4x3', undefined, '')), "FILE_SCHEMA(('IFC4X3_ADD2'));");
    assert.equal(schemaLine(api.exportStep(ifc4, 'IFC5', undefined, '')), "FILE_SCHEMA(('IFC5'));");
    assert.equal(schemaLine(api.exportStep(ifc4x4Draft, 'IFC4X3', undefined, '')), "FILE_SCHEMA(('IFC4X4_DEV_20250101'));");
    assert.equal(schemaLine(api.exportStep(ifc4x4Draft, 'IFC4', undefined, '')), "FILE_SCHEMA(('IFC4'));");

    const combined = new Uint8Array(ifc2x3.byteLength + ifc4.byteLength);
    combined.set(ifc2x3, 0);
    combined.set(ifc4, ifc2x3.byteLength);
    const lengths = new Uint32Array([ifc2x3.byteLength, ifc4.byteLength]);
    assert.equal(schemaLine(api.exportMerged(combined, lengths, 'IFC4X3')), "FILE_SCHEMA(('IFC4X3_ADD2'));");
    assert.equal(schemaLine(api.exportMerged(combined, lengths, 'IFC4X3_ADD2')), "FILE_SCHEMA(('IFC4X3_ADD2'));");
  } finally {
    api.free();
  }
});
