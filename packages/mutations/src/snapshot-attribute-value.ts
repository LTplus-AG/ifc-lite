/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const isContainer = (value: unknown): value is unknown[] | Record<string, unknown> =>
  Array.isArray(value) || isPlainObject(value);

/** Recursively copy nested arrays and plain objects on write, preserving aliases, cycles and sparse holes. */
export function snapshotAttributeValue<T>(value: T, seen?: Map<object, unknown>): T {
  if (!isContainer(value)) return value;
  const existing = seen?.get(value);
  if (existing !== undefined) return existing as T;
  const isArray = Array.isArray(value);
  const copy: unknown[] | Record<string, unknown> = isArray
    ? new Array(value.length)
    : Object.getPrototypeOf(value) === null ? Object.create(null) : {};
  let visited = seen;
  visited?.set(value, copy);
  const cloneChild = (item: unknown): unknown => {
    if (!isContainer(item)) return item;
    visited ??= new Map<object, unknown>([[value, copy]]);
    return snapshotAttributeValue(item, visited);
  };
  if (isArray) {
    for (let i = 0; i < value.length; i++) {
      if (Object.hasOwn(value, i)) (copy as unknown[])[i] = cloneChild(value[i]);
    }
  } else {
    for (const key of Object.keys(value)) {
      const cloned = cloneChild((value as Record<string, unknown>)[key]);
      if (key === '__proto__') {
        Object.defineProperty(copy, key, { value: cloned, enumerable: true, writable: true, configurable: true });
      } else {
        (copy as Record<string, unknown>)[key] = cloned;
      }
    }
  }
  return copy as T;
}
