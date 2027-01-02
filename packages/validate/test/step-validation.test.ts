/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
// Load the parser during collection so cold module loading doesn't consume the
// five-second budget of whichever columnar test runs first (#11647).
import { IfcParser } from '@ifc-lite/parser';
import { loadSchema, validateDataStore, validateStepText } from '../src/index.js';

const file = (body: string) => `ISO-10303-21; HEADER;
FILE_DESCRIPTION(('ENDSEC; DATA; FILE_SCHEMA((''IFC2X3''))'),'2;1');
/* FILE_SCHEMA(('IFC2X3')); ENDSEC; DATA; */
FILE_NAME('a','b',('c'),('d'),'e','f','g');
FILE_SCHEMA(('IFC4')); ENDSEC; DATA; ${body} ENDSEC; END-ISO-10303-21;`;

it('reads real section boundaries and reports trailing tokens (#11560)', async () => {
  const report = await validateStepText(file("/* ENDSEC; */ #1=IFCPERSON($,$,'ENDSEC;', $,$,$,$,$); #2=IFCCARTESIANPOINT((0.,1.)) junk;"));
  expect(report.schema).toBe('IFC4_ADD2_TC1');
  expect(report.stats.instances).toBe(2);
  expect(report.findings.filter(f => f.rule === 'record-syntax').map(f => f.instance)).toEqual([2]);
});

it('enforces OF UNIQUE on references by instance identity (#11560)', async () => {
  const points = '#1=IFCCARTESIANPOINT((0.,0.)); #2=IFCCARTESIANPOINT((1.,0.)); #3=IFCCARTESIANPOINT((0.,1.));';
  const report = await validateStepText(file(points + '#4=IFCPOLYLOOP((#1,#2,#1)); #5=IFCPOLYLOOP((#1,#2,#3));'));
  expect(report.findings.find(f => f.instance === 4 && f.attribute?.includes('Polygon'))?.message).toContain('OF UNIQUE IfcCartesianPoint');
  expect(report.findings.filter(f => f.instance === 5)).toEqual([]);
});

it('checks the decoded character count of FILE_NAME.name at the 256-character boundary (#11647)', async () => {
  for (const length of [256, 257]) {
    const source = file('').replace("FILE_NAME('a'", "FILE_NAME('" + 'a'.repeat(length) + "'");
    const report = await validateStepText(source);
    expect(report.findings.filter(f => f.rule === 'FILE_NAME.name')).toHaveLength(length === 256 ? 0 : 1);
  }
});

it('reports duplicate DATA identifiers and keeps the last record (#15456)', async () => {
  const report = await validateStepText(file('#1=IFCCARTESIANPOINT((0.,0.));#1=IFCUNKNOWN();'));
  expect(report.findings.filter(f => f.instance === 1).map(f => f.rule)).toEqual(expect.arrayContaining(['duplicate-id', 'unknown-entity']));

  const validLast = await validateStepText(file('#1=IFCUNKNOWN();#1=IFCCARTESIANPOINT((0.,0.));'));
  expect(validLast.findings.filter(f => f.instance === 1).map(f => f.rule)).toEqual(['duplicate-id']);
});

it('validates the actual columnar parser result (#11647)', async () => {
  const text = file('#1=IFCCARTESIANPOINT((0.,1.));');
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const report = await validateDataStore(store);
  expect(report.stats.instances).toBe(1);
  expect(report.findings).toEqual((await validateStepText(text)).findings);
});

it('uses the last physical record for duplicate IDs through both entry points (#15456)', async () => {
  const valid = '#7=IFCCARTESIANPOINT((0.,1.));';
  const invalid = '#7=IFCCARTESIANPOINT(());';
  for (const [body, expectInvalid] of [[valid + invalid, true], [invalid + valid, false]] as const) {
    const text = file(body);
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
    const direct = await validateStepText(text), parsed = await validateDataStore(store);
    expect(parsed.stats.instances).toBe(1);
    expect(parsed.findings).toEqual(direct.findings);
    expect(parsed.findings.filter(f => f.rule === 'duplicate-id').map(f => f.instance)).toEqual([7]);
    expect(parsed.findings.some(f => f.instance === 7 && f.rule !== 'duplicate-id')).toBe(expectInvalid);
  }
});

it('validates the last record when a repeated STEP id changes class and attribute validity (#15456)', async () => {
  const firstBad = file(
    "#50=IFCWALL('0000000000000000000050',$,42,$,$,$,$,$,$);"
    + "#50=IFCSLAB('0000000000000000000051',$,'Last',$,$,$,$,$,$);",
  );
  const firstBadStore = await new IfcParser().parseColumnar(new TextEncoder().encode(firstBad).buffer, { disableWorkerScan: true });
  for (const report of [await validateStepText(firstBad), await validateDataStore(firstBadStore)]) {
    expect(report.findings.filter(f => f.instance === 50).map(f => f.rule)).toEqual(['duplicate-id']);
  }

  const lastBad = file(
    "#50=IFCWALL('0000000000000000000050',$,'First',$,$,$,$,$,$);"
    + "#50=IFCSLAB('0000000000000000000051',$,42,$,$,$,$,$,$);",
  );
  const lastBadStore = await new IfcParser().parseColumnar(new TextEncoder().encode(lastBad).buffer, { disableWorkerScan: true });
  for (const report of [await validateStepText(lastBad), await validateDataStore(lastBadStore)]) {
    expect(report.findings.filter(f => f.instance === 50 && f.rule === 'duplicate-id')).toHaveLength(1);
    expect(report.findings.some(f => f.instance === 50 && f.attribute === 'IfcSlab.Name')).toBe(true);
  }
});

