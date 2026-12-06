/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Canonical JSON (RFC 8785), SHA-256, UUIDv5 and the identity helpers built on them.
import { createHash } from 'node:crypto';

// ECMAScript number and string serialisation, members sorted by UTF-16 code units.
export function jcs(x) {
  if (x === null || typeof x !== 'object') {
    if (typeof x === 'number' && !Number.isFinite(x)) throw new Error('non-finite number in preimage');
    return JSON.stringify(x);
  }
  if (Array.isArray(x)) return '[' + x.map(jcs).join(',') + ']';
  return '{' + Object.keys(x).filter((k) => x[k] !== undefined).sort()
    .map((k) => JSON.stringify(k) + ':' + jcs(x[k])).join(',') + '}';
}
export const sha = (s) => 'sha256-' + createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex');
export const digestOf = (x) => sha(jcs(x));

export function uuidv5(ns, name) {
  const nsBytes = Buffer.from(ns.replace(/-/g, ''), 'hex');
  const h = createHash('sha1').update(Buffer.concat([nsBytes, Buffer.from(name, 'utf8')])).digest();
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}
export const URL_NS = '6ba7b811-9dad-11d1-80b4-00c04fd430c8';
export const ID_NS = uuidv5(URL_NS, 'urn:ifcx-param:identity:1');

export function definitionKey(id) {
  const [dns, ...path] = id.split('/');
  return dns.split('.').reverse().join('.') + '::' + path.join('.');
}

// IFC GlobalId: 128 bits in the IFC base-64 alphabet, 22 characters.
export function globalId(uuid) {
  const A = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';
  let n = BigInt('0x' + uuid.replace(/-/g, '')); let s = '';
  for (let i = 0; i < 22; i++) { s = A[Number(n % 64n)] + s; n /= 64n; }
  return s;
}
// A member of a user-keyed object, never one inherited from Object.prototype.
export const own = (o, k) => (o !== null && typeof o === 'object' && Object.hasOwn(o, k) ? o[k] : undefined);
