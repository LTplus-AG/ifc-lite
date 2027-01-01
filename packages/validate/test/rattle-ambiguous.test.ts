/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A file with ambiguous characters stays open, whatever the programs would answer. Shell scripts stand in for them. */

import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ambiguityOf } from '@ifc-lite/encoding';
import { compareWithJsValidator, validateWithRattle } from '../src/rattle/index.js';

const TRIGGER = "\\S\\'";
const temporary: string[] = [];
afterAll(() => temporary.forEach(dir => rmSync(dir, { recursive: true, force: true })));

/** Every program ends with 0, or refuses the file when `parse` is an error, and leaves a file `started`. `parse` is what `ifc-parse` prints. */
function standIns(parse: string): { binDir: string; started: () => boolean } {
  const binDir = mkdtempSync(join(tmpdir(), 'rattle-ambiguous-'));
  temporary.push(binDir);
  const started = join(binDir, 'started');
  const program = (name: string, print: string, exit: number) =>
    writeFileSync(join(binDir, name), `#!/bin/sh\n/bin/cat > /dev/null\n: > '${started}'\n${print && `echo '${print}'`}\nexit ${exit}\n`, { mode: 0o755 });
  program('ifc-parse', parse, 0);
  for (const name of ['ifc-check', 'ifc-project', 'ifc-place', 'ifc-rel', 'ifc-bind', 'ifc-exp']) program(name, '', parse.startsWith('E') ? 1 : 0);
  return { binDir, started: () => existsSync(started) };
}

interface Parts { before?: string; name?: string; comment?: string; material?: string; after?: string }
const file = (schema: string, { before = '', name = 'a.ifc', comment = '', material = 'steel', after = '' }: Parts) =>
  `${before}ISO-10303-21;HEADER;FILE_DESCRIPTION(('x'),'2;1');FILE_NAME('${name}','',(''),(''),'','','');FILE_SCHEMA(('${schema}'));ENDSEC;${comment}`
  + `DATA;#1=IFCMATERIAL('${material}'${schema === 'IFC2X3' ? '' : ',$,$'});ENDSEC;END-ISO-10303-21;${after}`;

const PLACES: Array<[string, Parts]> = [
  ['in the header', { name: `5${TRIGGER}` }], ['in the header behind \\N\\S\\', { name: `\\N\\S${TRIGGER}` }], ['in the header behind \\PA\\', { name: `\\PA\\${TRIGGER}` }], ['in DATA', { material: `5${TRIGGER} b` }], ['in a comment', { comment: `/* ${TRIGGER} */` }],
  ['with a line break inside', { name: '5\\S\n\\\'' }], ['with control characters inside', { material: "5\\\0\x1fS\r\n\\\x7f\t'" }],
  ['with bytes from 0x80 inside', { material: '5\\\x80S\xff\\\xfc\'' }],
  ['a comment end with a line break inside', { comment: '/* a *\n/' }], ['a comment end in DATA', { material: "a',/* *\n\t\n/'b" }], ['a comment end in the header', { name: "a',/* *\r\n/ 'b" }], ['a comment end in a text', { material: '*\x7f/' }],
  ['three signs in a comment', { comment: '/*/ a */' }], ['three signs in a text', { material: 'a/*/b' }], ['three signs in the header', { name: 'models/*/a.ifc' }],
  ['a zero byte in a text', { material: 'a\0b' }], ['a zero byte in the header', { name: 'a\0' }], ['a zero byte between records', { comment: '\0' }], ['a zero byte at the very end', { after: '\0' }],
  ['at the very start', { before: TRIGGER }], ['at the very end', { after: TRIGGER }], ['far behind the header', { material: `${'x'.repeat(300_000)}${TRIGGER}` }],
];
const linux = process.platform === 'linux' && process.arch === 'x64';