it('reads complete long HEADER records from an actual parsed store (#11647)', async () => {
  const authors = Array(400).fill("'" + 'a'.repeat(175) + ";ENDSEC;'").join(',');
  for (const name of ['valid', 'x'.repeat(257)]) {
    const text = file('#1=IFCCARTESIANPOINT((0.,1.));').replace("'a','b',('c')", `'${name}','b',(${authors})`);
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
    const direct = await validateStepText(text);
    expect(direct.findings.map(f => f.rule)).toEqual(name === 'valid' ? [] : ['FILE_NAME.name']);
    expect((await validateDataStore(store)).findings).toEqual(direct.findings);
  }
});

it('includes malformed DATA statements in the validation report (#11647)', async () => {
  const bad = await validateStepText(file('#1=; nonsense; #2=IFCCARTESIANPOINT((0.,0.));'));
  expect(bad.valid).toBe(false);
  expect(bad.stats.instances).toBe(2);
  expect(bad.findings.filter(f => f.rule === 'record-syntax').map(f => f.instance)).toEqual([undefined,1]);
  expect((await validateStepText(file('#1 /* comment */ = IFCCARTESIANPOINT((0.,0.));'))).valid).toBe(true);
});

it('rejects nondecimal instance ids without indexing a numeric prefix (#11647)', async () => {
  for (const token of ['abc', '12abc', '0x10', '1e2']) {
    const report = await validateStepText(file(`#${token}=IFCCARTESIANPOINT((0.,0.));#12=IFCCARTESIANPOINT((1.,0.));`));
    expect(report.findings.map(f => [f.rule, f.instance])).toEqual([['record-syntax', undefined]]);
    expect(report.stats.instances).toBe(1);
  }
});

it('validates every FILE_NAME and reports duplicate header records (#11647)', async () => {
  const valid = "FILE_NAME('a','b',('c'),('d'),'e','f','g');";
  const invalid = valid.replace("'a'", '$');
  const malformed = valid.replace(');', ') junk;');
  for (const [records, rules] of [
    [[valid], []],
    [[valid, valid], ['duplicate-header-record']],
    [[invalid, valid], ['duplicate-header-record', 'FILE_NAME.name']],
    [[valid, invalid], ['duplicate-header-record', 'FILE_NAME.name']],
    [[malformed, valid], ['duplicate-header-record', 'FILE_NAME']],
  ] as const) {
    const report = await validateStepText(file('').replace(valid, () => records.join('\n')), { categories: ['header'] });
    expect(report.findings.map(f => f.rule)).toEqual(rules);
  }
});

it('rejects excess FILE_NAME arguments in header-only validation (#11647)', async () => {
  for (const [suffix, expected] of [["'g');", []], ["'g','extra');", ['FILE_NAME.attribute-count']]] as const) {
    const report = await validateStepText(file('').replace("'g');", suffix), { categories: ['header'] });
    expect(report.valid).toBe(expected.length === 0);
    expect(report.findings.map(f => f.rule)).toEqual(expected);
  }
});

it('validates records from every DATA section (#11647)', async () => {
  for (const [record, rules] of [
    ['#2=IFCUNKNOWN();', ['unknown-entity']],
    ['#2=IFCCARTESIANPOINT((2.,3.));', []],
  ] as const) {
    const text = file("#1=IFCCARTESIANPOINT((0.,1.)); ENDSEC; /* DATA; #3=IFCUNKNOWN(); */ DATA('second',('IFC4')); " + record);
    const report = await validateStepText(text, { categories: ['schema'] });
    expect(report.stats.instances).toBe(2);
    expect(report.findings.map(f => [f.instance, f.rule])).toEqual(rules.map(rule => [2, rule]));
  }
});

it('reports unindexed DATA statements through both validation entry points (#11647)', async () => {
  const body = "nonsense; /* ;nonsense; */ #1=IFCCARTESIANPOINT((0.,1.)); #1=; stray;";
  // Split the comment opener across source chunks, with a semicolon inside it.
  const padding = (1 << 20) - 1 - file(body).indexOf('/* ;nonsense');
  const text = file(' '.repeat(padding) + body);
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  const direct = await validateStepText(text);
  expect(direct.findings.map(f => [f.rule, f.instance])).toEqual([
    ['record-syntax', undefined], ['record-syntax', undefined], ['duplicate-id', 1], ['record-syntax', 1],
  ]);
  const parsed = await validateDataStore(store);
  expect(parsed.findings).toEqual(direct.findings);
  expect(parsed.valid).toBe(false);
});

