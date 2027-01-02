/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite validate --verified` must not call a file valid while a check or a rule has given no answer.
 * An error is an error first (exit 1); without one, an open check means exit 2.
 * Tests that need the verified programs skip when IFC_LITE_RATTLE_BIN does not provide them.
 */

import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
const complete = Boolean((installed.binaries['ifc-schema-check'] || installed.binaries['ifc-certify']) && installed.binaries['ifc-exp']) && Object.keys(installed.bundles).length === 6;

describe.skipIf(!complete)('validate --verified with the verified programs', () => {
  const NEVER_VALID = /^ {2}VALID\b|Verified: valid/m;
  const verified = (file: string, ...more: string[]) => run([file, '--verified', ...more]);
  const old = (file: string) => verified(file, '--rattle-schema', IFC2X3_EXP);

  it('accepts a file when every check is complete', async () => {
    expect(await verified(VALID)).toMatchObject({ exitCode: 0, banner: 'VALID (not everything proved)' });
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

  it.each<[string, string, string, typeof old]>([
    ['IFC2X3', IFC2X3, '', old], ['IFC4', readFileSync(VALID, 'latin1'), ',$,$', verified],
  ])('leaves a string in UTF-8 in an %s file open, and still shows an error beside it', async (schema, text, rest, check) => {
    const file = (name: string, ...values: string[]) => write(`${schema}-${name}.ifc`, addRecords(text, values.map((value, i) => `#${9000 + i}=IFCMATERIAL('${value}'${rest});`).join('\n')));
    const alone = await check(file('utf8', 'B\xc3\xbcro'));
    expect(alone).toMatchObject({ exitCode: 2, banner: 'NOT EVALUATED' });
    expect(alone.stdout).not.toMatch(NEVER_VALID);
    expect(alone.stdout).not.toContain('string-syntax');
    expect(alone.stdout).toMatch(/verified-not-evaluated: STEP strings was not evaluated: At least one text .* such as "ü" in #9000\. /);
    const beside = await check(file('utf8-error', 'B\xc3\xbcro', 'a\\b'));
    expect(beside).toMatchObject({ exitCode: 1, banner: 'INVALID' });
    expect(beside.stdout).toContain('such as "ü" in #9000');
    expect(beside.stdout).toMatch(/\[ERR\] string-syntax: #9001/);
    const latin1 = await check(file('latin1', 'B\xfcro'));
    expect(latin1).toMatchObject({ exitCode: 1, banner: 'INVALID' });
    expect(latin1.stdout).toMatch(/\[ERR\] string-syntax: #9000/);
  }, 60_000);

  it('leaves a malformed string in the file header open, and only notes one in UTF-8', async () => {
    const text = readFileSync(VALID, 'latin1');
    const named = (name: string, value: string) => {
      const changed = text.replace(/(FILE_NAME\s*\(\s*)'[^']*'/, (_, start: string) => `${start}'${value}'`);
      expect(changed).not.toBe(text);
      return verified(write(`${name}.ifc`, changed));
    };
    const malformed = await named('header-escape', 'a\\b');
    expect(malformed).toMatchObject({ exitCode: 2, banner: 'NOT EVALUATED' });
    expect(malformed.stdout).toMatch(/verified-not-evaluated: STEP header strings was not evaluated: 1 string, the first in FILE_NAME at bytes \d+ to \d+, which holds a malformed escape: 'a\\b'/);
    const utf8 = await named('header-utf8', 'B\xc3\xbcro');
    expect(utf8).toMatchObject({ exitCode: 0, banner: 'VALID (not everything proved)' });
    expect(utf8.stdout).toMatch(/^ {2}Note: At least one text in the file header .* such as "ü" in FILE_NAME\. /m);
  }, 60_000);

  it.each(['2;1', '3;1', '4;1'])('leaves a string in UTF-8 in the DATA section open, and still shows an error beside it: level %s', async level => {
    const text = readFileSync(VALID, 'latin1').replace(/'2;1'/, `'${level}'`), utf8 = "#9000=IFCMATERIAL('B\xc3\xbcro',$,$);";
    expect(text).toContain(`'${level}'`);
    const alone = await verified(write('data-utf8.ifc', addRecords(text, utf8)));
    expect(alone).toMatchObject({ exitCode: 2, banner: 'NOT EVALUATED' });
    expect(alone.stdout).toMatch(/verified-not-evaluated: STEP strings was not evaluated: At least one text .* such as "ü" in #9000\. /);
    const beside = await verified(write('data-utf8-error.ifc', addRecords(text, `${utf8}\n#9001=IFCMATERIAL($,$,$);`)));
    expect(beside).toMatchObject({ exitCode: 1, banner: 'INVALID' });
    expect(beside.stdout).toContain('such as "ü" in #9000');
    expect(beside.stdout).toMatch(/\[ERR\] not-optional: #9001/);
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

const CLEAN = path('../../../../apps/certify-web/public/samples/clean-ifc4.ifc');
const CORPUS = path('../../../validate/parity/corpus/');

/** The clean sample with one change. Fails when the text to replace is not there, so no case can test an unchanged file. */
function changed(name: string, from: string, to: string): string {
  const text = readFileSync(CLEAN, 'latin1');
  if (!text.includes(from)) throw new Error(`${CLEAN} does not contain ${from}`);
  return write(`${name}.ifc`, text.replace(from, () => to));
}
const withRecords = (name: string, records: string) => write(`${name}.ifc`, addRecords(readFileSync(CLEAN, 'latin1'), records));
const latitude = (name: string, value: string) => changed(name, '$,.ELEMENT.,$,$,$,$,$);', `$,.ELEMENT.,${value},$,$,$,$);`);

/** Every rule here is outside the verified programs. `--express` finds it broken, so `--verified` must not exit 0, and must not exit 1 either. */
const BROKEN_ELSEWHERE: Array<[string, string, string[]]> = [
  ['a header author that is no list', join(CORPUS, 'broken/header-author-not-list.ifc'), ['FILE_NAME.author']],
  ['the same header in IFC4X3', join(CORPUS, 'ifc4x3/broken/header-author-not-list.ifc'), ['FILE_NAME.author']],
  ['99 minutes of latitude', latitude('lat-minutes-99', '(47,99,10)'), ['IfcCompoundPlaneAngleMeasure.MinutesInRange']],
  ['a latitude with two signs', latitude('lat-mixed-sign', '(47,-9,10)'), ['IfcCompoundPlaneAngleMeasure.ConsistentSign']],
  ['99 seconds of latitude', latitude('lat-seconds', '(47,9,99,0)'), ['IfcCompoundPlaneAngleMeasure.SecondsInRange']],
  ['an unknown box alignment', withRecords('box-align', "#975=IFCPLANAREXTENT(1.,1.);\n#976=IFCTEXTLITERALWITHEXTENT('x',#33,.LEFT.,#975,'nowhere');"), ['IfcBoxAlignment.WR1']],
  ['an unknown font style', withRecords('font-style', "#977=IFCTEXTSTYLEFONTMODEL('f',('Arial'),'wobbly','x','900000',IFCPOSITIVELENGTHMEASURE(1.));"), ['IfcFontStyle.WR1', 'IfcFontVariant.WR1']],
];

describe.skipIf(!complete)('validate --verified on rules that no verified program checks', () => {
  it.each(BROKEN_ELSEWHERE)('leaves %s open: exit 2, not 0 and not 1', async (_name, file, rules) => {
    const express = await run([file, '--express', '--json']);
    expect(express.exitCode).toBe(1);
    expect(JSON.parse(express.stdout).express.findings.map((f: { rule: string }) => f.rule)).toEqual(expect.arrayContaining(rules));

    const text = await run([file, '--verified']);
    expect(text).toMatchObject({ exitCode: 2, banner: 'NOT EVALUATED' });
    for (const rule of rules) expect(text.stdout).toContain(`[ERR] verified-not-evaluated: ${rule} is open: `);
    const json = JSON.parse((await run([file, '--verified', '--json'])).stdout);
    expect(json).toMatchObject({ valid: false, status: 'not-evaluated', verified: { status: 'not-evaluated', findings: [] } });
  }, 60_000);

  it('keeps exit 1 when a verified error comes on top, and names both', async () => {
    const both = write('both.ifc', addRecords(readFileSync(latitude('lat-both', '(47,99,10)'), 'latin1'), '#9000=IFCREPRESENTATIONMAP($,$);'));
    const result = await run([both, '--verified']);
    expect(result).toMatchObject({ exitCode: 1, banner: 'INVALID' });
    expect(result.stdout).toContain('[ERR] not-optional: #9000');
    expect(result.stdout).toContain('verified-not-evaluated: IfcCompoundPlaneAngleMeasure.MinutesInRange is open: ');
  }, 60_000);

  it.each([['the clean sample', CLEAN], ['a correct latitude', latitude('lat-ok', '(47,9,10)')], ['IFC4X3', join(CORPUS, 'ifc4x3/base.ifc')]])('still exits 0 for %s, and says which part is not proved', async (_name, file) => {
    const result = await run([file, '--verified']);
    expect(result).toMatchObject({ exitCode: 0, banner: 'VALID (not everything proved)' });
    expect(result.stdout).toMatch(/Verified: no violation found, all 9 checks of the Rattle programs complete/);
    expect(result.stdout).toMatch(/Not proved: the ordinary checker @ifc-lite\/validate checked these parts and found no broken rule \(\d+ rule evaluations\)/);
    expect(JSON.parse((await run([file, '--verified', '--json'])).stdout)).toMatchObject({ verified: { ordinary: { checker: '@ifc-lite/validate', status: 'complete', open: 0 } } });
  }, 60_000);
});

// Runs without the verified programs, so that no CI run can skip it: shell scripts repeat their recorded answers.
describe.skipIf(process.platform !== 'linux' || process.arch !== 'x64')('validate --verified on a latitude with 99 minutes', () => {
  const recorded = JSON.parse(readFileSync(path('../../test/fixtures/rattle-latitude.json'), 'utf8')) as Record<'source' | 'parse' | 'certify' | 'type' | 'where', string[]> & { rules: unknown };
  const site = (name: string, minutes: '09' | '99') => write(`${name}-${minutes}.ifc`, `${recorded.source.join('\n').replace('(47,09,10)', `(47,${minutes},10)`)}\n`);
  function programs(unified: 'ifc-schema-check' | 'ifc-certify' = 'ifc-schema-check'): string {
    const folder = mkdtempSync(join(directory, 'recorded-'));
    const answers = { 'ifc-parse': recorded.parse, [unified]: recorded.certify, 'ifc-type': recorded.type, 'ifc-where': recorded.where, 'ifc-check': [], 'ifc-bind': [], 'ifc-rel': [], 'ifc-project': [], 'ifc-place': [] };
    for (const [name, lines] of Object.entries(answers)) {
      writeFileSync(join(folder, name), `#!/bin/sh\n/bin/cat > /dev/null\n${lines.length ? `/bin/cat <<'END'\n${lines.join('\n')}\nEND\n` : ''}`);
      chmodSync(join(folder, name), 0o755);
    }
    writeFileSync(join(folder, 'ifc4.where.json'), JSON.stringify(recorded.rules));
    for (const table of ['ifc4.wherebin', 'ifc4.typebin']) writeFileSync(join(folder, table), 'recorded');
    return folder;
  }

  it('does not exit 0, although every verified check is complete', async () => {
    const result = await run([site('recorded', '99'), '--verified', '--rattle-bin', programs()]);
    expect(result).toMatchObject({ exitCode: 2, banner: 'NOT EVALUATED' });
    expect(result.stdout).toContain('all 9 checks of the Rattle programs complete');
    expect(result.stdout).toContain('verified-not-evaluated: IfcCompoundPlaneAngleMeasure.MinutesInRange is open: ');
  });

  it.each(['ifc-schema-check', 'ifc-certify'] as const)('exits 0 with 9 minutes (%s), so nothing else in the file is open', async unified => {
    expect(await run([site('recorded', '09'), '--verified', '--rattle-bin', programs(unified)])).toMatchObject({ exitCode: 0, banner: 'VALID (not everything proved)' });
  });

  it.skipIf(!complete)('has the same answers from the real programs', async () => {
    for (const minutes of ['09', '99'] as const) {
      const answer = async (...more: string[]) => {
        const { verified } = JSON.parse((await run([site('real', minutes), '--verified', '--json', ...more])).stdout);
        const { counts, checks, whereApplications, typeSlotsChecked } = verified.attestation;
        return { counts, checks, whereApplications, typeSlotsChecked, findings: verified.findings, open: verified.notEvaluated };
      };
      expect(await answer('--rattle-bin', programs())).toEqual(await answer());
    }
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

  it('shows a note about the header and keeps the file valid', async () => {
    const headerNote = '1 string, the first in FILE_NAME';
    const noted: Deps = { validateVerified: async (...input) => ({ ...await answer([])!.validateVerified!(...input), valid: true, notEvaluated: [], headerNote }) };
    const result = await run([VALID, '--verified'], noted);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(`\n  Note: ${headerNote}\n`);
    expect(JSON.parse((await run([VALID, '--verified', '--json'], noted)).stdout)).toMatchObject({ valid: true, verified: { valid: true, headerNote } });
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

describe.skipIf(process.platform !== 'linux' || process.arch !== 'x64')('a file with an ambiguous text', () => {
  it.each([['header', (text: string) => text.replace(/(FILE_NAME\s*\(\s*')/, "$1\\S\\'")], ['DATA', (text: string) => addRecords(text, "#9000=IFCMATERIAL('5\\S\\' b',$,$);")]] as const)('gives 2 and the whole advice, and no error of the programs: %s', async (_place, change) => {
    const bin = mkdtempSync(join(tmpdir(), 'validate-ambiguous-'));
    // Each stand-in ends with 0, and the first one reports a syntax error.
    for (const name of ['ifc-parse', 'ifc-check', 'ifc-project', 'ifc-place', 'ifc-rel', 'ifc-bind']) writeFileSync(join(bin, name), `#!/bin/sh\n/bin/cat > /dev/null\n${name === 'ifc-parse' ? "echo 'E 46'\n" : ''}`, { mode: 0o755 });
    try {
      const file = write('ambiguous.ifc', change(readFileSync(VALID, 'latin1')));
      const { exitCode, stdout } = await run([file, '--verified', '--rattle-bin', bin]);
      expect(stdout).toContain('NOT EVALUATED:');
      expect(stdout).toMatch(/^ {2}Verified: not checked, no program ran on this file$/m);
      expect(stdout).toMatch(/verified-not-evaluated: whole file was not evaluated: This file writes a special character, .* and check the file again\.\n/);
      expect(stdout).not.toContain('record-syntax');
      expect(exitCode).toBe(2);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });

  it('distinguishes a v0.3.0 exit-65 refusal from the pre-execution ambiguity guard', async () => {
    const bin = mkdtempSync(join(tmpdir(), 'validate-exit65-'));
    for (const name of ['ifc-parse', 'ifc-check', 'ifc-schema-check']) {
      writeFileSync(join(bin, name), '#!/bin/sh\n/bin/cat > /dev/null\necho "NOT SUPPORTED"\nexit 65\n', { mode: 0o755 });
    }
    try {
      const { exitCode, stdout } = await run([VALID, '--verified', '--rattle-bin', bin]);
      expect(exitCode).toBe(2);
      expect(stdout).toContain('NOT EVALUATED:');
      expect(stdout).toMatch(/^ {2}Verified: not checked, the verified programs refused this file as unsupported$/m);
      expect(stdout).not.toContain('no program ran on this file');
      expect(stdout).toContain('verified-not-evaluated: whole file was not evaluated: The verified programs do not support this file (NOT SUPPORTED).');
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});
