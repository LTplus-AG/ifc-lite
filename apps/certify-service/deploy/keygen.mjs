#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Makes the Ed25519 key that signs the receipts. Needs Node only, no install or build.
 *
 *   node apps/certify-service/deploy/keygen.mjs --out ~/certify-keys
 *   node apps/certify-service/deploy/keygen.mjs            # prints the private key
 *
 * With `--out` the private key goes only to files with mode 0600, and existing files are never replaced.
 */

import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const USAGE = 'Usage: node keygen.mjs [--out <directory>]';

function fail(message) {
  console.error(message);
  process.exit(1);
}

function options() {
  try {
    const { values } = parseArgs({ options: { out: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
    if (values.out === '') throw new Error('--out needs a directory');
    return values;
  } catch (error) {
    return fail(`${error.message}\n${USAGE}`);
  }
}

function makeKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const { x } = publicKey.export({ format: 'jwk' });
  // The RFC 7638 thumbprint: these members in this order, without spaces. certify-receipt computes the same key id.
  const kid = createHash('sha256').update(JSON.stringify({ crv: 'Ed25519', kty: 'OKP', x })).digest('base64url');
  return {
    pem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    kid,
    // What /.well-known/ifc-certify-keys.json answers once the service runs with this key.
    keySet: {
      format: 'ifc-certify-keys/v1',
      issuer: 'https://certify.ifclite.dev',
      keys: [{ kty: 'OKP', crv: 'Ed25519', x, kid, alg: 'EdDSA', use: 'sig' }],
    },
  };
}

const { out, help } = options();
if (help) {
  console.log(USAGE);
  process.exit(0);
}

const { pem, kid, keySet } = makeKey();
// One line, because env files and many hosts have no line breaks in values. The service reads \n as a line break.
const env = `CERTIFY_SIGNING_KEY_PEM="${pem.trim().replaceAll('\n', '\\n')}"\nCERTIFY_SIGNING_KEY_ID=${kid}\n`;
const publicJson = `${JSON.stringify(keySet, null, 2)}\n`;

if (out === undefined) {
  process.stdout.write(`${env}\n${publicJson}`);
} else {
  const directory = resolve(out);
  const files = [
    { path: join(directory, 'certify-signing-key.pem'), content: pem, mode: 0o600 },
    { path: join(directory, 'certify.env'), content: env, mode: 0o600 },
    { path: join(directory, 'ifc-certify-keys.json'), content: publicJson, mode: 0o644 },
  ];
  // Checked before the first write, so a refusal leaves no half of a new key next to an old one.
  const existing = files.find(({ path }) => existsSync(path));
  if (existing) fail(`${existing.path} exists. A lost key cannot sign again, so nothing was written.`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  for (const { path, content, mode } of files) writeFileSync(path, content, { mode, flag: 'wx' });
  process.stdout.write(`${files.map(({ path }) => `Wrote ${path}`).join('\n')}\nCERTIFY_SIGNING_KEY_ID=${kid}\n\n${publicJson}`);
}