it.each([
  ['#1=;', 'record-syntax'],
  ['#1=();', 'record-syntax'],
  ['#1 IFCCARTESIANPOINT((0.,1.));', 'record-syntax'],
  ['#1=IFCCARTESIANPOINT;', 'record-syntax'],
  ['#1=IFCCARTESIANPOINT((0.,1.)) junk;', 'record-syntax'],
  ['#1=UNRECOGNIZED() junk;', 'record-syntax'],
  ['#1=UNRECOGNIZED();', 'unknown-entity'],
])('classifies %s through STEP text and the parsed store (#11647)', async (record, rule) => {
  const text = file(record + '#9=IFCCARTESIANPOINT((1.,2.));');
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  for (const report of [await validateStepText(text), await validateDataStore(store)]) {
    expect(report.findings.map(f => [f.instance, f.rule])).toEqual([[1, rule]]);
  }
});

it.each([
  [["IFC4X3_ADD2"], "IFC4X3_DEV_923b0514"],
  [["IFC4X3_DEV_923b0514"], "IFC4X3_DEV_923b0514"],
  [["Other", "IFC4"], "IFC4_ADD2_TC1"],
  [["IFC4X3_UNPUBLISHED"], "unsupported"],
  [["IFC5"], "unsupported"],
  [[], "unsupported"],
] as const)('reports declared and effective schemas through both input paths (#11647)', async (identifiers, schema) => {
  const text = file('#1=IFCCARTESIANPOINT(());').replace("FILE_SCHEMA(('IFC4'));", () => "FILE_SCHEMA((" + identifiers.map(id => "'" + id + "'").join(',') + "));");
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  for (const report of [await validateStepText(text), await validateDataStore(store)]) {
    expect(report.schema).toBe(schema);
    expect(report.schemaIdentifiers).toEqual(identifiers);
    if (schema === 'unsupported') {
      expect(report.valid).toBe(false);
      expect(report.findings.map(f => f.rule)).toEqual(identifiers.length ? ['schema-not-supported'] : ['schema-not-supported', 'FILE_SCHEMA.schema_identifiers']);
      expect(report.stats.entityRuleEvaluations).toBe(0);
    } else {
      expect(report.findings.length).toBeGreaterThan(0);
      expect(report.findings.every(f => f.schema === schema)).toBe(true);
      if (identifiers[0] === 'IFC4X3_ADD2') expect(report.schemaNote).toContain('IFC4X3_DEV_923b0514');
    }
  }
});

it.each([
  ['DATA;#1=IFCCARTESIANPOINT((0.,1.));/*', /unterminated comment/i],
  ["DATA;#1=IFCPERSON('unfinished", /unterminated string/i],
  ["DATA;#1=IFCPERSON('O''", /unterminated string/i],
  ['DATA;#1=IFCPERSON(.X', /unterminated enumeration/i],
  ['DATA;#1=IFCPERSON("0A', /unterminated binary/i],
  ['DATA;#1=IFCCARTESIANPOINT((0.,1.));', /missing ENDSEC/i],
  ['DATA;#1=IFCCARTESIANPOINT((0.,1.));END-ISO-10303-21;', /missing ENDSEC/i],
  ['DATA;#1=IFCCARTESIANPOINT((0.,1.));ENDSEC;', /missing END-ISO-10303-21/i],
  ['DATA;ENDSEC;END-ISO-10303-21;/*', /unterminated comment/i],
  ["DATA;ENDSEC;END-ISO-10303-21;'open", /unterminated string/i],
])('reports truncated STEP input %s through both entry points (#11647)', async (data, diagnostic) => {
  const text = file('').replace(/DATA;\s*ENDSEC; END-ISO-10303-21;$/, () => data);
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
  for (const report of [await validateStepText(text), await validateDataStore(store)]) {
    expect(report.valid).toBe(false);
    expect(report.findings.some(f => f.rule === 'record-syntax' && diagnostic.test(f.message))).toBe(true);
  }
});

it('accepts closed literals and comments, whole exchange files and DATA fragments (#11647)', async () => {
  const schema = await loadSchema('IFC4');
  const record = "#1=IFCPERSON($,$,'O''Brien;/*ENDSEC;', $,$,$,$,$);";
  for (const text of [file(record) + ' /* end */', 'DATA;' + record + 'ENDSEC;', record]) {
    expect((await validateStepText(text, { schema, categories: ['schema'] })).findings).toEqual([]);
  }
});

it.each([["('IFC4',42)", 'IFC4_ADD2_TC1', true], ['()', 'unsupported', true], ["('IFC4')", 'IFC4_ADD2_TC1', false]] as const)(
  'validates FILE_SCHEMA members before selecting %s (#11647)', async (identifiers, schema, invalid) => {
    const text = file('').replace("FILE_SCHEMA(('IFC4'));", () => `FILE_SCHEMA(${identifiers});`);
    const report = await validateStepText(text);
    expect(report.schema).toBe(schema);
    expect(report.findings.some(f => f.category === 'header' && f.attribute === 'FILE_SCHEMA.schema_identifiers')).toBe(invalid);
  },
);
