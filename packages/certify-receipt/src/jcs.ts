/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** RFC 8785 JSON Canonicalization Scheme. One value has exactly one canonical text, so it can be signed. */

const SURROGATE = /\p{Surrogate}/u;

function text(value: string): string {
  // RFC 8785 section 3.2.2.2: a lone surrogate has no UTF-8 form.
  if (SURROGATE.test(value)) throw new TypeError('A string with a lone surrogate has no canonical JSON form');
  return JSON.stringify(value);
}

function write(value: unknown, depth: number): string {
  if (depth > 64) throw new TypeError('The value is nested too deeply for canonical JSON');
  if (value === null || typeof value === 'boolean') return String(value);
  if (typeof value === 'string') return text(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(`${value} has no JSON form`);
    // RFC 8785 uses the number format of ECMAScript, and -0 becomes 0.
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${Array.from(value, item => write(item, depth + 1)).join(',')}]`;
  if (typeof value === 'object') {
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError('Only plain objects have a canonical JSON form');
    const entries = value as Record<string, unknown>;
    // The default sort compares UTF-16 code units, as the RFC requires. An absent value is left out, as in JSON.stringify.
    const keys = Object.keys(entries).filter(key => entries[key] !== undefined).sort();
    return `{${keys.map(key => `${text(key)}:${write(entries[key], depth + 1)}`).join(',')}}`;
  }
  throw new TypeError(`A ${typeof value} has no canonical JSON form`);
}

export function canonicalize(value: unknown): string {
  return write(value, 0);
}

export function canonicalBytes(value: unknown): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(canonicalize(value));
}
