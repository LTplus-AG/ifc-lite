/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A file with ambiguous characters gets no pass and no findings. Shell scripts that end with 0 stand in for the programs. */

import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadSchema } from '@ifc-lite/validate';
import { validateWithRattle, type RattleValidationReport } from '@ifc-lite/validate/rattle';
import { parseReceipt } from '@ifc-lite/certify-receipt';
import { certify } from '../src/certify.js';
import { renderCertificate } from '../src/pdf.js';
import { printed } from './helpers.js';

vi.mock('@ifc-lite/validate/rattle', async importOriginal => {
  const original = await importOriginal<typeof import('@ifc-lite/validate/rattle')>();
  return { ...original, validateWithRattle: vi.fn(original.validateWithRattle) };
});

const linux = process.platform === 'linux' && process.arch === 'x64';
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

describe.skipIf(!linux)('a file with an ambiguous text', () => {
  let binDir = '';
  beforeAll(async () => {
    binDir = mkdtempSync(join(tmpdir(), 'certify-ambiguous-'));
    for (const name of ['ifc-parse', 'ifc-check', 'ifc-project', 'ifc-place', 'ifc-rel', 'ifc-bind', 'ifc-exp']) {
      writeFileSync(join(binDir, name), '#!/bin/sh\n/bin/cat > /dev/null\nexit 0\n', { mode: 0o755 });
    }
    for (const family of ['IFC4', 'IFC4X3'] as const) {
      const names = [...(await loadSchema(family)).entities.values()].flatMap(({ rules }) => rules.map(({ declaredBy, rule }) => `${declaredBy}.${rule.label}`));
      writeFileSync(join(binDir, `${family.toLowerCase()}.where.json`), JSON.stringify({ total: new Set(names).size, rules: [] }));
    }
    const files = ['ifc-parse', 'ifc-check', 'ifc-project', 'ifc-place', 'ifc-rel', 'ifc-bind', 'ifc-exp', 'ifc4.where.json', 'ifc4x3.where.json'];
    writeFileSync(join(binDir, 'SHA256SUMS'), files.map(name => `${sha256(readFileSync(join(binDir, name)))}  ${name}\n`).join(''));
  });
  afterAll(() => rmSync(binDir, { recursive: true, force: true }));

  const NOT_READ = 'not read, because the file was not checked';
  const run = (source: Uint8Array) => certify(source, {
    binDir, release: { commit: 'a'.repeat(40), manifestSha256: sha256(readFileSync(join(binDir, 'SHA256SUMS'))) }, issuer: 'https://certify.ifclite.dev', timeoutMs: 5000, maxFindings: 10,
  });
  const claims = (schema: string, material: string, description = 'ViewDefinition [CoordinationView]') => Buffer.from(
    `ISO-10303-21;HEADER;FILE_DESCRIPTION(('${description}'),'2;1');FILE_NAME('a','',(''),(''),'','','');FILE_SCHEMA(('${schema}'));ENDSEC;DATA;#1=IFCMATERIAL('${material}',$,$);ENDSEC;END-ISO-10303-21;`);

  it.each([
    ['text in DATA', claims('IFC4', "5\\S\\' b")], ['text before the claim', claims('IFC4', 'steel', "5\\S\\', ViewDefinition [CoordinationView]")], ['unknown schema', claims('IFC1X0', "5\\S\\' b")],
  ])('names no view definition either: %s', async (_name, source) => {
    expect((await run(source)).body).toMatchObject({ verdict: 'incomplete', model: { schema: null, declaredSchema: [NOT_READ], headerViewDefinition: NOT_READ } });
  });

  it.each(['IFC1X0', NOT_READ])('keeps the view definition of an ordinary file without rules for its schema: %s', async schema => {
    expect((await run(claims(schema, 'steel'))).body).toMatchObject({ verdict: 'unsupported', model: { schema: null, declaredSchema: [schema], headerViewDefinition: 'CoordinationView' } });
  });

  it('keeps the view definition of an ordinary file that stays incomplete', async () => {
    const source = claims('IFC4', 'steel'), stopped = claims('IFC4', "5\\S\\' b");
    const { validateWithRattle: real } = await vi.importActual<typeof import('@ifc-lite/validate/rattle')>('@ifc-lite/validate/rattle');
    // The stand-ins cannot answer for a whole file, so this takes a report and gives it the schema of an ordinary one.
    vi.mocked(validateWithRattle).mockImplementationOnce(async (_source, options): Promise<RattleValidationReport> => {
      const report = await real(stopped, options);
      return { ...report, schema: 'IFC4', schemaIdentifiers: ['IFC4'], attestation: { ...report.attestation, schemaFamily: 'IFC4' }, notEvaluated: [{ scope: 'schema', owner: 'rattle', label: 'unique', reason: 'no answer' }] };
    });
    expect((await run(source)).body).toMatchObject({ verdict: 'incomplete', findings: [], model: { schema: 'IFC4', declaredSchema: ['IFC4'], headerViewDefinition: 'CoordinationView' } });
  });

  it('puts a note about the header outside the scope, cut only when it is very long, without another result', async () => {
    // Umlauts in the header of a file that is stopped for another reason: no note.
    const noted = claims('IFC4', "5\\S\\' b", 'B\xc3\xbcro'), stopped = await run(Buffer.from(noted.toString(), 'latin1'));
    expect(stopped.body.coverage.outOfScope).toEqual(['every rule, because no verified program ran on this file']);
    const { validateWithRattle: real } = await vi.importActual<typeof import('@ifc-lite/validate/rattle')>('@ifc-lite/validate/rattle');
    const headerNote = `At least one text in the file header ${'contains a special character '.repeat(9)}“ü” in FILE_NAME, \`\\X2\\00FC\\X0\\\`.`;
    const complete = (note?: string) => vi.mocked(validateWithRattle).mockImplementationOnce(async (_source, options): Promise<RattleValidationReport> => {
      const report = await real(claims('IFC4', "5\\S\\' b"), options), checks = { ...report.attestation.checks };
      for (const check of Object.keys(checks) as Array<keyof typeof checks>) checks[check] = 'complete';
      return { ...report, schema: 'IFC4', schemaIdentifiers: ['IFC4'], valid: true, notEvaluated: [], attestation: { ...report.attestation, schemaFamily: 'IFC4', checks }, ...(note ? { headerNote: note } : {}) };
    });
    complete();
    const { issuedAt: _then, ...without } = (await run(claims('IFC4', 'steel'))).body;
    complete(headerNote);
    const { issuedAt, ...body } = (await run(claims('IFC4', 'steel'))).body;
    expect(without.verdict).toBe('pass');
    expect(body).toEqual({ ...without, coverage: { ...without.coverage, outOfScope: [...without.coverage.outOfScope, headerNote] } });
    complete('A'.repeat(20_000));
    expect((await run(claims('IFC4', 'steel'))).body.coverage.outOfScope.at(-1)).toBe(`${'A'.repeat(399)}…`);
    const pdf = await renderCertificate(parseReceipt({ ...body, issuedAt, signature: { alg: 'Ed25519', keyId: 'k', value: 'v' } }));
    expect(printed(pdf).join(' ')).toContain(`- ${headerNote.replace('“', '\x93').replace('”', '\x94')}`);
  });

  const cases = ['IFC2X3', 'IFC4', 'IFC4X3', 'IFC1X0'].flatMap(schema => [
    ['header', `5\\S\\' b`, 'steel'], ['DATA', 'a.ifc', `5\\S\\' b`], ['DATA, with a line break', 'a.ifc', `5\\S\n\\' b`], ['DATA, a comment end', 'a.ifc', '*\n/'], ['DATA, three signs', 'a.ifc', 'a/*/b'], ['DATA, a zero byte', 'a.ifc', 'a\0b'],
  ].map(([place, name, material]) => [schema, place, name, material] as const));
  it.each(cases)('is incomplete: %s, %s', async (schema, _place, name, material) => {
    const source = Buffer.from(`ISO-10303-21;HEADER;FILE_DESCRIPTION(('x'),'2;1');FILE_NAME('${name}','',(''),(''),'','','');FILE_SCHEMA(('${schema}'));ENDSEC;`
      + `DATA;#1=IFCMATERIAL('${material}',$,$);ENDSEC;END-ISO-10303-21;`);
    const { body, findings } = await run(source);
    expect(findings).toEqual([]);
    expect(body).toMatchObject({ verdict: 'incomplete', findingsTotal: 0, findings: [], model: { schema: null, declaredSchema: [NOT_READ], headerViewDefinition: NOT_READ }, coverage: { records: 0, whereTotal: 0, skippedRules: [] }, verifier: { binarySha256s: {} } });
    // The whole text fits: a receipt cuts longer ones.
    expect(body.coverage.notEvaluated).toEqual([expect.stringMatching(/^whole file: This file (writes a special character|contains (a comment whose closing `\*\/` is split|the characters `\/\*\/`|a zero byte))[,. ].* and check the (file again|new file)\.$/)]);
    const receipt = parseReceipt({ ...body, signature: { alg: 'Ed25519', keyId: 'k', value: 'v' } });
    const lines = printed(await renderCertificate(receipt));
    expect(lines.join(' ')).toContain('INCOMPLETE. No check program ran, so this file was not checked. This is not a pass, and it says nothing about the quality of the file. Issued by');
    const counts = ['Entity WHERE rules compiled', 'Rule applications', 'Records and fields', 'Local placements'];
    expect(lines.filter(line => counts.includes(line))).toEqual([]);
    expect(lines[lines.indexOf('Findings') + 1]).toBe('None, because the file was not checked.');
    const partly = printed(await renderCertificate({ ...receipt, verifier: { ...receipt.verifier, binarySha256s: { 'ifc-parse': 'a'.repeat(64) } } }));
    expect(partly).toEqual(expect.arrayContaining(['INCOMPLETE. This file was not fully checked. This is not a pass.', ...counts, 'Findings: 0', 'None.']));
    expect(lines[lines.indexOf('Checked against') + 1]).toBe('nothing, because the file was not checked');
    const unsupported = printed(await renderCertificate({ ...receipt, verdict: 'unsupported' }));
    expect(unsupported[unsupported.indexOf('Checked against') + 1]).toBe('(no verified rules)');
  });
});
