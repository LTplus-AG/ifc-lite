/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The parser's own `scan:` lines decide the warning: a dropped record warns, a
 * clean file whose pre-pass reports no refusal counts (the usual sharded case)
 * does not. Messages come from the real parser, not copies of its wording.
 */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { IfcParser } from '@ifc-lite/parser';
import { createStepScanOutcome } from './stepScanOutcome.js';

const PROJECT = "#1=IFCPROJECT('0Project0000000000000a',$,'P',$,$,$,$,$,$);";
const step = (data: string) => "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('a','',(''),(''),'','','');\n"
  + `FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;\n`;

async function warnings(text: string, preScanned = false): Promise<string[]> {
  const outcome = createStepScanOutcome('m.ifc');
  const bytes = new TextEncoder().encode(text);
  const start = text.indexOf(PROJECT);
  const store = await new IfcParser().parseColumnar(bytes.buffer, {
    disableWorkerScan: true, onDiagnostic: outcome.onDiagnostic,
    // A pre-pass index that carries no refusal counts, as a sharded scan hands over.
    ...(preScanned ? { preScannedEntityIndex: { ids: Uint32Array.of(1), starts: Uint32Array.of(start), lengths: Uint32Array.of(PROJECT.length) } } : {}),
  });
  const seen: string[] = [];
  outcome.settle(store, message => seen.push(message));
  return seen;
}

it('a clean file whose pre-pass reports no refusal counts loads without a warning', async () => {
  assert.deepEqual(await warnings(step(PROJECT), true), []);
});

it('a record the scanner dropped warns once, naming the file', async () => {
  const seen = await warnings(step(`${PROJECT}\n#2=IFCWALL('0Wall20000000000000000',$,'W2',$,$,$,$,$,$)\n#3=IFCWALL('0Wall30000000000000000',$,'W3',$,$,$,$,$,$);`));
  assert.equal(seen.length, 1);
  assert.match(seen[0], /^m\.ifc loaded with missing records: dropped a record/);
});

it('a store with no entity throws the invalid-input refusal', async () => {
  await assert.rejects(warnings(step('#1=garbage;')), { name: 'IfcInputError', code: 'MISSING_DATA' });
});
