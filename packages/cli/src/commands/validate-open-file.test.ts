/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `ifc-lite validate`, with and without `--express`, answers `NOT EVALUATED` (exit `2`) for a file that it does not read completely. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { crc32, deflateRawSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IfcParser } from '@ifc-lite/parser';
import { deliveryCommand } from './delivery.js';
import { validateCommand } from './validate.js';

type Ambiguity = 'text' | 'comment' | 'slashes' | 'zero';
const OPEN_FILE_REASONS: Record<Ambiguity, string> = {
  text: 'This file writes a special character, such as "§", in a form of the old spelling (`\\S\\`) that this check does not support yet. '
    + 'The file was therefore not fully checked. That says nothing about its quality. '
    + 'Write the character in the newer spelling, for example `\\X2\\00A7\\X0\\` for "§", and check the file again.',
  comment: 'This file contains `*` and `/` with only line breaks or special characters between them. '
    + 'This check does not support that yet. The file was therefore not fully checked. That says nothing about its quality. '
    + 'If they close a comment, write `*/` without anything in between. Otherwise add a space between them, and check the file again.',
  slashes: 'This file contains the characters `/*/`. This check does not support them yet. '
    + 'The file was therefore not fully checked. That says nothing about its quality. '
    + 'If they start a comment, put a space after `/*`, and check the file again. '
    + 'If it is part of a text, such as a web address, write `/\\X\\2A/` in the file instead.',
  zero: 'This file contains a zero byte (NUL). The file was therefore not fully checked. '
    + 'Export the file again, and check the new file.',
};

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const PROJECT = "#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,$,$);";
// The same GlobalId twice, and no site or building: the other rules have something to say about every one of these files.
const file = (project: string, more = '') => `ISO-10303-21;HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('x.ifc','2026-01-01T00:00:00',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;DATA;
${project}
#2=IFCBUILDINGSTOREY('0Project00000000000001',$,'Storey',$,$,$,$,$,.ELEMENT.,0.);
${more}ENDSEC;END-ISO-10303-21;
`;

const clean = `#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,$,$);
#2=IFCSITE('0Site00000000000000001',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#3=IFCBUILDING('0Bldg00000000000000001',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#4=IFCBUILDINGSTOREY('0Storey000000000000001',$,'Storey',$,$,$,$,$,.ELEMENT.,0.);
#6=IFCRELAGGREGATES('0RelAgg000000000000001',$,$,$,#1,(#2));
#7=IFCRELAGGREGATES('0RelAgg000000000000002',$,$,$,#2,(#3));
#8=IFCRELAGGREGATES('0RelAgg000000000000003',$,$,$,#3,(#4));
`;
const step = (data: string) => file('').replace(/\n#2=.*\n/, `\n${data}`);

async function run(content: string | Buffer, ...flags: string[]): Promise<{ code: unknown; out: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'validate-open-'));
  dirs.push(dir);
  const path = join(dir, typeof content === 'string' ? 'model.ifc' : 'model.ifczip');
  writeFileSync(path, content, 'latin1');
  let out = '';
  const write = (chunk: unknown) => { out += String(chunk); return true; };
  vi.spyOn(process.stdout, 'write').mockImplementation(write);
  vi.spyOn(console, 'log').mockImplementation((...args) => { write(`${args.join(' ')}\n`); });
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  process.exitCode = undefined;
  await validateCommand([path, ...flags]);
  const code = process.exitCode;
  vi.restoreAllMocks();
  return { code, out };
}

// A deflated entry so only the unwrapped bytes contain the STEP text.
function archive(text: string, entryName = 'model.ifc'): Buffer {
  const data = Buffer.from(text), compressed = deflateRawSync(data), name = Buffer.from(entryName);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc32(data), 14);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(20, 4);
  local.copy(central, 6, 4);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + compressed.length, 16);
  return Buffer.concat([local, name, compressed, central, name, end]);
}

const OPEN: Array<[Ambiguity, string]> = [
  ['text', PROJECT.replace("'Project'", "'\\S\\''")],
  ['comment', `/* a *\n/${PROJECT}`],
  ['slashes', `/*/ a */${PROJECT}`],
  ['zero', `${PROJECT}/*\0*/`],
];

