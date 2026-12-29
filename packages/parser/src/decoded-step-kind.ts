/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { holdsInteger, largeIntegerDigits } from '@ifc-lite/data';

// NAME(value) and ('NAME',value) have the same public array shape. Keep the
// source kind when it differs from the convention for caller-created arrays.
// Ordinary IFC typed values and numeric lists need no side table entry.
const ifcName = /^IFC[A-Z0-9_]+$/i;
const sourceKinds = new WeakMap<unknown[], boolean>();
/** Digits of a typed INTEGER whose decoded number a double had to round (#14585). */
const roundedDigits = new WeakMap<readonly unknown[], string>();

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

/** Remember the digits of `literal` when the number decoded from it, `typed[1]`, is beyond 2^53. */
export function keepIntegerDigits(typed: unknown[], literal: string): void {
  if (typeof typed[1] !== 'number' || Math.abs(typed[1]) <= Number.MAX_SAFE_INTEGER || !holdsInteger(String(typed[0]))) return;
  const digits = largeIntegerDigits(literal);
  if (digits !== null) roundedDigits.set(typed, digits);
}

/** Give a copied value the digits its original remembers. */
export function carryIntegerDigits(original: readonly unknown[], copy: readonly unknown[]): void {
  const digits = roundedDigits.get(original);
  if (digits !== undefined) roundedDigits.set(copy, digits);
}

/** The digits of a typed INTEGER beyond 2^53, from the file or from an edit that gave them as text. */
export function typedIntegerDigits(value: unknown): string | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  return roundedDigits.get(value) ?? (holdsInteger(String(value[0])) ? largeIntegerDigits(value[1]) : null);
}
