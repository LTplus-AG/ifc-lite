/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, createPublicKey } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateSigningKey, keySet, signReceipt, type ReceiptBody } from '@ifc-lite/certify-receipt/node';
import { verifyReceiptCommand } from './verify-receipt.js';

const directory = mkdtempSync(join(tmpdir(), 'verify-receipt-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));
const file = (name: string, content: string) => { const path = join(directory, name); writeFileSync(path, content); return path; };

const MODEL = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;ENDSEC;END-ISO-10303-21;";
const signer = generateSigningKey();
const body = (issuer = 'https://certify.ifclite.dev'): ReceiptBody => ({
  format: 'ifc-certify-receipt/v1', issuer, issuedAt: '2026-12-28T12:00:00.000Z',
  model: { sha256: createHash('sha256').update(MODEL).digest('hex'), bytes: MODEL.length, schema: 'IFC4_ADD2_TC1', declaredSchema: ['IFC4\u001b[2J'], headerViewDefinition: null },
  verdict: 'fail',
  coverage: {
    whereCompiled: 651, whereTotal: 652, skippedRules: [], outOfScope: ['global rules'], checks: {}, notEvaluated: [], records: 0, fields: 0,
    whereApplications: 0, whereUnknown: 0, placements: { total: 0, rational: 0, irrational: 0, errors: 0 },
  },
  verifier: { engine: 'rattle', rattleIfcCommit: 'c'.repeat(40), manifestSha256: 'a'.repeat(64), binarySha256s: {}, bundleSha256s: {}, axioms: 0, total: true },
  findingsTotal: 1, findings: [{ category: 'schema', rule: 'not-optional', check: 'field-ledger', message: 'x' }],
});
const model = file('model.ifc', MODEL);
const receipt = file('receipt.json', JSON.stringify(signReceipt(body(), signer)));
const keys = JSON.stringify(keySet('https://certify.ifclite.dev', [signer.publicKey]));

describe('ifc-lite verify-receipt', () => {
  let stdout = '';
  let stderr = '';
  let previous: typeof process.exitCode;
  beforeEach(() => {
    previous = process.exitCode;
    stdout = stderr = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { stdout += String(chunk); return true; });
    vi.spyOn(process.stderr, 'write').mockImplementation(chunk => { stderr += String(chunk); return true; });
  });
  afterEach(() => { vi.restoreAllMocks(); process.exitCode = previous; });

  const offline = vi.fn<typeof fetch>(async () => { throw new Error('offline'); });
  async function run(args: string[], load: typeof fetch = offline): Promise<number> {
    await verifyReceiptCommand(args, { fetch: load });
    return Number(process.exitCode);
  }

  it('accepts a genuine receipt with a key set, a PEM file or a bare key, without the network', async () => {
    const pem = createPublicKey(signer.privateKey).export({ type: 'spki', format: 'pem' }).toString();
    offline.mockClear();
    for (const key of [file('keys.json', keys), file('key.pem', pem), signer.publicKey.x]) {
      expect(await run([receipt, model, '--pubkey', key])).toBe(0);
    }
    expect(offline).not.toHaveBeenCalled();
    expect(stdout).toContain('GENUINE');
    expect(stdout).toContain('Verdict: FAIL (1 finding(s))');
    expect(stdout).not.toContain('\u001b');
  });

  it('refuses a changed receipt, another model and another key', async () => {
    const changed = file('changed.json', JSON.stringify({ ...signReceipt(body(), signer), findingsTotal: 0, findings: [], verdict: 'pass' }));
    expect(await run([changed, model, '--pubkey', signer.publicKey.x])).toBe(1);
    expect(stdout).toContain('NOT GENUINE');
    expect(stdout).not.toContain('Verdict');
    expect(await run([receipt, file('other.ifc', `${MODEL} `), '--pubkey', signer.publicKey.x])).toBe(1);
    expect(await run([receipt, model, `--pubkey=${generateSigningKey().publicKey.x}`])).toBe(1);
    expect(await run([file('broken.json', '{}'), model, '--pubkey', signer.publicKey.x])).toBe(1);
  });

  it('fetches the keys of a trusted issuer only', async () => {
    const load = vi.fn<typeof fetch>(async () => new Response(keys));
    expect(await run([receipt, model, '--json'], load)).toBe(0);
    expect(load.mock.calls.map(([url]) => url)).toEqual(['https://certify.ifclite.dev/.well-known/ifc-certify-keys.json']);
    expect(JSON.parse(stdout)).toMatchObject({ ok: true, steps: { issuer: 'ok', signature: 'ok', model: 'ok' }, receipt: { verdict: 'fail' } });

    load.mockClear();
    const foreign = file('foreign.json', JSON.stringify(signReceipt(body('https://certify.example.org'), signer)));
    expect(await run([foreign, model], load)).toBe(1);
    expect(load).not.toHaveBeenCalled();
    expect(await run([foreign, model, '--pubkey', signer.publicKey.x])).toBe(0);
  });

  it('gives no answer when the keys or the input are missing', async () => {
    expect(await run([receipt, model])).toBe(2);
    expect(stderr).toContain('--pubkey');
    expect(await run([receipt, model], async () => new Response('', { status: 404 }))).toBe(2);
    expect(await run([receipt, join(directory, 'absent.ifc'), '--pubkey', signer.publicKey.x])).toBe(2);
    expect(await run([model, model, '--pubkey', signer.publicKey.x])).toBe(2);
    for (const args of [[receipt], [receipt, model, '--pubkey'], [receipt, model, '--pubkey', 'nonsense'], [receipt, model, '--key', 'x']]) expect(await run(args)).toBe(2);
    expect(stdout).toBe('');
  });
});
