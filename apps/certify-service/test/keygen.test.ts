/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { spawnSync } from 'node:child_process';
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { loadSigningKey, parsePublicKeys } from '@ifc-lite/certify-receipt/node';
import { emptyRelease, start, temporaryDirectory } from './helpers.js';

const script = fileURLToPath(new URL('../deploy/keygen.mjs', import.meta.url));
const keygen = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

describe('keygen.mjs', () => {
  it('prints a key that the service signs with and publishes unchanged', async () => {
    const { status, stdout } = keygen();
    expect(status).toBe(0);
    const { CERTIFY_SIGNING_KEY_PEM = '', CERTIFY_SIGNING_KEY_ID } = parseEnv(stdout.slice(0, stdout.indexOf('{')));
    const keySet = stdout.slice(stdout.indexOf('{'));

    const { config, url } = await start({ ...emptyRelease(), NODE_ENV: 'production', CERTIFY_SIGNING_KEY_PEM });
    expect(config).toMatchObject({ ephemeralKey: false, signer: { keyId: CERTIFY_SIGNING_KEY_ID } });
    expect(await (await fetch(`${url}/.well-known/ifc-certify-keys.json`)).json()).toEqual(JSON.parse(keySet));
    expect(await (await fetch(`${url}/api/health`)).json()).toMatchObject({ status: 'ok', keyId: CERTIFY_SIGNING_KEY_ID });

    const [published] = parsePublicKeys(keySet);
    const publicKey = createPublicKey({ key: { kty: published.kty, crv: published.crv, x: published.x }, format: 'jwk' });
    const data = Buffer.from('receipt');
    expect(verify(null, data, publicKey, sign(null, data, config.signer.privateKey))).toBe(true);
  });

  it('writes the private key to private files only', () => {
    const out = join(temporaryDirectory(), 'keys');
    const { status, stdout } = keygen('--out', out);
    expect(status).toBe(0);
    expect(stdout).not.toContain('PRIVATE KEY');
    const pem = readFileSync(join(out, 'certify-signing-key.pem'), 'utf8');
    expect(createPrivateKey(pem).asymmetricKeyType).toBe('ed25519');
    const env = parseEnv(readFileSync(join(out, 'certify.env'), 'utf8'));
    expect(env.CERTIFY_SIGNING_KEY_PEM).toBe(pem.trim());
    expect(loadSigningKey(pem).keyId).toBe(env.CERTIFY_SIGNING_KEY_ID);
    expect(parsePublicKeys(readFileSync(join(out, 'ifc-certify-keys.json'), 'utf8'))).toEqual([loadSigningKey(pem).publicKey]);
    if (process.platform !== 'win32') {
      for (const name of ['certify-signing-key.pem', 'certify.env']) expect(statSync(join(out, name)).mode & 0o777, name).toBe(0o600);
      expect(statSync(out).mode & 0o777).toBe(0o700);
    }

    const again = keygen('--out', out);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain('exists');
    expect(readFileSync(join(out, 'certify-signing-key.pem'), 'utf8')).toBe(pem);
  });

  it('refuses unknown arguments without making a key', () => {
    for (const args of [['--output', 'x'], ['x'], ['--out'], ['--out=']]) {
      const { status, stdout } = keygen(...args);
      expect(status, args.join(' ')).toBe(1);
      expect(stdout).toBe('');
    }
  });
});
