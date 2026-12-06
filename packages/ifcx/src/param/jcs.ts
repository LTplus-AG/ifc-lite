/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * RFC 8785 (JSON Canonicalization Scheme) serialisation.
 *
 * This is not `canonical.ts`, which applies NFC and layer-specific ordering.
 * ifcx-param hashes are SHA-256 over these bytes. `tests/vectors/jcs/rfc8785.json`
 * gates this file. LTplus-AG/ifcx-param keeps a copy for its Rust implementation
 * at `rust/param/tests/vectors/jcs/rfc8785.json`; change both copies together.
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
 * The value of an own, enumerable data property. A missing index (a hole), an
 * accessor or a non-enumerable property has no JSON form here.
 */
function dataValue(obj: object, key: string | number): unknown {
  const d = Object.getOwnPropertyDescriptor(obj, key);
  if (!d) throw new JcsError('unsupported-type', `property ${key} is missing (a hole)`);
  if (!('value' in d)) throw new JcsError('unsupported-type', `property ${key} is an accessor`);
  if (!d.enumerable) throw new JcsError('unsupported-type', `property ${key} is not enumerable`);
  return d.value;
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
    // Each property is read once, through its descriptor, so no getter runs and
    // nothing can change mid-walk. Proxies are not supported: their traps run code.
    const keys = Reflect.ownKeys(obj);
    if (isArray) {
      // With every index present (dataValue throws on a hole), a count of n + 1 leaves
      // room for `length` only: no symbol, named or hidden key that would be dropped.
      const n = (obj as unknown[]).length;
      if (keys.length !== n + 1) {
        throw new JcsError('unsupported-type', 'array has holes or non-index properties');
      }
      const items: string[] = [];
      for (let i = 0; i < n; i++) items.push(serialise(dataValue(obj, i), path));
      return `[${items.join(',')}]`;
    }
    const entries: [string, unknown][] = [];
    for (const k of keys) {
      if (typeof k === 'symbol') throw new JcsError('unsupported-type', 'object has a symbol key');
      entries.push([k, dataValue(obj, k)]);
    }
    // String `<` compares UTF-16 code units, which is what RFC 8785 specifies.
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${serialiseString(k)}:${serialise(v, path)}`).join(',')}}`;
  } finally {
    path.delete(obj);
  }
}

/** The RFC 8785 canonical form of a JSON value, as a string. */
export function jcsCanonicalString(value: unknown): string {
  return serialise(value, new Set());
}

/** The RFC 8785 canonical form of a JSON value, as UTF-8 bytes. */
export function jcsCanonicalBytes(value: unknown): Uint8Array {
  // Constructed per call: a module-level encoder is load-time work, and
  // @ifc-lite/ifcx declares no side effects.
  return new TextEncoder().encode(jcsCanonicalString(value));
}
