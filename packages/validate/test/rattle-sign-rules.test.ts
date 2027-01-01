/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * How the Rattle adapter names the sign errors of the field ledger. The live test runs the real verified programs
 * and skips when IFC_LITE_RATTLE_BIN (or the platform package) does not provide them.
 */

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { loadSchema, validateStepText, type SchemaRelease } from '../src/index.js';
import { locateRattleBinaries, validateWithRattle, type RattleValidationReport } from '../src/rattle/index.js';

const IFC2X3_EXP = fileURLToPath(new URL('../../codegen/schemas/IFC2X3_TC1.exp', import.meta.url));
const temporary: string[] = [];
afterAll(() => temporary.forEach(dir => rmSync(dir, { recursive: true, force: true })));

const brief = (report: RattleValidationReport) => report.findings.map(f => `${f.rule} #${f.instance}${f.attribute ? ` ${f.attribute}` : ''}`);

/** Stand-ins for the programs that drain stdin. Only the parser and the field ledger answer. */
function programs(parse: string, ledger: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'rattle-signs-'));
  temporary.push(dir);
  for (const [name, answer] of Object.entries({ 'ifc-parse': parse, 'ifc-bind': ledger, 'ifc-check': '', 'ifc-rel': '', 'ifc-project': '', 'ifc-place': '' })) {
    writeFileSync(join(dir, name), `#!/bin/sh\nread -r mode; /bin/cat > /dev/null\n${answer}\nexit 0\n`);
    chmodSync(join(dir, name), 0o755);
  }
  return dir;
}

describe.skipIf(process.platform !== 'linux' || process.arch !== 'x64')('sign errors of the field ledger', () => {
  /** A file with one record of `entity` and a broken IfcMaterial, and the field ledger's answer to the first: policy and verdict of each attribute. */
  async function withLedger(entity: string, values: string[], verdicts: Array<[policy: number, verdict: number]>) {
    const { entities } = await loadSchema('IFC4');
    const names = [...entities.keys()].sort();
    const head = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;";
    const rows: string[] = [], ledgerRows: string[] = [];
    let text = head;
    const add = (id: number, name: string, fields: string[], states: Array<[number, number]>) => {
      const start = text.length, keyword = start + `#${id}=`.length;
      let position = keyword + name.length + 1;
      const spans = fields.map((field, i) => {
        const from = position;
        position += field.length + 1;
        return `${from} ${from + field.length} ${states[i].join(' ')}`;
      });
      text += `#${id}=${name}(${fields.join(',')});`;
      rows.push(`R ${id} ${keyword} ${keyword + name.length} ${start} ${text.length}`);
      ledgerRows.push(`R ${id} ${names.indexOf(name)} ${fields.length} 0 ${spans.join(' ')}`);
    };
    add(1, entity, values, verdicts);
    add(2, 'IFCMATERIAL', ['$', '$', '$'], [[48, 1], [49, 0], [49, 0]]);
    text += `ENDSEC;END-ISO-10303-21;`;
    const cat = (lines: string[]) => `/bin/cat <<'END'\n${lines.join('\n')}\nEND`;
    return validateWithRattle(text, { binDir: programs(cat(rows), `case $mode in W4) exit 0;; esac; ${cat(ledgerRows)}`) });
  }

  // The policies are those of the released ledger: 51 and 52 ask for more than zero, 53 and 54 for zero or more.
  it.each<[string, string, string[], Array<[number, number]>, string]>([
    ['a range that contains zero', 'IFCCOLOURRGB', ['$', '-1.', '1.', '1.'], [[49, 0], [53, 4], [53, 0], [53, 0]], 'IfcNormalisedRatioMeasure.WR1 #1 IfcColourRgb.Red'],
    ['a range that starts above zero', 'IFCGEOMETRICREPRESENTATIONCONTEXT', ['$', '$', '0', '$', '$', '$'], [[49, 0], [49, 0], [51, 4], [49, 0], [48, 1], [49, 0]], 'IfcDimensionCount.WR1 #1 IfcGeometricRepresentationContext.CoordinateSpaceDimension'],
    ['an entity rule on a derived scale', 'IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM', ['$', '$', '$', '0.', '$', '-1.', '-2.'], [[49, 0], [49, 0], [48, 1], [52, 4], [49, 0], [52, 4], [52, 4]], 'IfcCartesianTransformationOperator.ScaleGreaterZero #1'],
  ])('names a sign error on %s and keeps the other findings', async (_name, entity, values, verdicts, finding) => {
    const report = await withLedger(entity, values, verdicts);
    expect(brief(report)).toEqual(expect.arrayContaining([finding, 'not-optional #2 IfcMaterial.Name']));
    expect(report.findings).toHaveLength(report.attestation.counts.failedFields);
    expect(report.findings.every(f => f.rule !== 'field-ledger')).toBe(true);
  });

  it.each<[string, [number, number], RegExp]>([
    ['more than zero', [51, 4], /^Name must be greater than 0, but it is 'x'/],
    ['zero or more', [54, 4], /^Name must be at least 0, but it is 'x'/],
    ['something this adapter does not know', [48, 9], /^Name is 'x', which .* verdict 9\b/],
  ])('keeps a confirmed error that it cannot name: the ledger asks for %s', async (_name, state, message) => {
    const report = await withLedger('IFCMATERIAL', ["'x'", '$', '$'], [state, [49, 0], [49, 0]]);
    expect(brief(report)).toEqual(['field-ledger #1 IfcMaterial.Name', 'not-optional #2 IfcMaterial.Name']);
    expect(report.findings[0]).toMatchObject({ category: 'schema', entity: 'IfcMaterial', check: 'field-ledger', message: expect.stringMatching(message) });
    expect(report.valid).toBe(false);
  });

  // The ledger asks for another bound than the rule sets, so the rule is not the one it found broken.
  it.each<[string, string, string[], Array<[number, number]>, string]>([
    ['a type rule that allows zero', 'IFCMATERIALLAYER', ['$', '-1.', '$', '$', '$', '$', '$'], [[49, 0], [51, 4], [49, 0], [49, 0], [49, 0], [49, 0], [49, 0]], 'IfcMaterialLayer.LayerThickness'],
    ['an entity rule that allows no zero', 'IFCCARTESIANTRANSFORMATIONOPERATOR3D', ['$', '$', '$', '-1.', '$'], [[49, 0], [49, 0], [48, 1], [54, 4], [49, 0]], 'IfcCartesianTransformationOperator3D.Scale'],
  ])('does not name %s when the ledger asks for another bound', async (_name, entity, values, verdicts, attribute) => {
    const report = await withLedger(entity, values, verdicts);
    expect(brief(report)).toEqual(expect.arrayContaining([`field-ledger #1 ${attribute}`, 'not-optional #2 IfcMaterial.Name']));
    expect(report.findings.filter(f => f.category !== 'schema')).toEqual([]);
  });

  it.each<[string, boolean]>([['SELF > 0.5', false], ['SELF > 05', false], ['SELF > 0.', true], ['SELF > 0', true]])('reads the bound in %s', async (source, zero) => {
    const schema = await loadSchema('IFC4');
    const spy = vi.spyOn(schema, 'typeRules', 'get').mockReturnValue(new Map([['IFCLABEL', [{ declaredBy: 'IfcLabel', rule: { label: 'WR1', source } }]]]) as unknown as typeof schema.typeRules);
    try {
      const report = await withLedger('IFCMATERIAL', ["'x'", '$', '$'], [[51, 4], [49, 0], [49, 0]]);
      expect(brief(report)[0]).toBe(`${zero ? 'IfcLabel.WR1' : 'field-ledger'} #1 IfcMaterial.Name`);
    } finally {
      spy.mockRestore();
    }
  });

  it('stops when the ledger could not assess a field, which says nothing about the file', async () => {
    await expect(withLedger('IFCMATERIAL', ["'x'", '$', '$'], [[48, 6], [49, 0], [49, 0]])).rejects.toThrow('could not assess #1 IfcMaterial.Name with its policy 48');
  });
});

