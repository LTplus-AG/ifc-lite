/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// NAME(value) and ('NAME',value) have the same public array shape. Keep the
// source kind when it differs from the convention for caller-created arrays.
// Ordinary IFC typed values and numeric lists need no side table entry.
const ifcName = /^IFC[A-Z0-9_]+$/i;
const sourceKinds = new WeakMap<unknown[], boolean>();

export function decodedStepArray<T extends unknown[]>(items: T, typed: boolean): T {
  if (items.length === 2 && typeof items[0] === 'string' && ifcName.test(items[0]) !== typed) {
    sourceKinds.set(items, typed);
  }
  return items;
}

export function isDecodedTyped(value: unknown): value is [string, unknown] {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === 'string'
    && (sourceKinds.get(value) ?? ifcName.test(value[0]));
}
