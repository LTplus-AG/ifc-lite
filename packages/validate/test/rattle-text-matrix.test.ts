/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the adapter says about malformed texts and numbers, for every schema, with and without an EXPRESS schema from
 * the caller, in DATA and in HEADER. Once with the real programs, once with shell scripts that give their answers.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { loadSchema } from '../src/index.js';
import { locateRattleBinaries, validateWithRattle, type RattleOptions } from '../src/rattle/index.js';
import { runRattle } from '../src/rattle/validate.js';

const SCHEMAS = { IFC2X3: 'IFC2X3_TC1.exp', IFC4: 'IFC4_ADD2_TC1.exp', IFC4X3: 'IFC4X3.exp' } as const;
type Schema = keyof typeof SCHEMAS;

/** Expected: what is confirmed, what stays open, and whether there is a note. Only for STEP texts and numbers. */
const CASES = {
  'a clean file': { findings: [], open: [], note: false },
  'a malformed text in DATA': { material: 'a\\b', findings: ['string-syntax #1'], open: [], note: false },
  'a malformed number in DATA': { number: '5e-05', findings: [], open: ['STEP numbers'], note: false },
  'a malformed text in HEADER': { name: 'a\\b', findings: [], open: ['STEP header strings'], note: false },
  'a malformed text in HEADER behind a very long one': { name: `${'x'.repeat(200_000)}','a\\b`, findings: [], open: ['STEP header strings'], note: false },
  'a control character in UTF-8 in HEADER at level 4': { level: '4;1', name: 'a\xc2\x85b', findings: [], open: ['STEP header strings'], note: false },
  'Latin-1 in HEADER': { name: 'B\xfcro', findings: [], open: ['STEP header strings'], note: false },
  'UTF-8 in HEADER': { name: 'B\xc3\xbcro', findings: [], open: [], note: true },
  'UTF-8 in DATA': { material: 'B\xc3\xbcro', findings: [], open: ['STEP strings'], note: false },
  'UTF-8 in DATA at level 3': { level: '3;1', material: 'B\xc3\xbcro', findings: [], open: ['STEP strings'], note: false },
  'UTF-8 in both': { name: 'B\xc3\xbcro', material: 'B\xc3\xbcro', findings: [], open: ['STEP strings'], note: true },
  'UTF-8 in DATA beside a malformed escape': { material: 'B\xc3\xbc\\b', findings: ['string-syntax #1'], open: [], note: false },
  'UTF-8 in DATA beside Latin-1': { material: 'B\xc3\xbc\xfc', findings: ['string-syntax #1'], open: [], note: false },
  'UTF-8 in DATA beside a control character, at level 4': { level: '4;1', material: 'B\xc3\xbc\t', findings: [], open: ['STEP strings'], note: false },
  'a line break in DATA': { material: 'a\nb', findings: [], open: ['STEP strings'], note: false },
  'a line break in DATA, with a carriage return': { material: 'a\r\nb', findings: [], open: ['STEP strings'], note: false },
  'a tab in DATA': { material: 'a\tb', findings: [], open: ['STEP strings'], note: false },
  'U+0085 in UTF-8 in DATA at level 4': { level: '4;1', material: 'a\xc2\x85b', findings: [], open: ['STEP strings'], note: false },
  'a line break inside a directive in DATA': { material: '\\X2\\00\nE9\\X0\\', findings: [], open: ['STEP strings'], note: false },
  'a line break in DATA beside a malformed escape': { material: 'a\nb\\c', findings: ['string-syntax #1'], open: [], note: false },
  'a line break in DATA beside Latin-1': { material: 'a\nB\xfcro', findings: ['string-syntax #1'], open: [], note: false },
  'UTF-8 in HEADER at level 4': { level: '4;1', name: 'B\xc3\xbcro', findings: [], open: [], note: false },
  'UTF-8 in DATA at level 4': { level: '4;1', material: 'B\xc3\xbcro', findings: [], open: ['STEP strings'], note: false },
  'UTF-8 in DATA at a level with a tab': { level: '\t4;1', material: 'B\xc3\xbcro', findings: [], open: ['STEP strings', 'STEP header strings'], note: false },
  'Latin-1 in both at level 4': { level: '4;1', name: 'B\xfcro', material: 'B\xfcro', findings: ['string-syntax #1'], open: ['STEP header strings'], note: false },
  'both texts malformed': { name: 'a\\b', material: 'a\\b', findings: ['string-syntax #1'], open: ['STEP header strings'], note: false },
} satisfies Record<string, { level?: string; material?: string; number?: string; name?: string; findings: string[]; open: string[]; note: boolean }>;
type Case = { level?: string; material?: string; number?: string; name?: string; findings: string[]; open: string[]; note: boolean };

