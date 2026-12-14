/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

const MAX_ISUNCHANGED_DEPTH = 64; // no slice value nests this deep; past it a cyclic Map/array/object reports "changed"

type TypedArray =
  | Int8Array
  | Uint8Array
  | Uint8ClampedArray
  | Int16Array
  | Uint16Array
  | Int32Array
  | Uint32Array
  | Float32Array
  | Float64Array
  | BigInt64Array
  | BigUint64Array;

function isTypedArray(value: unknown): value is TypedArray {
  return ArrayBuffer.isView(value) && !(value instanceof DataView);
}

/** `{}` / null-prototype only — excludes class instances and built-ins. */
function isPlainObject(v: unknown): v is Record<PropertyKey, unknown> {
  return typeof v === 'object' && v !== null
    && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
}

function isUnchangedAtDepth(a: unknown, b: unknown, depth: number): boolean {
  if (Object.is(a, b)) return true;
  if (!(depth >= 0 && depth < MAX_ISUNCHANGED_DEPTH)) return false;
  if (a instanceof Set && b instanceof Set) {
    return a.size === b.size && [...a].every((value) => b.has(value));
  }
  if (a instanceof Map && b instanceof Map) {
    return a.size === b.size && [...a].every(([k, v]) => b.has(k) && isUnchangedAtDepth(v, b.get(k), depth + 1));
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => isUnchangedAtDepth(value, b[index], depth + 1));
  }
  if (isTypedArray(a) && isTypedArray(b)) {
    if (a.constructor !== b.constructor || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      // `Object.is`, matching the top-level fast path: two same-position NaNs ARE equal, so reporting "unchanged" loses nothing, while `-0` vs `0` is a real difference that `===` would report "unchanged" and silently drop.
      if (!Object.is(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = Reflect.ownKeys(a).filter((k) => Object.prototype.propertyIsEnumerable.call(a, k)); // string AND symbol keys, `Object.hasOwn`'s own-property-only semantics kept: `Object.keys` alone missed an own enumerable SYMBOL key whose value differs while every string key matches
    return keys.length === Reflect.ownKeys(b).filter((k) => Object.prototype.propertyIsEnumerable.call(b, k)).length && keys.every((k) => Object.hasOwn(b, k) && isUnchangedAtDepth(a[k], b[k], depth + 1));
  }
  return false;
}

/**
 * Whether `a`/`b` are equal, seeing through `Set`/`Map`/array/typed array/
 * plain object rebuilt equal-but-new (#3346), depth-bounded per {@link
 * MAX_ISUNCHANGED_DEPTH}. `Set` of objects NOT covered: reference-based `has`.
 */
export function isUnchanged(a: unknown, b: unknown): boolean {
  return isUnchangedAtDepth(a, b, 0);
}
