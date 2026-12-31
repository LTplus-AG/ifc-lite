/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite validate --verified` must not call a file valid while a check or a rule has given no answer.
 * An error is an error first (exit 1); without one, an open check means exit 2.
 * Tests that need the verified programs skip when IFC_LITE_RATTLE_BIN does not provide them.
 */

import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { locateRattleBinaries, type RattleValidationReport } from '@ifc-lite/validate/rattle';
import { validateCommand } from './validate.js';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const VALID = path('../../../validate/parity/corpus/base-ifc4.ifc');
const GRID = path('../../../../rust/processing/tests/fixtures/issue_14108_indexed_grid.ifc');
const IFC2X3_EXP = path('../../../codegen/schemas/IFC2X3_TC1.exp');

const directory = mkdtempSync(join(tmpdir(), 'validate-open-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));
const write = (name: string, text: string) => {
  const file = join(directory, name);
  writeFileSync(file, text, 'latin1');
  return file;
};
const addRecords = (text: string, records: string) => text.replace(/ENDSEC;\s*END-ISO/, `${records}\n$&`);

/** The smallest IFC2X3 file without an error, structural or in the schema. */
const IFC2X3 = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('small.ifc','2026-12-31T00:00:00',('a'),('b'),'c','d','e');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCPERSON($,'A',$,$,$,$,$,$);
#2=IFCORGANIZATION($,'B',$,$,$);
#3=IFCPERSONANDORGANIZATION(#1,#2,$);
#4=IFCAPPLICATION(#2,'1','C','D');
#5=IFCOWNERHISTORY(#3,#4,$,.ADDED.,$,$,$,0);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#7=IFCUNITASSIGNMENT((#6));
#8=IFCCARTESIANPOINT((0.,0.,0.));
#9=IFCAXIS2PLACEMENT3D(#8,$,$);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#9,$);
#11=IFCPROJECT('0Test00000000000000001',#5,'P',$,$,$,$,(#10),#7);
#12=IFCSITE('0Test00000000000000002',#5,'S',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#13=IFCBUILDING('0Test00000000000000003',#5,'B',$,$,$,$,$,.ELEMENT.,$,$,$);
#14=IFCBUILDINGSTOREY('0Test00000000000000004',#5,'F',$,$,$,$,$,.ELEMENT.,$);
#15=IFCRELAGGREGATES('0Test00000000000000005',#5,$,$,#11,(#12));
#16=IFCRELAGGREGATES('0Test00000000000000006',#5,$,$,#12,(#13));
#17=IFCRELAGGREGATES('0Test00000000000000007',#5,$,$,#13,(#14));
#18=IFCFURNISHINGELEMENT('0Test00000000000000008',#5,'E',$,$,$,$,$);
#19=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Test00000000000000009',#5,$,$,(#18),#14);
ENDSEC;
END-ISO-10303-21;
`;

/** The grid file without its only structural error. Three answers of one rule stay UNKNOWN. */
function gridWithSite(): string {
  const grid = readFileSync(GRID, 'latin1').replace('#1,(#31))', '#1,(#9001))');
  return write('grid-with-site.ifc', addRecords(grid, `#9001=IFCSITE('0Test00000000000000009',$,'S',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#9002=IFCRELAGGREGATES('0Test0000000000000000A',$,$,$,#9001,(#31));`));
}

type Deps = Parameters<typeof validateCommand>[1];
async function run(args: string[], deps?: Deps) {
  let stdout = '';
  vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { stdout += String(chunk); return true; });
  process.exitCode = 0;
  try {
    await validateCommand(args, deps);
    return { exitCode: process.exitCode, stdout, banner: /^ {2}(.+?): /m.exec(stdout)?.[1] };
  } finally {
    vi.restoreAllMocks();
  }
}
afterEach(() => { process.exitCode = 0; });

const installed = locateRattleBinaries();
const complete = Boolean(installed.binaries['ifc-certify'] && installed.binaries['ifc-exp']) && Object.keys(installed.bundles).length === 6;

