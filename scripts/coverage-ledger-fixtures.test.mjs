/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The coverage ledger's fixture corpus scan and its per-schema report, on a
 * synthetic corpus. The generator-level behaviour (no cross-schema leak,
 * #4474) is covered end to end in generate-coverage-ledger.test.mjs.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { reportFixtureResolution, scanFixtureCorpus } from './coverage-ledger-fixtures.mjs';

const SCHEMAS = ['IFC2X3', 'IFC4', 'IFC4X3'];
const step = (schema, ...types) => [
  'ISO-10303-21;', 'HEADER;', ...(schema ? [`FILE_SCHEMA(('${schema}'));`] : []), 'ENDSEC;', 'DATA;',
  ...types.map((type, i) => `#${i + 1}=${type}($);`), 'ENDSEC;', '',
].join('\n');

function corpus(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'ledger-fixtures-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

const scan = (root, dirs) => scanFixtureCorpus(root, dirs, SCHEMAS);

test('each file counts only for its own declared schema, first sorted path wins', (t) => {
  const root = corpus(t, {
    'b/wall.ifc': step('IFC4', 'IFCWALL', 'IFCSLAB'),
    'a/nested/deep.ifc': step('IFC4', 'IFCWALL'),
    'a/old.ifc': step('IFC2X3', 'IFCWALLSTANDARDCASE'),
    'a/rail.IFC': step('IFC4X3_ADD2', 'IFCRAIL'),
    'a/rc.ifc': step('ifc4x3_rc1', 'IFCALIGNMENT'),
    'a/notes.txt': step('IFC4', 'IFCDOOR'),
  });
  const { bySchema } = scan(root, ['b', 'a', 'missing']);
  assert.deepEqual(Object.fromEntries([...bySchema].map(([s, m]) => [s, Object.fromEntries(m)])), {
    IFC2X3: { IFCWALLSTANDARDCASE: 'a/old.ifc' },
    IFC4: { IFCWALL: 'a/nested/deep.ifc', IFCSLAB: 'b/wall.ifc' },
    IFC4X3: { IFCRAIL: 'a/rail.IFC', IFCALIGNMENT: 'a/rc.ifc' },
  });
});

test('a file with no header or a schema outside the ledger is skipped and counted', (t) => {
  const root = corpus(t, {
    'f/none.ifc': step(null, 'IFCWALL'),
    'f/x2.ifc': step('IFC4X2', 'IFCWALL'),
    'f/ok.ifc': step('IFC4', 'IFCSLAB'),
  });
  const { bySchema, skippedNoHeader, skippedUnknownSchema } = scan(root, ['f']);
  assert.deepEqual([skippedNoHeader, skippedUnknownSchema], [1, 1]);
  assert.deepEqual([...bySchema.get('IFC4').keys()], ['IFCSLAB']);
  assert.equal(bySchema.get('IFC2X3').size + bySchema.get('IFC4X3').size, 0);
});

test('the report counts resolved rows, warns on a schema with none, and names skips only when there are any', (t) => {
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(`log ${line}`));
  t.mock.method(console, 'warn', (line) => lines.push(`warn ${line}`));
  const sections = new Map([
    ['IFC2X3', [{ fixture: '—' }]],
    ['IFC4', [{ fixture: 'a.ifc' }, { fixture: '—' }]],
  ]);
  reportFixtureResolution(sections, ['IFC2X3', 'IFC4'], { skippedNoHeader: 0, skippedUnknownSchema: 2 });
  assert.equal(lines.length, 4, lines.join('\n'));
  assert.match(lines[0], /^log {3}fixture\(IFC2X3\): 0\/1 rows/);
  assert.match(lines[1], /^warn .*fixture\(IFC2X3\): ZERO rows resolve a fixture/);
  assert.match(lines[2], /^log {3}fixture\(IFC4\): 1\/2 rows/);
  assert.equal(lines[3], 'log   fixture: skipped 2 file(s) whose FILE_SCHEMA names a schema outside ["IFC2X3","IFC4"]');
});
