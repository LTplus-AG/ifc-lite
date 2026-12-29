/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Signing and verification with `node:crypto`. */

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import { toBase64Url } from './encoding.js';
import { thumbprintInput } from './keys.js';
import { KEYS_FORMAT, type CertifyKey, type CertifyKeySet, type CertifyReceipt, type ReceiptBody } from './types.js';
import { signedBytes, verifyWith, type CryptoPrimitives, type VerifyOptions, type VerifyResult } from './verify.js';

export * from './index.js';

const digest = (data: Uint8Array): Uint8Array => createHash('sha256').update(data).digest();

const nodeCrypto: CryptoPrimitives = {
  sha256: async data => digest(data),
  verifyEd25519: async (publicKey, data, signature) => {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: toBase64Url(publicKey) }, format: 'jwk' });
    return verify(null, data, key, signature);
  },
};

export interface SigningKey {
  privateKey: KeyObject;
  keyId: string;
  /** The entry to publish. */
  publicKey: CertifyKey;
}

function signingKey(privateKey: KeyObject): SigningKey {
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new TypeError(`The signing key is ${privateKey.asymmetricKeyType}, not Ed25519`);
  const { x } = createPublicKey(privateKey).export({ format: 'jwk' });
  if (x === undefined) throw new TypeError('The signing key has no public part');
  const keyId = toBase64Url(digest(thumbprintInput(x)));
  return { privateKey, keyId, publicKey: { kty: 'OKP', crv: 'Ed25519', x, kid: keyId, alg: 'EdDSA', use: 'sig' } };
}

/** `pem` is a PKCS #8 private key, as written by `openssl genpkey -algorithm ed25519`. */
export function loadSigningKey(pem: string): SigningKey {
  return signingKey(createPrivateKey(pem));
}

export function generateSigningKey(): SigningKey {
  return signingKey(generateKeyPairSync('ed25519').privateKey);
}

export function signReceipt(body: ReceiptBody, { privateKey, keyId }: SigningKey): CertifyReceipt {
  const protectedPart = { alg: 'Ed25519', keyId } as const;
  const value = toBase64Url(sign(null, signedBytes(body, protectedPart), privateKey));
  return { ...body, signature: { ...protectedPart, value } };
}

export function keySet(issuer: string, keys: CertifyKey[]): CertifyKeySet {
  return { format: KEYS_FORMAT, issuer, keys };
}

export function verifyReceipt(receipt: unknown, options: VerifyOptions): Promise<VerifyResult> {
  return verifyWith(nodeCrypto, receipt, options);
}
