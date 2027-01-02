/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import * as browser from '../src/browser.js';
import * as node from '../src/node.js';
import type { CertifyReceipt } from '../src/types.js';
import { body, MODEL } from './fixture.js';

const signer = node.generateSigningKey();
const keys = [signer.publicKey];
const receipt = node.signReceipt(body(), signer);
const copy = (change: (draft: CertifyReceipt) => void, source = receipt): CertifyReceipt => {
  const draft = structuredClone(source);
  change(draft);
  return draft;
};

// The same expectations for both implementations.
describe.each([['node', node.verifyReceipt], ['browser', browser.verifyReceipt]] as const)('verifyReceipt in %s', (_name, verify) => {
  it('accepts a genuine receipt, also after a JSON round trip with other key order', async () => {
    const reordered = Object.fromEntries(Object.entries(JSON.parse(JSON.stringify(receipt, null, 2)) as object).reverse());
    const result = await verify(reordered, { keys, model: MODEL, issuers: node.TRUSTED_ISSUERS });
    expect(result).toMatchObject({ ok: true, problems: [], steps: { format: 'ok', issuer: 'ok', key: 'ok', signature: 'ok', model: 'ok' } });
  });

  it('is not ok without the model, although the signature is', async () => {
    const result = await verify(receipt, { keys });
    expect(result.ok).toBe(false);
    expect(result.steps).toMatchObject({ signature: 'ok', model: 'skipped', issuer: 'skipped' });
  });

  it('detects a change of any part of the receipt', async () => {
    const changes: Array<(draft: CertifyReceipt) => void> = [
      draft => { draft.findings[0].byteStart = 11; },
      draft => { draft.findings[0].message += ' '; },
      draft => { draft.findings = []; },
      draft => { draft.verdict = 'pass'; draft.findings = []; draft.findingsTotal = 0; },
      draft => { draft.coverage.skippedRules = []; },
      draft => { draft.coverage.whereCompiled = 652; },
      draft => { draft.issuer = 'https://certify.ifclite.com'; },
      draft => { draft.issuedAt = '2026-12-29T12:00:00.000Z'; },
      draft => { draft.verifier.binarySha256s['ifc-certify'] = 'c'.repeat(64); },
      draft => { Object.assign(draft, { note: 'added' }); },
      draft => { draft.signature.value = `${draft.signature.value.startsWith('A') ? 'B' : 'A'}${draft.signature.value.slice(1)}`; },
      draft => { draft.signature.value = `${draft.signature.value}==`; },
      draft => { draft.findings[0].message = '\ud800'; },
    ];
    for (const change of changes) {
      const result = await verify(copy(change), { keys, model: MODEL });
      expect(result.steps.signature, change.toString()).toBe('failed');
      expect(result.ok).toBe(false);
    }
  });

  it('refuses another model, by content and by hash', async () => {
    const other = MODEL.slice();
    other[40] ^= 1;
    expect(await verify(receipt, { keys, model: other })).toMatchObject({ ok: false, steps: { signature: 'ok', model: 'failed' } });
    expect(await verify(receipt, { keys, modelSha256: 'f'.repeat(64) })).toMatchObject({ ok: false, steps: { model: 'failed' } });
    expect((await verify(receipt, { keys, modelSha256: receipt.model.sha256.toUpperCase() })).ok).toBe(true);
  });

  it('refuses an unknown key and never uses a mislabelled one', async () => {
    const stranger = node.generateSigningKey();
    expect(await verify(receipt, { keys: [stranger.publicKey], model: MODEL })).toMatchObject({ ok: false, steps: { key: 'failed', signature: 'skipped' } });
    const forged = node.signReceipt(body({ findings: [], findingsTotal: 0, verdict: 'pass' }), { ...stranger, keyId: signer.keyId });
    expect(await verify(forged, { keys, model: MODEL })).toMatchObject({ ok: false, steps: { signature: 'failed' } });
    const mislabelled = { ...stranger.publicKey, kid: signer.keyId };
    expect(await verify(forged, { keys: [mislabelled], model: MODEL })).toMatchObject({ ok: false, steps: { key: 'failed' } });
    expect(await verify(receipt, { keys: [], model: MODEL })).toMatchObject({ ok: false });
  });

  it('applies the lifetime and the revocation of a key', async () => {
    const at = (life: object) => verify(receipt, { keys: [{ ...signer.publicKey, ...life }], model: MODEL });
    expect((await at({ notBefore: '2026-12-01T00:00:00Z', notAfter: '2027-12-01T00:00:00Z' })).ok).toBe(true);
    for (const life of [{ notBefore: '2026-12-29T00:00:00Z' }, { notAfter: '2026-12-27T00:00:00Z' }, { revokedAt: '2027-06-01T00:00:00Z' }]) {
      expect(await at(life)).toMatchObject({ ok: false, steps: { key: 'failed' } });
    }
  });

  it('trusts both issuer names and no other', async () => {
    const from = (issuer: string) => verify(node.signReceipt(body({ issuer }), signer), { keys, model: MODEL, issuers: node.TRUSTED_ISSUERS });
    expect((await from('https://certify.ifclite.dev')).ok).toBe(true);
    expect((await from('https://certify.ifclite.com')).ok).toBe(true);
    expect(await from('https://certify.ifclite.dev.example.org')).toMatchObject({ ok: false, steps: { issuer: 'failed', signature: 'ok' } });
  });

  it('reports malformed input instead of throwing', async () => {
    for (const input of [null, 7, 'x', [], {}, { ...receipt, format: 'ifc-certify-receipt/v2' }, copy(draft => { draft.verdict = 'pass'; }), copy(draft => { draft.findings[0].byteStart = -1; })]) {
      expect(await verify(input, { keys, model: MODEL })).toMatchObject({ ok: false, steps: { format: 'failed', signature: 'skipped' } });
    }
  });
});