describe('validate: a file with characters that the checks do not support yet', () => {
  for (const [name, project] of OPEN) for (const flags of [[], ['--express']]) {
    it(`gives one reason and nothing else: ${name} ${flags.join('')}`, async () => {
      const text = await run(file(project), ...flags);
      expect(text.code).toBe(2);
      expect(text.out.trimStart()).toMatch(/^NOT EVALUATED: /);
      expect(text.out).toContain(OPEN_FILE_REASONS[name]);
      expect(text.out).toContain('Entities: unknown');
      expect(text.out.match(/\[(ERR|WRN|INF)\]/g)).toHaveLength(1);

      const json = await run(file(project), ...flags, '--json');
      const summary = JSON.parse(json.out);
      expect(json.code).toBe(2);
      expect(summary).toMatchObject({ valid: false, entityCount: null, errors: 1, warnings: 0, info: 0 });
      expect(summary.issues).toHaveLength(1);
      expect(summary.issues[0].message).toContain(OPEN_FILE_REASONS[name]);
    });
  }

  it('reports the verified status when the file cannot be parsed', async () => {
    const { out, code } = await run('ISO-10303-21;/*/ a */', '--verified', '--json');
    expect(code).toBe(2);
    expect(JSON.parse(out)).toMatchObject({ valid: false, status: 'not-evaluated', entityCount: null });
  });

  it('reads the STEP entry of an archive even when parsing stops', async () => {
    for (const flags of [[], ['--express'], ['--verified']]) {
      const { out, code } = await run(archive('ISO-10303-21;/*/ a */'), ...flags, '--json');
      expect(code).toBe(2);
      expect(JSON.parse(out)).toMatchObject({ valid: false, entityCount: null, issues: [{ message: OPEN_FILE_REASONS.slashes }] });
    }
    expect((await run(archive(step(clean)))).code).toBe(0);
    for (const bad of [archive('ISO-10303-21;'), Buffer.from('PK\x03\x04\0')]) {
      expect(await run(bad, '--express', '--json')).toEqual({ code: 2, out: '' });
    }
  });

  it('leaves ordinary comments and letters to the other rules', async () => {
    for (const flags of [[], ['--express']]) {
      const { code, out } = await run(file(`/* a *//**/${PROJECT.replace("'Project'", "'\\S\\d \\X2\\00A7\\X0\\'")}`), ...flags);
      expect(code).toBe(1);
      expect(out.trimStart()).toMatch(/^INVALID: /);
      expect(out).toContain('Entities: 2');
    }
  });

  it('reports NOT EVALUATED (not UNSUPPORTED) under --express when an ambiguous file has a missing or unknown FILE_SCHEMA', async () => {
    for (const replacement of ['', "FILE_SCHEMA(('OTHER'));"]) {
      const content = file(`/*/ a */${PROJECT}`).replace("FILE_SCHEMA(('IFC4'));", replacement);
      const text = await run(content, '--express');
      expect(text.code).toBe(2);
      expect(text.out.trimStart()).toMatch(/^NOT EVALUATED: /);
      expect(text.out).not.toContain('UNSUPPORTED:');
      expect(text.out).toContain('EXPRESS: not-evaluated');
      expect(text.out).toContain(OPEN_FILE_REASONS.slashes);

      const json = await run(content, '--express', '--json');
      const summary = JSON.parse(json.out);
      expect(json.code).toBe(2);
      expect(summary).toMatchObject({
        valid: false,
        entityCount: null,
        errors: 1,
        express: { status: 'not-evaluated', valid: false, findings: [] },
      });
      expect(summary.issues).toHaveLength(1);
      expect(summary.issues[0].message).toContain(OPEN_FILE_REASONS.slashes);
    }
  });

  it('keeps non-STEP rejection for binary and XML inputs while preserving NOT EVALUATED for parse-throwing ambiguous STEP', async () => {
    const png = Buffer.from('\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00', 'latin1');
    const xml = '<?xml version="1.0"?><ifc:ifcXML>/*/</ifc:ifcXML>';
    const xmlZip = archive(xml, 'model.ifcxml');

    for (const [name, content] of [['image.png', png], ['model.ifcxml', xml], ['model.ifczip', xmlZip]] as const) {
      const dir = mkdtempSync(join(tmpdir(), 'validate-nonstep-'));
      dirs.push(dir);
      const filePath = join(dir, name);
      writeFileSync(filePath, content, typeof content === 'string' ? 'utf8' : undefined);

      let out = '';
      let err = '';
      vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { out += String(chunk); return true; });
      vi.spyOn(process.stderr, 'write').mockImplementation(chunk => { err += String(chunk); return true; });
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: string | number | null): never => {
        throw new Error(`EXIT:${code}`);
      }) as typeof process.exit);
      await expect(validateCommand([filePath])).rejects.toThrow('EXIT:1');
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(out).toBe('');
      expect(err).toContain('is not a valid IFC/STEP file');
      vi.restoreAllMocks();

      const express = await run(typeof content === 'string' ? content : content, '--express', '--json');
      expect(express).toEqual({ code: 2, out: '' });
    }

    const longComment = `/*${' '.repeat(300)}*/ISO-10303-21;/*/ a */`;
    for (const sample of ['iso-10303-21;/*/ a */', longComment, archive('iso-10303-21;/*/ a */'), archive(longComment)]) {
      const { code, out } = await run(sample, '--json');
      expect(code).toBe(2);
      expect(JSON.parse(out)).toMatchObject({ valid: false, entityCount: null, issues: [{ message: OPEN_FILE_REASONS.slashes }] });
    }
  });

  it('returns file-level NOT EVALUATED with exit 2 on truncated, missing-DATA, or unreadable-DATA STEP in default structural validate', async () => {
    const truncated = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n" + PROJECT;
    const missingData = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nEND-ISO-10303-21;\n";
    const garbageData = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=garbage;\nENDSEC;\nEND-ISO-10303-21;\n";

    for (const [sample, pattern] of [
      [truncated, /truncated/i],
      [missingData, /no DATA section/i],
      [garbageData, /no record the parser can read/i],
    ] as const) {
      const text = await run(sample);
      expect(text.code).toBe(2);
      expect(text.out.trimStart()).toMatch(/^NOT EVALUATED: /);
      expect(text.out).toMatch(pattern);

      const json = await run(sample, '--json');
      expect(json.code).toBe(2);
      const parsed = JSON.parse(json.out);
      expect(parsed).toMatchObject({ valid: false, entityCount: null, errors: 1 });
      expect(parsed.issues).toEqual([
        expect.objectContaining({ severity: 'error', rule: 'file-not-evaluated', message: expect.stringMatching(pattern) }),
      ]);
    }
  });
});

