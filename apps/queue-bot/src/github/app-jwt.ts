/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * GitHub App JWT signing with Web Crypto only, so it runs unchanged on
 * Cloudflare Workers and on Node 22+. The key never leaves this module as
 * text: it is imported once into a non-extractable `CryptoKey`.
 */

const PKCS8_LABEL = 'PRIVATE KEY';
const PKCS1_LABEL = 'RSA PRIVATE KEY';

/** DER prefix of an RSA `AlgorithmIdentifier` (rsaEncryption OID + NULL). */
const RSA_ALGORITHM_IDENTIFIER = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];

function derLength(length: number): number[] {
  if (length < 0x80) return [length];
  const bytes: number[] = [];
  let rest = length;
  while (rest > 0) {
    bytes.unshift(rest & 0xff);
    rest >>>= 8;
  }
  return [0x80 | bytes.length, ...bytes];
}

function derNode(tag: number, content: Uint8Array): Uint8Array {
  const head = [tag, ...derLength(content.length)];
  const out = new Uint8Array(head.length + content.length);
  out.set(head, 0);
  out.set(content, head.length);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/** Wraps a PKCS#1 `RSAPrivateKey` in a PKCS#8 `PrivateKeyInfo`. */
function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array {
  const version = new Uint8Array([0x02, 0x01, 0x00]);
  const algorithm = new Uint8Array(RSA_ALGORITHM_IDENTIFIER);
  const privateKey = derNode(0x04, pkcs1);
  return derNode(0x30, concat([version, algorithm, privateKey]));
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function textToBase64Url(text: string): string {
  return bytesToBase64Url(new TextEncoder().encode(text));
}

/**
 * Decodes a PEM private key to PKCS#8 DER. GitHub hands out PKCS#1
 * (`BEGIN RSA PRIVATE KEY`) keys; both spellings are accepted. Literal `\n`
 * sequences (a key pasted into a single-line secret) are tolerated.
 */
export function pemToPkcs8Der(pem: string): Uint8Array {
  const normalized = pem.replace(/\\n/g, '\n').trim();
  const match = /-----BEGIN ([A-Z ]+)-----([\s\S]*?)-----END \1-----/.exec(normalized);
  if (!match) throw new Error('GitHub App private key is not a PEM block');
  const label = match[1];
  const der = base64ToBytes(match[2].replace(/\s+/g, ''));
  if (label === PKCS8_LABEL) return der;
  if (label === PKCS1_LABEL) return pkcs1ToPkcs8(der);
  throw new Error(`GitHub App private key has unsupported PEM label "${label}"`);
}

/** Imports the App's private key for RS256 signing. */
export async function importAppPrivateKey(pem: string): Promise<CryptoKey> {
  const der = pemToPkcs8Der(pem);
  // Copy into a fresh ArrayBuffer so the BufferSource type is exact.
  const buffer = der.slice().buffer;
  return crypto.subtle.importKey('pkcs8', buffer, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
}

/**
 * Signs an App JWT. `iat` is back-dated 60 s against clock drift and `exp`
 * is 9 minutes out, inside GitHub's 10-minute ceiling.
 */
export async function signAppJwt(key: CryptoKey, appId: string, nowMs: number): Promise<string> {
  const nowSec = Math.floor(nowMs / 1000);
  const header = textToBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = textToBase64Url(JSON.stringify({ iat: nowSec - 60, exp: nowSec + 540, iss: appId }));
  const signingInput = `${header}.${payload}`;
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${bytesToBase64Url(new Uint8Array(signature))}`;
}
