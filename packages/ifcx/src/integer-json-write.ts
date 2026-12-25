/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Writer and canonicalization helpers for IFCX integers beyond 2^53 (#14585, #15106).
 *
 * Kept separate from the JSON parser (`integer-json.ts`) so eager layer
 * hashing and serialization (`computeLayerId`, `stringifyIfcx`) do not pull
 * `parseIfcxJson` / `parseIfcxLayerJson` into the viewer's eager startup chunk.
 */

import { PropertyValueType, largeIntegerDigits, type PropertyValue } from '@ifc-lite/data';
import { EXPORTED_VALUES_PREFIX, isQuantityProperty, PARAM_BAKED, paramRecord, USER_PREFIX } from './integer-json-constants.js';
import { ATTR, IFCLITE_ATTR, isTypedPropertyValue, type IfcxFile, type TypedPropertyValue } from './types.js';

/** An integer property beyond 2^53 whose exported value is, or will be read as, a rounded number. */
export interface RoundedInteger {
  entityId: number;
  psetName: string;
  propertyName: string;
  /**
   * True when the session holds only a rounded number, so the exact integer is
   * not in the file. False when the file has every digit, but under a key that
   * holds a bare JSON number: a reader that parses numbers as doubles, as
   * `JSON.parse` does, rounds it.
   */
  valueLost: boolean;
}

/** The value of a property as an IFCX attribute holds it in memory: an integer beyond 2^53 as its typed record. */
export function ifcxPropertyValue(value: PropertyValue, type: PropertyValueType): PropertyValue | TypedPropertyValue {
  // An IfcNumericMeasure reads as Real, and may hold such an integer too. No other Real is text.
  const digits = type === PropertyValueType.Integer || type === PropertyValueType.Real ? largeIntegerDigits(value) : null;
  return digits === null ? value : { type: 'IfcInteger', value: digits };
}

/** What to report for a property written from `value`, `bare` when a key that holds a bare value carries it. */
export function integerRounding(value: PropertyValue, type: PropertyValueType, bare: boolean): Pick<RoundedInteger, 'valueLost'> | null {
  if (type === PropertyValueType.Integer && typeof value === 'number' && Math.abs(value) > Number.MAX_SAFE_INTEGER) return { valueLost: true };
  return bare && ifcxPropertyValue(value, type) !== value ? { valueLost: false } : null;
}

/** Whether the file holds a bare JSON value under `key`, not a typed record. Reading and writing share it, so no other key changes its form. */
export function holdsBareValue(key: string): boolean {
  return key.startsWith(ATTR.PROP_PREFIX) || key.startsWith(USER_PREFIX);
}

/** Whether a bare number under a key of {@link holdsBareValue} is a quantity, as `routesToQuantityTable` reads it. */
export function namesQuantity(key: string): boolean {
  return !key.startsWith(EXPORTED_VALUES_PREFIX) && isQuantityProperty(key.slice(key.lastIndexOf('::') + 2));
}

/** A prefix no string of the document has, to carry digits through `JSON`. */
export const newMarker = (): string => `ifclite-integer-${Math.random().toString(36).slice(2)}:`;

/**
 * Paths that carry `ifcxparam::baked` on any non-derived node in `data`; numbers on those paths stay doubles.
 * Derived cache nodes (`ifclite::derived: true`) are excluded so adding or dropping cache siblings never changes
 * how surviving nodes parse, serialize, or hash (#15106).
 */
export function bakedNodePaths(data: readonly ({ path?: unknown; attributes?: unknown } | null)[]): Set<unknown> {
  return new Set(
    data
      .filter((node) => {
        const attributes = paramRecord(node?.attributes);
        return Boolean(attributes && attributes[IFCLITE_ATTR.DERIVED] !== true && PARAM_BAKED in attributes);
      })
      .map((node) => node?.path)
  );
}

/** Canonical JSON integer literal for an in-memory large integer carried under a bare-value property key, or `null`. */
export function bareIntegerLiteral(key: string, value: unknown): string | null {
  if (!holdsBareValue(key) || namesQuantity(key) || !isTypedPropertyValue(value) || value.type !== 'IfcInteger') return null;
  const digits = largeIntegerDigits(value.value);
  // STEP writes `+1` and `01`; JSON has neither.
  return digits === null ? null : String(BigInt(digits));
}

/** `JSON.stringify` for an IFCX document, the inverse of `parseIfcxJson`. */
export function stringifyIfcx(file: Pick<IfcxFile, 'data'>, pretty: boolean): string {
  const marker = newMarker();
  const baked = bakedNodePaths(file.data);
  let marked = false;
  const data = file.data.map((node) => {
    if (baked.has(node.path)) return node;
    let attributes = node.attributes;
    for (const [key, value] of Object.entries(attributes ?? {})) {
      const literal = bareIntegerLiteral(key, value);
      if (literal === null) continue;
      if (attributes === node.attributes) attributes = { ...attributes };
      (attributes as Record<string, unknown>)[key] = `${marker}${literal}`;
      marked = true;
    }
    return attributes === node.attributes ? node : { ...node, attributes };
  });
  const json = JSON.stringify(marked ? { ...file, data } : file, null, pretty ? 2 : undefined);
  return marked ? json.replace(new RegExp(`"${marker}(-?\\d+)"`, 'g'), '$1') : json;
}