const combinations = (Object.keys(SCHEMAS) as Schema[]).flatMap(schema => [true, false].flatMap(express =>
  Object.entries<Case>(CASES).map(([label, given]) => [`${schema} ${express ? 'with' : 'without'} its schema file, ${label}`, schema, express, given] as const)));

function fileOf(schema: Schema, { level = '2;1', material = 'steel', number, name = 'a.ifc' }: Case): { source: Buffer; type: string; args: string[] } {
  const type = number ? 'IFCDIRECTION' : 'IFCMATERIAL';
  const args = number ? [`(${number},0.)`] : [`'${material}'`, ...(schema === 'IFC2X3' ? [] : ['$', '$'])];
  const header = `HEADER;FILE_DESCRIPTION(('x'),'${level}');FILE_NAME('${name}','2026-01-01T00:00:00',('a'),('b'),'c','d','');FILE_SCHEMA(('${schema}'));ENDSEC;`;
  return { source: Buffer.from(`ISO-10303-21;${header}DATA;#1=${type}(${args.join(',')});ENDSEC;END-ISO-10303-21;`, 'latin1'), type, args };
}

/** Without a schema file no program reads the strings of an IFC2X3 file, so they stay open and nothing is confirmed. */
const expected = (schema: Schema, express: boolean, { findings, open }: Case) =>
  (schema === 'IFC2X3' && !express ? { findings: [], open: ['STEP strings', ...open.filter(label => label !== 'STEP strings')] } : { findings, open });

async function run(source: Buffer, options: RattleOptions) {
  const report = await validateWithRattle(source, { ...options, ordinaryChecks: false });
  return {
    valid: report.valid, note: report.headerNote !== undefined, all: report.findings.map(f => f.rule),
    findings: report.findings.filter(f => f.rule === 'string-syntax').map(f => `${f.rule} #${f.instance}`),
    open: report.notEvaluated.map(({ label }) => label).filter(label => label.startsWith('STEP ')).sort((a, b) => b.localeCompare(a)),
  };
}

const temporary: string[] = [];
afterAll(() => temporary.forEach(dir => rmSync(dir, { recursive: true, force: true })));
function folder(programs: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'rattle-text-'));
  temporary.push(dir);
  for (const [name, answer] of Object.entries(programs)) writeFileSync(join(dir, name), `#!/bin/sh\nread -r mode; /bin/cat > /dev/null\n${answer}\n`, { mode: 0o755 });
  return dir;
}

/** The programs answer as v0.1.0 does. `refused`: a dangling reference, for which `ifc-certify` gives no report. */
async function standIns(schema: Schema, given: Case, refused = false): Promise<{ source: Buffer; binDir: string }> {
  const { source, type, args } = fileOf(schema, given);
  const { entities } = await loadSchema(schema);
  const start = source.indexOf('#1='), keyword = start + 3, end = source.indexOf(';', start + 3 + type.length + args.join(',').length) + 1;
  let at = keyword + type.length + 1;
  const fields = args.map(arg => {
    const field = ` ${at} ${at + arg.length} 48 0`;
    at += arg.length + 1;
    return field;
  });
  const ledger = `R 1 ${[...entities.keys()].sort().indexOf(type)} ${args.length} 0${fields.join('')}`;
  const summary = `CERTIFY 1\nS 1${' 0'.repeat(13)}`;
  const text = keyword + type.length + 1;
  const strings = given.material ? `\nX 1 ${text} ${text + args[0].length}` : '';
  const print = (lines: string) => `/bin/cat <<'END'\n${lines}\nEND\n`;
  const certify = `case $mode in F*) ${print(`${summary}\n${ledger}`)};; *) ${print(summary + strings)};; esac\nexit ${strings ? 1 : 0}`;
  return {
    source,
    binDir: folder({
      'ifc-parse': print(`R 1 ${keyword} ${keyword + type.length} ${start} ${end}`), 'ifc-check': refused ? 'exit 3' : 'exit 0',
      'ifc-certify': refused ? 'exit 2' : certify, 'ifc-exp': refused ? 'exit 1' : print(ledger),
      'ifc-project': 'exit 0', 'ifc-place': 'exit 0', 'ifc-rel': 'exit 0', 'ifc-bind': 'exit 0',
    }),
  };
}

