/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PropertySet } from '@ifc-lite/data';
import { memberId } from './rename-member-visibility.js';
import type { PropertyMutation } from './types.js';

function isNonPlainBuiltin(value: object): boolean {
  return ArrayBuffer.isView(value)
    || Object.prototype.toString.call(value) !== '[object Object]';
}

function isCrossRealmObjectPrototype(proto: object): boolean {
  if (Object.getPrototypeOf(proto) !== null) return false;
  const ctor = Object.getOwnPropertyDescriptor(proto, 'constructor')?.value;
  return typeof ctor === 'function' && ctor.name === 'Object';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  if (isNonPlainBuiltin(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null
    || proto === Object.prototype
    || (typeof proto === 'object' && isCrossRealmObjectPrototype(proto));
}

function isTypedMarkerObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  if (isNonPlainBuiltin(value)) return false;
  return 'real' in value || 'typed' in value || 'literal' in value;
}

const isContainer = (value: unknown): value is unknown[] | Record<string, unknown> =>
  Array.isArray(value) || isPlainObject(value) || isTypedMarkerObject(value);

function defineCopiedProp(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === '__proto__') {
    Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
  } else {
    target[key] = value;
  }
}

/** Recursively copy nested arrays, plain objects and typed markers on write, preserving aliases, cycles and sparse holes. */
export function snapshotAttributeValue<T>(value: T, seen?: Map<object, unknown>): T {
  if (!isContainer(value)) return value;
  const existing = seen?.get(value);
  if (existing !== undefined) return existing as T;
  const isArray = Array.isArray(value);
  const plain = !isArray && isPlainObject(value);
  const copy: unknown[] | Record<string, unknown> = isArray
    ? new Array(value.length)
    : plain && Object.getPrototypeOf(value) === null ? Object.create(null) : {};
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
    return copy as T;
  }
  const objCopy = copy as Record<string, unknown>;
  const objValue = value as Record<string, unknown>;
  const marker = isTypedMarkerObject(value);
  const cloneTypedPayload = (payload: unknown): unknown => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload) || isNonPlainBuiltin(payload) || isContainer(payload)) {
      return cloneChild(payload);
    }
    visited ??= new Map<object, unknown>([[value, copy]]);
    const existingPayload = visited.get(payload);
    if (existingPayload !== undefined) return existingPayload;
    const payloadCopy: Record<string, unknown> = {};
    visited.set(payload, payloadCopy);
    const payloadObj = payload as Record<string, unknown>;
    for (const key of Object.keys(payload)) {
      defineCopiedProp(payloadCopy, key, cloneChild(payloadObj[key]));
    }
    for (const prop of ['type', 'value'] as const) {
      if (prop in payload && !Object.hasOwn(payloadCopy, prop)) {
        defineCopiedProp(payloadCopy, prop, cloneChild(payloadObj[prop]));
      }
    }
    return payloadCopy;
  };
  for (const key of Object.keys(value)) {
    const rawChild = objValue[key];
    defineCopiedProp(objCopy, key, marker && key === 'typed' ? cloneTypedPayload(rawChild) : cloneChild(rawChild));
  }
  if (marker) {
    for (const markerKey of ['real', 'typed', 'literal'] as const) {
      if (!(markerKey in value) || Object.hasOwn(objCopy, markerKey)) continue;
      const rawChild = objValue[markerKey];
      defineCopiedProp(objCopy, markerKey, markerKey === 'typed' ? cloneTypedPayload(rawChild) : cloneChild(rawChild));
    }
  }
  return copy as T;
}

/**
 * Give the caller its own copy of every list value in `sets`, which the caller already owns apart from their
 * members. A list of the overlay would otherwise change without a new revision or a journal row (#15628).
 */
export function ownListValues<T extends PropertySet>(sets: T[]): T[] {
  for (const set of sets as PropertySet[]) {
    if (!set.properties.some(property => Array.isArray(property.value))) continue;
    set.properties = set.properties.map(property => {
      if (!Array.isArray(property.value)) return property;
      const copy = { ...property, value: snapshotAttributeValue(property.value) };
      const expressId = memberId(property); // Not enumerable, so the spread leaves it out.
      if (expressId !== undefined) Object.defineProperty(copy, 'expressId', { value: expressId });
      return copy;
    });
  }
  return sets;
}

/** An overlay row for a caller: the row itself, or a copy when it holds a list the caller could change (#15628). */
export function ownPropertyRow(row: Readonly<PropertyMutation>): Readonly<PropertyMutation> {
  const origin = row.renamedFrom?.property;
  const holdsList = Array.isArray(row.value) || Array.isArray(origin?.value) || Array.isArray(origin?.values);
  return holdsList ? snapshotAttributeValue(row) : row;
}
