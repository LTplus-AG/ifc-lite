/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Reads public keys from a published key set, a JWK, a PEM file or the bare base64url value. */

import { fromBase64Url, toBase64Url } from './encoding.js';
import { canonicalBytes } from './jcs.js';
import { KEYS_FORMAT, type CertifyKey } from './types.js';

/** The fixed start of an Ed25519 SubjectPublicKeyInfo (RFC 8410). The 32 key bytes follow. */
const SPKI_PREFIX = [0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00];

function fromPem(pem: string): string {
  const body = /-----BEGIN PUBLIC KEY-----([A-Za-z0-9+/=\s]+)-----END PUBLIC KEY-----/.exec(pem)?.[1];
  if (!body) throw new TypeError('The PEM file holds no PUBLIC KEY');
  const der = Uint8Array.from(atob(body.replace(/\s/g, '')), char => char.charCodeAt(0));
  if (der.length !== 44 || SPKI_PREFIX.some((byte, index) => der[index] !== byte)) throw new TypeError('The PEM file is not an Ed25519 public key');
  return toBase64Url(der.subarray(12));
}

function fromJwk(value: unknown): CertifyKey {
  const key = (value ?? {}) as Partial<Record<keyof CertifyKey, unknown>>;
  if (key.kty !== 'OKP' || key.crv !== 'Ed25519' || typeof key.x !== 'string' || !fromBase64Url(key.x, 32)) {
    throw new TypeError('A key is not an Ed25519 JWK');
  }
  if ('d' in key) throw new TypeError('A key contains its private part');
  for (const name of ['notBefore', 'notAfter', 'revokedAt'] as const) {
    const time = key[name];
    if (time !== undefined && (typeof time !== 'string' || Number.isNaN(Date.parse(time)))) throw new TypeError(`${name} of a key is not a time`);
  }
  return key as CertifyKey;
}

export function parsePublicKeys(source: string): CertifyKey[] {
  const input = source.trim();
  if (input.startsWith('-----BEGIN')) return [{ kty: 'OKP', crv: 'Ed25519', x: fromPem(input) }];
  if (!input.startsWith('{')) return [fromJwk({ kty: 'OKP', crv: 'Ed25519', x: input })];
  const json = JSON.parse(input) as { format?: unknown; keys?: unknown };
  if (json.keys === undefined) return [fromJwk(json)];
  if (json.format !== KEYS_FORMAT || !Array.isArray(json.keys)) throw new TypeError(`The key set is not ${KEYS_FORMAT}`);
  return json.keys.map(fromJwk);
}

/** The input of the RFC 7638 thumbprint, whose SHA-256 is the key id. */
export function thumbprintInput(x: string): Uint8Array<ArrayBuffer> {
  return canonicalBytes({ crv: 'Ed25519', kty: 'OKP', x });
}