describe.skipIf(!complete)('validate --verified with the verified programs', () => {
  const NEVER_VALID = /^ {2}VALID:|Verified: valid/m;
  const verified = (file: string, ...more: string[]) => run([file, '--verified', ...more]);
  const old = (file: string) => verified(file, '--rattle-schema', IFC2X3_EXP);

  it('accepts a file when every check is complete', async () => {
    expect(await verified(VALID)).toMatchObject({ exitCode: 0, banner: 'VALID' });
  }, 60_000);

  it('does not call a file valid whose only open point is a rule without an answer', async () => {
    const withSite = gridWithSite();
    expect((await run([withSite, '--express'])).exitCode).toBe(0);
    const result = await verified(withSite);
    expect(result).toMatchObject({ exitCode: 2, banner: 'NOT EVALUATED' });
    expect(result.stdout).not.toMatch(NEVER_VALID);
    expect(result.stdout).toMatch(/\[ERR\] verified-not-evaluated: .*IfcIndexedPolyCurve\.Consecutive.*\b3\b/);
  }, 60_000);

  it('keeps exit 1 for a structural error and still names the rule without an answer', async () => {
    const result = await verified(GRID);
    expect(result).toMatchObject({ exitCode: 1, banner: 'INVALID' });
    expect(result.stdout).not.toMatch(NEVER_VALID);
    expect(result.stdout).toContain('[ERR] required-entity: Missing required entity: IFCSITE');
    expect(result.stdout).toMatch(/verified-not-evaluated: .*IfcIndexedPolyCurve\.Consecutive/);
  }, 60_000);

  it('does not call an IFC2X3 file valid, because no program checks INVERSE and UNIQUE there', async () => {
    expect((await run([write('small.ifc', IFC2X3), '--express'])).exitCode).toBe(0);
    // The same containment twice. The EXPRESS checks find it; the verified programs have no answer.
    const twice = write('twice.ifc', addRecords(IFC2X3, "#20=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Test0000000000000000A',#5,$,$,(#18),#14);"));
    expect((await run([twice, '--express'])).exitCode).toBe(1);
    const result = await old(twice);
    expect(result).toMatchObject({ exitCode: 2, banner: 'NOT EVALUATED' });
    expect(result.stdout).not.toMatch(NEVER_VALID);
    expect(result.stdout).toMatch(/verified-not-evaluated: .*INVERSE.*UNIQUE/);
  }, 60_000);

  it('names a malformed string in an IFC2X3 file', async () => {
    const result = await old(write('string.ifc', addRecords(IFC2X3, "#20=IFCMATERIAL('a\\b');")));
    expect(result).toMatchObject({ exitCode: 1, banner: 'INVALID' });
    expect(result.stdout).not.toMatch(NEVER_VALID);
    expect(result.stdout).toMatch(/\[ERR\] string-syntax: #20 IfcMaterial: The string at bytes \d+ to \d+ is malformed: 'a\\b'/);
  }, 60_000);

  it('does not call a file valid when the rule tables are missing beside the programs, and names both checks', async () => {
    const programs = mkdtempSync(join(directory, 'programs-'));
    for (const [name, file] of Object.entries(installed.binaries)) copyFileSync(file, join(programs, name));
    const result = await verified(VALID, '--rattle-bin', programs);
    expect(result).toMatchObject({ exitCode: 2, banner: 'NOT EVALUATED' });
    expect(result.stdout).not.toMatch(NEVER_VALID);
    expect(result.stdout).toMatch(/verified-not-evaluated: entity WHERE rules was not/);
    expect(result.stdout).toMatch(/verified-not-evaluated: attribute value types was not/);
  }, 60_000);

  it('names a number that STEP does not allow', async () => {
    const result = await verified(write('number.ifc', addRecords(readFileSync(VALID, 'latin1'), '#9001=IFCCARTESIANPOINT((5E-05,0.,0.));')));
    expect(result).toMatchObject({ exitCode: 2, banner: 'NOT EVALUATED' });
    expect(result.stdout).toMatch(/verified-not-evaluated: STEP numbers was not evaluated: 1 malformed number, the first in #9001 .*5E-05/);
  }, 60_000);
});

describe.skipIf(!complete)('validate --verified --json', () => {
  it.each([
    ['a clean file', VALID, 0], ['a broken file', path('../../../validate/parity/corpus/broken/wall-missing-globalid.ifc'), 1],
    ['a structural error', GRID, 1], ['an unanswered rule', gridWithSite(), 2],
  ])('says the same as the exit code for %s', async (_name, file, exitCode) => {
    const result = await run([file, '--verified', '--json']);
    const { valid, status } = JSON.parse(result.stdout) as { valid: boolean; status: string };
    expect({ exitCode: result.exitCode, valid, status }).toEqual({ exitCode, valid: exitCode === 0, status: ['valid', 'invalid', 'not-evaluated'][exitCode] });
  }, 60_000);

  it.each<[string, string[], number]>([['no findings', [], 2], ['an EXPRESS finding', ['schema'], 1]])('counts --express beside it: unfinished with %s', async (_name, categories, exitCode) => {
    const findings = [...categories, 'evaluation_error'].map(category => ({ category, rule: 'x', message: 'm' }));
    const result = await run([VALID, '--verified', '--express', '--json'], {
      validateExpress: async () => ({ schema: 'IFC4_ADD2_TC1', valid: false, findings, notEvaluated: [], stats: {} }) as never,
    });
    expect(result.exitCode).toBe(exitCode);
    expect(JSON.parse(result.stdout)).toMatchObject({ valid: false, verified: { valid: true } });
  }, 60_000);
});

describe('validate --verified puts an error before an open check', () => {
  const open = { scope: 'schema', owner: 'rattle', label: 'local placements', reason: 'The verified program did not finish within 1 ms' };
  const finding = { category: 'schema', rule: 'not-optional', instance: 42, entity: 'IfcWall', message: 'a mandatory attribute is unset', check: 'field-ledger' };
  const answer = (findings: unknown[]): Deps => ({
    validateVerified: async () => ({
      schema: 'IFC4_ADD2_TC1', schemaIdentifiers: ['IFC4'], valid: false, findings, notEvaluated: [open],
      attestation: {
        engine: 'rattle', transport: 'local', sourceSha256: 'b'.repeat(64), checks: {}, notCovered: [],
        counts: { records: 1, fields: 1, findings: findings.length }, placements: { total: 0, rational: 0, irrational: 0, errors: 0 },
      },
    }) as unknown as RattleValidationReport,
  });

  it.each([
    ['only an open check', VALID, [], 2, 'NOT EVALUATED'],
    ['a verified finding', VALID, [finding], 1, 'INVALID'],
    ['a structural error', GRID, [], 1, 'INVALID'],
  ])('with %s', async (_name, file, findings, exitCode, banner) => {
    const result = await run([file, '--verified'], answer(findings));
    expect(result).toMatchObject({ exitCode, banner });
    expect(result.stdout).toContain('verified-not-evaluated: local placements was not evaluated');
    const json = await run([file, '--verified', '--json'], answer(findings));
    expect(json.exitCode).toBe(exitCode);
    expect(JSON.parse(json.stdout)).toMatchObject({ valid: false, status: exitCode === 1 ? 'invalid' : 'not-evaluated', verified: { valid: false } });
  });
});
