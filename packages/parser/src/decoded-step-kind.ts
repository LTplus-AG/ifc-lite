/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { holdsInteger, largeIntegerDigits } from '@ifc-lite/data';

// NAME(value) and ('NAME',value) have the same public array shape. Keep the
// source kind when it differs from the convention for caller-created arrays.
// Ordinary IFC typed values and numeric lists need no side table entry.
const ifcName = /^IFC[A-Z0-9_]+$/i;
const sourceKinds = new WeakMap<readonly unknown[], boolean>();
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

/** Preserve whether a copied two-element array was decoded as a STEP typed value or list (#16136). */
export function carrySourceKind(original: readonly unknown[], copy: readonly unknown[]): void {
  const kind = sourceKinds.get(original);
  if (kind !== undefined) sourceKinds.set(copy, kind);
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
  if (!isDecodedTyped(value)) return null;
  return roundedDigits.get(value) ?? (holdsInteger(value[0]) ? largeIntegerDigits(value[1]) : null);
}

// #16153. Only malformed SingleValue records have an entry. Carry it over
// when a material or metadata view copies the attributes of an existing row.
export const nominalTargets = new WeakMap<readonly unknown[], number>();
export function carryNominalTarget(
  original: readonly unknown[], copy: readonly unknown[],
  named: readonly (readonly [string, unknown])[], positional: readonly (readonly [number, unknown])[],
): void {
  const target = nominalTargets.get(original);
  // Replacing #999 with the number 999 changes the token even though the
  // decoded slot compares equal. Renaming the property leaves the token alone.
  if (target === undefined || named.some(([name]) => name === 'NominalValue') || positional.some(([i]) => i === 2)) return;
  nominalTargets.set(copy, target);
}

// Top-level slots whose STEP source token was an unquoted `*` (derived/omitted).
// Kept out of string display columns while preserving raw `'*'` for callers such
// as IfcSIUnit dimensions and keeping quoted `'*'` literals intact.
const derivedAttrIndices = new WeakMap<readonly unknown[], number[]>();

export function markDerivedAttr(attrs: readonly unknown[], index: number): void {
  const list = derivedAttrIndices.get(attrs);
  if (list) list.push(index);
  else derivedAttrIndices.set(attrs, [index]);
}

export function isDerivedAttr(attrs: readonly unknown[], index: number): boolean {
  const list = derivedAttrIndices.get(attrs);
  return list !== undefined && list.includes(index);
}