describe.skipIf(!locateRattleBinaries().available)('every sign rule that the field ledger applies', () => {
  it.each<[SchemaRelease, string]>([['IFC2X3', 'IFC2X3'], ['IFC4', 'IFC4'], ['IFC4X3', 'IFC4X3_ADD2']])('has a name in %s, the one the generated validator uses', async (release, label) => {
    const schema = await loadSchema(release);
    // One record for each attribute of each entity, with a negative number there and nothing else.
    const fields = [...schema.entities.values()].flatMap(entity => entity.attributes.flatMap((attribute, i) => (attribute.derived ? [] : [{ entity, i }])));
    for (const value of ['-1.', '-1']) {
      const records = fields.map(({ entity, i }, n) => `#${n + 1}=${entity.upper}(${entity.attributes.map(({ derived }, j) => (j === i ? value : derived ? '*' : '$')).join(',')});`);
      const source = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('${label}'));\nENDSEC;\nDATA;\n${records.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
      const [report, js] = await Promise.all([
        validateWithRattle(source, release === 'IFC2X3' ? { expressSchema: IFC2X3_EXP } : {}), validateStepText(source),
      ]);
      const signs = report.findings.filter(f => f.check === 'field-ledger' && f.category !== 'schema');
      expect(signs.length).toBeGreaterThan(100);
      expect(report.findings.filter(f => f.rule === 'field-ledger')).toEqual([]);
      const names = new Set(js.findings.map(f => `${f.rule} #${f.instance} ${f.attribute ?? ''}`));
      // The generated validator stops at a number of the wrong kind (invalid-type) and names no rule there.
      const mistyped = new Set(js.findings.filter(f => f.rule === 'invalid-type').map(f => f.instance));
      expect(signs.filter(f => !mistyped.has(f.instance)).map(f => `${f.rule} #${f.instance} ${f.attribute ?? ''}`).filter(name => !names.has(name))).toEqual([]);
    }
  }, 60_000);
});
