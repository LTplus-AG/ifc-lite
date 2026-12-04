/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * RFC 8785 (JSON Canonicalization Scheme) serialisation.
 *
 * This is not `canonical.ts`, which applies NFC and layer-specific ordering.
 * ifcx-param hashes are SHA-256 over these bytes. `tests/vectors/jcs/rfc8785.json`
 * gates this file, and the Rust implementation must pass the same vectors once it
 * exists.
 *
 * Output follows RFC 8785 section 3.2: no whitespace, object members sorted by
 * UTF-16 code units of the key, numbers as ECMAScript Number-to-String,
 * strings with the minimal escape set of section 3.2.2.2.
 */

export type JcsErrorCode =
  | 'non-finite-number'
  | 'unsupported-type'
  | 'non-plain-object'
  | 'lone-surrogate'
  | 'circular'
  | 'too-deep';

/** Thrown for any value that has no RFC 8785 serialisation. */
export class JcsError extends Error {
  readonly code: JcsErrorCode;
  constructor(code: JcsErrorCode, message: string) {
    super(message);
    this.name = 'JcsError';
    this.code = code;
  }
}

const ESCAPES: Record<string, string> = {
  '"': '\\"',
  '\\': '\\\\',
  '\b': '\\b',
  '\t': '\\t',
  '\n': '\\n',
  '\f': '\\f',
  '\r': '\\r',
};

function loneSurrogate(index: number): JcsError {
  return new JcsError('lone-surrogate', `string has an unpaired surrogate at index ${index}`);
}

function serialiseString(s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw loneSurrogate(i);
      out += s[i] + s[i + 1];
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      throw loneSurrogate(i);
    } else if (c < 0x20 || c === 0x22 || c === 0x5c) {
      out += ESCAPES[s[i]] ?? `\\u${c.toString(16).padStart(4, '0')}`;
    } else {
      out += s[i];
    }
  }
  return `${out}"`;
}

/**
 * Guard against runaway recursion; not a normative limit. The loader rejects
 * documents nested past the spec's limit (600), and hash preimages wrap that
 * content a few levels deeper, so this sits well above both. Depth counts
 * containers; a scalar at the root has depth 0.
 */
export const JCS_MAX_DEPTH = 1024;

function serialise(value: unknown, path: Set<object>): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'string':
      return serialiseString(value);
    case 'number':
      if (!Number.isFinite(value)) {
        throw new JcsError('non-finite-number', `${value} has no JSON representation`);
      }
      // String(-0) is "0", as RFC 8785 requires.
      return String(value);
    case 'object':
      break;
    default:
      throw new JcsError('unsupported-type', `${typeof value} cannot be canonicalised`);
  }

  const obj = value as object;
  if (path.has(obj)) throw new JcsError('circular', 'circular reference');
  if (path.size >= JCS_MAX_DEPTH) {
    throw new JcsError('too-deep', `nesting exceeds ${JCS_MAX_DEPTH} levels`);
  }
  const proto = Object.getPrototypeOf(obj);
  const isArray = Array.isArray(obj);
  if (isArray ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) {
    throw new JcsError('non-plain-object', 'only plain objects and arrays are supported');
  }
  path.add(obj);
  try {
    if (isArray) {
      // Own keys must be exactly the indices then `length`; anything else (a hole, a
      // symbol, named or hidden key) would be dropped. Own keys list indices in
      // ascending order first, so `length` sits at position n only without holes.
      const own = Reflect.ownKeys(obj);
      if (own.length !== obj.length + 1 || own[obj.length] !== 'length') {
        throw new JcsError('unsupported-type', 'array has holes or non-index properties');
      }
      // Re-check each index as it is read: a getter or Proxy can remove one mid-walk.
      const items: string[] = [];
      for (let i = 0; i < obj.length; i++) {
        if (!Object.hasOwn(obj, i)) {
          throw new JcsError('unsupported-type', 'array has holes or non-index properties');
        }
        items.push(serialise(obj[i], path));
      }
      return `[${items.join(',')}]`;
    }
    // Symbol keys and non-enumerable properties would be dropped.
    const keys = Object.keys(obj);
    if (Reflect.ownKeys(obj).length !== keys.length) {
      throw new JcsError('unsupported-type', 'object has symbol or non-enumerable properties');
    }
    const record = obj as Record<string, unknown>;
    // The default sort compares UTF-16 code units, which is what RFC 8785 specifies.
    return `{${keys.sort().map((k) => `${serialiseString(k)}:${serialise(record[k], path)}`).join(',')}}`;
  } finally {
    path.delete(obj);
  }
}

/** The RFC 8785 canonical form of a JSON value, as a string. */
export function jcsCanonicalString(value: unknown): string {
  return serialise(value, new Set());
}

const UTF8 = new TextEncoder();

/** The RFC 8785 canonical form of a JSON value, as UTF-8 bytes. */
export function jcsCanonicalBytes(value: unknown): Uint8Array {
  return UTF8.encode(jcsCanonicalString(value));
}