describe.skipIf(!linux)('a file with an ambiguous text', () => {
  const cases = ['IFC2X3', 'IFC4', 'IFC4X3', 'IFC1X0'].flatMap(schema => PLACES.flatMap(([place, parts]) => [true, false].map(good => [schema, place, good, parts] as const)));
  it.each(cases)('stays open: %s, %s, programs satisfied: %s', async (schema, _place, good, parts) => {
    const text = file(schema, parts), { binDir, started } = standIns(good ? '' : 'E 46');
    // A view into a larger buffer: only its own bytes count.
    const padded = Buffer.from(`xx${text}yy`, 'latin1');
    for (const source of [text, Buffer.from(text, 'latin1'), new Uint8Array(padded.buffer, padded.byteOffset + 2, text.length)]) {
      const report = await validateWithRattle(source, { binDir, expressSchema: Buffer.from('schema') });
      expect(report).toMatchObject({ valid: false, findings: [], attestation: { binariesUsed: [], counts: { findings: 0, records: 0 }, sourceBytes: typeof source === 'string' ? Buffer.byteLength(source) : text.length } });
      // The same for every file, whether or not the header names a schema that can be read.
      expect(report).toMatchObject({ schema: 'unsupported', schemaIdentifiers: ['not read, because the file was not checked'], attestation: { schemaFamily: null } });
      expect(report.notEvaluated).toEqual([{ scope: 'schema', owner: 'rattle', label: 'whole file', reason: expect.stringMatching(/^This file (writes a special character|contains (a comment whose closing `\*\/` is split|the characters `\/\*\/`|a zero byte))[,. ].* and check the (file again|new file)\.$/) }]);
      expect(new Set(Object.values(report.attestation.checks))).toEqual(new Set(['refused']));
    }
    expect(started()).toBe(false);
  });

  it('names no image and no list of hashes that it did not look at', async () => {
    const spawn = () => { throw new Error('Docker was started'); };
    const report = await validateWithRattle(file('IFC4', { name: `5${TRIGGER}` }), { dockerImage: 'example.org/rattle:1', dockerTransport: { spawn }, verifySums: Buffer.from('wrong') });
    expect(report).toMatchObject({ valid: false, findings: [], attestation: { transport: 'docker' } });
    for (const key of ['dockerImage', 'dockerImageId', 'manifestSha256']) expect(report.attestation).not.toHaveProperty(key);
  });

  it('is no agreement of the two validators', async () => {
    const { agrees, onlyJs, matched } = await compareWithJsValidator(file('IFC4', { name: `5${TRIGGER}` }), { binDir: standIns('').binDir });
    expect({ agrees, onlyJs, matched }).toEqual({ agrees: false, onlyJs: [], matched: 0 });
  });

  it.each([['old spelling', "\\S\\'"], ['old spelling with a line break inside', "\\S\r\n\\'"]])('runs the programs after the advice was followed: %s', async (_label, old) => {
    const text = file('IFC4', { name: `5${old} b`, material: `6${old}` }), { binDir, started } = standIns('E 46');
    const [{ reason }] = (await validateWithRattle(text, { binDir })).notEvaluated;
    expect(started()).toBe(false);
    const [, advised] = /for example `(.*)` for "§"/.exec(reason)!;
    expect((await validateWithRattle(text.replaceAll(old, advised), { binDir })).notEvaluated.map(({ label }) => label)).not.toContain('whole file');
    expect(started()).toBe(true);
  });

  it.each([['one byte', '\n'], ['several bytes', '\r\n\x80\t']])('runs the programs after the advice about comments was followed: %s inside', async (_label, inside) => {
    const { binDir, started } = standIns('E 46');
    const [{ reason }] = (await validateWithRattle(file('IFC4', { comment: `/* a *${inside}/` }), { binDir })).notEvaluated;
    expect(reason).toContain('Write `*/` without anything in between');
    expect(started()).toBe(false);
    expect((await validateWithRattle(file('IFC4', { comment: '/* a */' }), { binDir })).notEvaluated.map(({ label }) => label)).not.toContain('whole file');
    expect(started()).toBe(true);
  });

  it.each([
    ['three signs', '/*/ a */', '/* / a */', 'put a space after `/*`'], ['a zero byte', '/* a\0 */', '/* a */', 'Export the file again'],
  ])('runs the programs after the advice was followed: %s', async (_label, old, advised, advice) => {
    const { binDir, started } = standIns('E 46');
    const [{ reason }] = (await validateWithRattle(file('IFC4', { comment: old }), { binDir })).notEvaluated;
    expect(reason).toContain(advice);
    expect(started()).toBe(false);
    expect((await validateWithRattle(file('IFC4', { comment: advised }), { binDir })).notEvaluated.map(({ label }) => label)).not.toContain('whole file');
    expect(started()).toBe(true);
  });

  it.each([
    ['UTF-16', Buffer.from(`\ufeff${file('IFC4', {})}`, 'utf16le')], ['a zip archive', Buffer.from('PK\x03\x04\x14\0\0\0\x08\0model.ifc', 'latin1')],
  ])('asks for a new export of a file that is no plain text: %s', async (_label, source) => {
    const { binDir, started } = standIns('');
    const report = await validateWithRattle(source, { binDir });
    expect(report).toMatchObject({ valid: false, findings: [], notEvaluated: [{ reason: 'This file contains a zero byte (NUL). The file was therefore not fully checked. Export the file again, and check the new file.' }] });
    expect(started()).toBe(false);
  });

  it.each<[string, Parts]>([
    ['a directive with another character', { name: '5\\S\\a b', material: '5\\S\\i b' }], ['a directive before the last apostrophe but one', { name: "\\S\\a''" }],
    ['the parts, but not in a row', { name: 'C:\\\\S', comment: "/* \\S' S\\' \\s\\' \\S\\ ' */" }],
    ['other comments and slashes', { name: 'a//b/ */c', comment: '/**//***//* / *//* a *//* b */' }],
    ['a space between the signs of a comment end', { name: "a',/* * / */'b", comment: '/* * / */' }],
  ])('leaves an ordinary file alone: %s', async (_label, parts) => {
    const text = file('IFC4', parts), start = text.indexOf('#1=');
    const satisfied = standIns(`R 1 ${start + 3} ${start + 14} ${start} ${text.indexOf(';', start) + 1}`), syntax = standIns('E 46');
    // The empty answers of the stand-ins stop the adapter later, but the programs did run.
    await validateWithRattle(text, { binDir: satisfied.binDir }).catch(() => undefined);
    expect(satisfied.started()).toBe(true);
    const { findings, notEvaluated } = await validateWithRattle(text, { binDir: syntax.binDir });
    expect(findings.map(({ rule }) => rule)).toEqual(['record-syntax']);
    expect(notEvaluated.map(({ label }) => label)).not.toContain('whole file');
  });
});