const linux = process.platform === 'linux' && process.arch === 'x64';

describe.skipIf(!linux)('texts and numbers, with stand-ins', () => {
  it.each(combinations)('%s', async (_label, schema, express, given) => {
    const { source, binDir } = await standIns(schema, given);
    const report = await run(source, { binDir, ...(express ? { expressSchema: Buffer.from('schema') } : {}) });
    expect({ findings: report.findings, open: report.open, note: report.note }).toEqual({ ...expected(schema, express, given), note: given.note });
  });

  it.each(combinations.filter(([label]) => !label.includes('number')))('%s, when ifc-certify refuses the file because of another defect', async (_label, schema, express, given) => {
    const { source, binDir } = await standIns(schema, { ...given, number: '1.' }, true);
    const file = Buffer.from(source.toString('latin1').replace('(1.,0.)', '(#9,0.)'), 'latin1');
    const report = await run(file, { binDir, ...(express ? { expressSchema: Buffer.from('schema') } : {}) });
    expect(report.all).toContain('reference-integrity');
    expect({ findings: report.findings, open: report.open, note: report.note }).toEqual({
      findings: [], open: ['STEP strings', ...given.open.filter(label => label === 'STEP header strings')], note: given.note,
    });
  });

  it('makes control characters visible in the message about a text in DATA', async () => {
    const { source, binDir } = await standIns('IFC4', { material: 'a\x1b[31mb\xc2\x85\\c', findings: [], open: [], note: false });
    const { findings } = await validateWithRattle(source, { binDir, ordinaryChecks: false });
    expect(findings.map(({ message }) => message)).toEqual([expect.stringMatching(/ is malformed: 'a<1B>\[31mb<85>\\c'$/)]);
  });

  it.each(['2;1', '3;1', '4;1', 'x'])('keeps every other error beside a text in UTF-8, whichever comes first: level %s', async level => {
    const texts = ['B\xc3\xbcro', 'a\\b', 'a\nb'], { entities } = await loadSchema('IFC4');
    // The fourth record lacks its mandatory name.
    const records = [...texts.map(text => `'${text}'`), '$'].map((name, i) => `#${i + 1}=IFCMATERIAL(${name},$,$);`);
    const head = `ISO-10303-21;HEADER;FILE_DESCRIPTION(('x'),'${level}');FILE_NAME('a','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;DATA;`;
    const source = Buffer.from(`${head}${records.join('')}ENDSEC;END-ISO-10303-21;`, 'latin1');
    const rows = records.map((record, i) => {
      const start = source.indexOf(record, 0, 'latin1'), name = start + '#1=IFCMATERIAL('.length, end = name + (i < 3 ? texts[i].length + 2 : 1);
      return { start, name, end, last: start + record.length };
    });
    const type = [...entities.keys()].sort().indexOf('IFCMATERIAL');
    const print = (lines: string[]) => `/bin/cat <<'END'\n${lines.join('\n')}\nEND\n`;
    const none = { 'ifc-check': 'exit 0', 'ifc-project': 'exit 0', 'ifc-place': 'exit 0', 'ifc-rel': 'exit 0', 'ifc-bind': 'exit 0' };
    const report = await validateWithRattle(source, {
      ordinaryChecks: false, binDir: folder({
        ...none,
        'ifc-parse': print(rows.map(({ start, last }, i) => `R ${i + 1} ${start + 3} ${start + 14} ${start} ${last}`)),
        'ifc-exp': print(rows.map(({ name, end }, i) => `R ${i + 1} ${type} 3 0 ${name} ${end} ${i < 3 ? 48 : 36} ${i < 3 ? 0 : 1} ${end + 1} ${end + 2} 36 0 ${end + 3} ${end + 4} 36 0`)),
        'ifc-certify': `${print([`CERTIFY 1\nS 4 1${' 0'.repeat(12)}`, ...rows.slice(0, 3).map(({ name, end }, i) => `X ${i + 1} ${name} ${end}`)])}exit 1`,
      }), expressSchema: Buffer.from('schema'),
    });
    expect(report.findings.map(({ rule, instance }) => `${rule} #${instance}`).sort()).toEqual(['not-optional #4', 'string-syntax #2']);
    expect(report.notEvaluated.filter(({ label }) => label === 'STEP strings').map(({ reason }) => reason)).toEqual([expect.stringContaining('such as "ü" in #1. '), expect.stringContaining('a tab or another control character, the first in #3. ')]);
    expect(report.valid).toBe(false);
  });

  it('says nothing about header strings beside a syntax error, when a text of the header has no end', async () => {
    const { source, binDir } = await standIns('IFC4', { material: "it''s a\\b", findings: [], open: [], note: false }, true);
    const file = Buffer.from(source.toString('latin1').replace('ENDSEC;DATA', "FILE_POPULATION('a\\b);ENDSEC;DATA"), 'latin1');
    writeFileSync(join(binDir, 'ifc-parse'), "#!/bin/sh\n/bin/cat > /dev/null\necho 'E 46'\n");
    writeFileSync(join(binDir, 'ifc-check'), '#!/bin/sh\n/bin/cat > /dev/null\nexit 1\n');
    const report = await run(file, { binDir, expressSchema: Buffer.from('schema') });
    expect(report).toMatchObject({ valid: false, all: ['record-syntax'], open: ['STEP strings'], note: false });
  });

  /** `undecided` keeps `compareWithJsValidator` from saying that both validators agree. */
  it.each<[string, Case, string | undefined, boolean]>([
    ['UTF-8 at level 4, which ifc-certify does not know', CASES['UTF-8 in DATA at level 4'], undefined, false],
    ['a malformed text in the header', CASES['a malformed text in HEADER'], undefined, false],
    ['a refusal that a dangling reference explains', { number: '(#9,0.)', findings: [], open: [], note: false }, 'exit 3', false],
    ['a refusal that nothing explains', CASES['a clean file'], 'exit 0', true],
  ])('%s: undecided only when no finding or known limit explains it', async (_label, given, check, undecided) => {
    const { source, binDir } = await standIns('IFC4', given);
    if (check) {
      writeFileSync(join(binDir, 'ifc-check'), `#!/bin/sh\n/bin/cat > /dev/null\n${check}\n`);
      writeFileSync(join(binDir, 'ifc-certify'), '#!/bin/sh\n/bin/cat > /dev/null\nexit 2\n');
    }
    const run = await runRattle(source, { binDir, ordinaryChecks: false, ...(check ? { expressSchema: Buffer.from('schema') } : {}) });
    expect(run.report.notEvaluated.map(({ label }) => label)).toContain(given.name ? 'STEP header strings' : 'STEP strings');
    expect(run.undecided).toBe(undecided);
  });
});

const installed = locateRattleBinaries();
const complete = Boolean(installed.binaries['ifc-schema-check'] || installed.binaries['ifc-certify'])
  && ['ifc-exp', 'ifc-where', 'ifc-type'].every(name => name in installed.binaries)
  && Object.keys(installed.bundles).length > 0;

describe.skipIf(!complete)('texts and numbers, with the real programs', () => {
  it.each(combinations)('%s', async (_label, schema, express, given) => {
    const expressSchema = readFileSync(fileURLToPath(new URL(`../../codegen/schemas/${SCHEMAS[schema]}`, import.meta.url)));
    const report = await run(fileOf(schema, given).source, express ? { expressSchema } : {});
    const { findings, open } = expected(schema, express, given);
    expect(report).toEqual({ valid: schema !== 'IFC2X3' && findings.length + open.length === 0, note: given.note, all: findings.map(() => 'string-syntax'), findings, open });
  }, 60_000);
});