describe('validate: a web address with a star between two slashes', () => {
  const named = (name: string) => step(clean.replace("'Building'", `'${name}'`));

  it('names the spelling that is checked, and accepts it', async () => {
    const { code, out } = await run(named('https://example.com/files/*/latest'));
    expect(code).toBe(2);
    const spelling = '/\\X\\2A/';
    expect(out).toContain(`write \`${spelling}\` in the file instead`);
    const text = `https://example.com/files${spelling}latest`;
    for (const flags of [[], ['--express']]) expect((await run(named(text), ...flags)).code).toBe(0);
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(named(text)).buffer as ArrayBuffer);
    expect(store.entities.getName(3)).toBe('https://example.com/files/*/latest');
  });
});

describe('validate: a file with a record that was not read', () => {
  // The number is too large for the reader. Every other check is content with the file, or finds nothing wrong with this record.
  const unread = '#99999999999=IFCDIRECTION((1.,0.,0.));\n';

  it('is neither valid nor invalid', async () => {
    for (const flags of [[], ['--express']]) {
      expect((await run(step(clean), ...flags)).code).toBe(0);
      const text = await run(step(clean + unread), ...flags);
      expect(text.code).toBe(2);
      expect(text.out.trimStart()).toMatch(/^NOT EVALUATED: /);
      expect(text.out).toMatch(/\[ERR\] records-not-read: /);
      const json = JSON.parse((await run(step(clean + unread), ...flags, '--json')).out);
      expect(json.valid).toBe(false);
      expect(json.issues[0].rule).toBe('records-not-read');
    }
  });

  it('stays invalid when --express finds an error', async () => {
    const twice = clean + "#5=IFCDIRECTION((1.,0.,0.));\n#5=IFCDIRECTION((0.,1.,0.));\n";
    expect((await run(step(twice))).code).toBe(2);
    const { code, out } = await run(step(twice), '--express');
    expect(code).toBe(1);
    expect(out).toContain('records-not-read');
    expect(out).toContain('duplicate-id');
  });
});

describe('delivery: a file with characters that the structural check does not support yet', () => {
  async function deliver(content: string, ...flags: string[]): Promise<{ code: unknown; out: string; html: string }> {
    const dir = mkdtempSync(join(tmpdir(), 'delivery-open-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'model.ifc'), content);
    writeFileSync(join(dir, 'recipe.json'), JSON.stringify({ models: ['model.ifc'], structural: true }));
    let out = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(text => { out += String(text); return true; });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    process.exitCode = undefined;
    await deliveryCommand([join(dir, 'recipe.json'), '--html', join(dir, 'report.html'), ...flags]);
    const code = process.exitCode;
    vi.restoreAllMocks();
    return { code, out, html: readFileSync(join(dir, 'report.html'), 'utf8') };
  }

  it('is an error with the reason, and not a violation', async () => {
    const url = step(clean.replace("'Building'", "'https://example.com/files/*/latest'"));
    const json = await deliver(url, '--json');
    const { verdict, checks } = JSON.parse(json.out);
    expect([json.code, verdict]).toEqual([1, 'fail']);
    expect(checks).toEqual([expect.objectContaining({ type: 'structural', status: 'error', errorCount: 0, issues: [], error: expect.stringContaining(OPEN_FILE_REASONS.slashes) })]);
    expect(json.html).toContain(OPEN_FILE_REASONS.slashes);
    const text = await deliver(url);
    expect(text.out).toContain(OPEN_FILE_REASONS.slashes);
    expect(text.out).toContain('0 pass, 0 fail, 1 error (of 1)');
    expect(JSON.parse((await deliver(step(clean), '--json')).out).verdict).toBe('pass');
  });
});