describe('ambiguityOf', () => {
  const search = (text: string) => ambiguityOf(Buffer.from(text, 'latin1'));
  const skipped = (sign: string) => sign < ' ' || sign > '~';

  it('skips only bytes outside 0x20 to 0x7E between the signs', () => {
    for (let code = 0; code < 256; code++) {
      const sign = String.fromCharCode(code);
      for (const text of [`\\${sign}S\\'`, `\\S${sign}\\'`, `\\S\\${sign}'`]) {
        const again = text.includes("\\S\\'") ? 'text' : undefined;
        expect(search(text), JSON.stringify(text)).toBe(code === 0 ? 'zero' : skipped(sign) ? 'text' : again);
      }
      expect(search(`*${sign}/`), JSON.stringify(sign)).toBe(code === 0 ? 'zero' : skipped(sign) ? 'comment' : undefined);
      // `/*/` has to stand directly together. With a skipped byte inside it is a split comment end.
      expect(search(`/*${sign}/`), JSON.stringify(sign)).toBe(code === 0 ? 'zero' : skipped(sign) ? 'comment' : sign === '/' ? 'slashes' : undefined);
      expect(search(`/${sign}*/`), JSON.stringify(sign)).toBe(code === 0 ? 'zero' : sign === '/' ? 'slashes' : undefined);
    }
  });

  it('gives the same answer as the pattern', () => {
    const parts = ['\\', 'S', "'", '*', '/', '\n', '\0', 'a'];
    let found = 0;
    for (let n = 0; n < parts.length ** 6; n++) {
      let text = '';
      for (let rest = n, i = 0; i < 6; i++, rest = Math.floor(rest / parts.length)) text += parts[rest % parts.length];
      // Nothing between `*` and `/` is an ordinary comment end.
      const ends = Object.entries({ text: /\\[^ -~]*S[^ -~]*\\[^ -~]*'/, comment: /\*[^ -~]+\//, slashes: /\/\*\//, zero: /\0/ })
        .flatMap(([name, pattern]) => { const at = pattern.exec(text); return at ? [{ name, end: at.index + at[0].length }] : []; });
      // The one that ends first. No two end at the same byte.
      const expected = ends.sort((a, b) => a.end - b.end)[0]?.name;
      if (expected) found++;
      if (search(text) !== expected) expect.fail(JSON.stringify(text));
    }
    expect(found).toBeGreaterThan(1000);
  });

  it('finds a pattern at every place around the size of a block', () => {
    for (const [pattern, name] of [["\\S\\'", 'text'], ['*\n/', 'comment'], ['/*/', 'slashes'], ['\0', 'zero']]) {
      for (const edge of [4096, 65536]) for (let at = edge - 5; at <= edge + 1; at++) expect(search(`${'x'.repeat(at)}${pattern}x`), `${name} at ${at}`).toBe(name);
    }
  });

  it('finds nothing that is cut off, and leaves ordinary comments alone', () => {
    for (const text of ['', '\\', '\\S', '\\S\\', '\\S\\\n', "S\\'", "\\s\\'", '/* a */', '/***/', '/* a *\n*/', '* /', '*\n']) expect(search(text), JSON.stringify(text)).toBeUndefined();
  });

  it('takes linear time', () => {
    for (const part of ['\\', '\\S\\', '\\S\n', '*\n', `\\${'\n'.repeat(1000)}S${'\n'.repeat(1000)}\\`, `*${'\n'.repeat(5_000_000)}`]) {
      const long = Buffer.from(part.repeat(Math.ceil(10_000_000 / part.length)), 'latin1');
      expect(ambiguityOf(long), part.slice(0, 5)).toBeUndefined();
      expect(ambiguityOf(Buffer.concat([long, Buffer.from("a\\S\\'")])), part.slice(0, 5)).toBe('text');
    }
  }, 20_000);
});