describe('keys', () => {
  it('reads a key set, a JWK, a PEM file and the bare value', async () => {
    const pem = createPublicKey(signer.privateKey).export({ type: 'spki', format: 'pem' }).toString();
    const set = JSON.stringify(node.keySet(node.DEFAULT_ISSUER, keys));
    for (const text of [set, JSON.stringify(signer.publicKey), pem, ` ${signer.publicKey.x}\n`]) {
      expect((await node.verifyReceipt(receipt, { keys: node.parsePublicKeys(text), model: MODEL })).ok).toBe(true);
    }
  });

  it('refuses other key types, private keys and unknown sets', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const secret = signer.privateKey.export({ format: 'jwk' });
    for (const text of [rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString(), JSON.stringify(secret), '{"keys":[]}', 'abc', '{']) {
      expect(() => node.parsePublicKeys(text)).toThrow();
    }
    expect(() => node.loadSigningKey(rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString())).toThrow('not Ed25519');
  });

  it('derives the key id of RFC 8037 appendix A.3', () => {
    const pem = `-----BEGIN PRIVATE KEY-----\n${Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from('nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A', 'base64url')]).toString('base64')}\n-----END PRIVATE KEY-----`;
    const key = node.loadSigningKey(pem);
    expect(key.publicKey.x).toBe('11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo');
    expect(key.keyId).toBe('kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k');
  });
});

it('the browser entry verifies without Buffer and any Node module', async () => {
  const model = new Uint8Array(MODEL);
  vi.resetModules();
  for (const name of ['node:crypto', 'node:buffer', 'node:util', 'node:fs']) vi.doMock(name, () => { throw new Error(`${name} was loaded`); });
  vi.stubGlobal('Buffer', undefined);
  try {
    const fresh = await import('../src/browser.js');
    expect(fresh.verifyReceipt).not.toBe(browser.verifyReceipt);
    expect(await fresh.verifyReceipt(receipt, { keys, model })).toMatchObject({ ok: true });
    await expect(import('../src/node.js')).rejects.toThrow();
  } finally {
    vi.unstubAllGlobals();
    vi.doUnmock('node:crypto');
  }
});
