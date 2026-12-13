/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Recursively copy nested arrays and plain objects on write, preserving aliases, cycles and sparse holes. */
export function snapshotAttributeValue<T>(value: T, seen?: Map<object, unknown>): T {
  if (Array.isArray(value)) {
    const existing = seen?.get(value);
    if (existing !== undefined) return existing as T;
    const copy: unknown[] = new Array(value.length);
    let visited = seen;
    if (visited) visited.set(value, copy);
    for (let i = 0; i < value.length; i++) {
      if (!Object.hasOwn(value, i)) continue;
      const item = value[i];
      if (Array.isArray(item) || isPlainObject(item)) {
        if (!visited) {
          visited = new Map<object, unknown>();
          visited.set(value, copy);
        }
        copy[i] = snapshotAttributeValue(item, visited);
      } else {
        copy[i] = item;
      }
    }
    return copy as T;
  }
  if (!isPlainObject(value)) return value;
  const existing = seen?.get(value);
  if (existing !== undefined) return existing as T;
  const copy: Record<string, unknown> = Object.getPrototypeOf(value) === null ? Object.create(null) : {};
  let visited = seen;
  if (visited) visited.set(value, copy);
  for (const key of Object.keys(value)) {
    const item = value[key];
    let cloned: unknown;
    if (Array.isArray(item) || isPlainObject(item)) {
      if (!visited) {
        visited = new Map<object, unknown>();
        visited.set(value, copy);
      }
      cloned = snapshotAttributeValue(item, visited);
    } else {
      cloned = item;
    }
    if (key === '__proto__') {
      Object.defineProperty(copy, key, { value: cloned, enumerable: true, writable: true, configurable: true });
    } else {
      copy[key] = cloned;
    }
  }
  return copy as T;
}
