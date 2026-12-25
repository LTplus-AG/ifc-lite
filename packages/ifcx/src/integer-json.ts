/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFCX JSON with every digit of an integer beyond 2^53 (#14585).
 *
 * `JSON.parse` gives a double, which rounds such an integer. In memory a
 * property holds it as a typed record with its digits as text,
 * `{ type: 'IfcInteger', value: '1234567890123456789' }`, the form every other
 * writer here takes. A pset-qualified key holds that record in the file too, so
 * no JSON reader can round it. A flat official key and a `user::` key hold a
 * bare value, so there the file has the digits as a JSON number.
 */

import { PropertyValueType, holdsInteger, largeIntegerDigits, type PropertyValue } from '@ifc-lite/data';
import { EXPORTED_VALUES_PREFIX, isQuantityProperty, PARAM_BAKED, paramRecord, USER_PREFIX } from './integer-json-constants.js';
import { ATTR, IFCLITE_ATTR, isTypedPropertyValue, parseV5aKey, type IfcxFile, type TypedPropertyValue } from './types.js';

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
function holdsBareValue(key: string): boolean {
  return key.startsWith(ATTR.PROP_PREFIX) || key.startsWith(USER_PREFIX);
}

/** A prefix no string of the document has, to carry digits through `JSON`. */
const newMarker = (): string => `ifclite-integer-${Math.random().toString(36).slice(2)}:`;

/** An integer token of 16 or more digits between JSON punctuation. A string can look like one, so this only gates the scan. */
const MAY_HOLD_LARGE_INTEGER = /[:,[\s]-?\d{16,}\s*[,}\]]/;

/** `text` with each integer token a double cannot hold replaced by a marked string, or `null` when there is none. */
function markLargeIntegers(text: string, marker: string): string | null {
  const pieces: string[] = [];
  let copied = 0;
  const token = /"|-?[1-9]\d{15,}/g, keyColon = /\s*:/y;
  for (let match = token.exec(text); match; match = token.exec(text)) {
    if (match[0] === '"') {
      let end = text.indexOf('"', token.lastIndex);
      for (; end >= 0; end = text.indexOf('"', end + 1)) {
        let slashes = 0;
        while (text[end - 1 - slashes] === '\\') slashes++;
        if (slashes % 2 === 0) break;
      }
      if (end < 0) return null; // not JSON; `JSON.parse` says so
      token.lastIndex = end + 1;
    } else if (!/[\d.eE+-]/.test(text.charAt(match.index - 1)) && !/[.eE]/.test(text.charAt(token.lastIndex))
      && largeIntegerDigits(match[0]) !== null) {
      keyColon.lastIndex = token.lastIndex;
      if (keyColon.test(text)) return null; // an unquoted key is not JSON either
      pieces.push(text.slice(copied, match.index), `"${marker}${match[0]}"`);
      copied = token.lastIndex;
    }
  }
  return copied === 0 ? null : pieces.join('') + text.slice(copied);
}

/** Replace the marked strings below `value` with numbers, without recursion: a file may nest without limit. */
function toNumbers(value: object, marker: string): void {
  const pending: object[] = [value];
  for (let holder = pending.pop(); holder; holder = pending.pop()) {
    const members = holder as Record<string, unknown>;
    for (const key of Object.keys(members)) {
      const member = members[key];
      if (typeof member === 'string' && member.startsWith(marker)) members[key] = Number(member.slice(marker.length));
      else if (member !== null && typeof member === 'object') pending.push(member);
    }
  }
}

/** Whether a bare number under a key of {@link holdsBareValue} is a quantity, as `routesToQuantityTable` reads it. */
function namesQuantity(key: string): boolean {
  return !key.startsWith(EXPORTED_VALUES_PREFIX) && isQuantityProperty(key.slice(key.lastIndexOf('::') + 2));
}

/** Only for the keys this module writes: a foreign attribute goes back in the form it had, with its number as a double. */
function keepPropertyDigits(attributes: Record<string, unknown>, marker: string, preserveRoundTripTypedNumbers: boolean): void {
  const digitsOf = (value: unknown): string | null =>
    typeof value === 'string' && value.startsWith(marker) ? value.slice(marker.length) : null;
  for (const key of Object.keys(attributes)) {
    const holdsBare = holdsBareValue(key);
    const v5a = holdsBare ? null : parseV5aKey(key);
    if (!holdsBare && !v5a) continue;
    const value = attributes[key];
    const bare = digitsOf(value);
    // Quantities are doubles: a bare number under a pset-qualified key, and one under a flat key with a quantity name.
    if (bare !== null && holdsBare && !namesQuantity(key)) attributes[key] = { type: 'IfcInteger', value: bare } satisfies TypedPropertyValue;
    else if (isTypedPropertyValue(value) && holdsInteger(value.type) && !v5a?.setName.startsWith('Qto_')) {
      const digits = digitsOf(value.value);
      // For content-addressed layers (#15106), keep unquoted typed numbers whose JSON spelling
      // already round-trips through `Number` (`String(Number(d)) === d`, e.g. pre-#15106 stored
      // layers written by `JSON.stringify`) as numbers so their `blake3` layer ID stays identical.
      if (digits !== null && (!preserveRoundTripTypedNumbers || String(Number(digits)) !== digits)) {
        value.value = digits;
      }
    }
  }
}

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

function parseIfcxJsonInternal(text: string, preserveRoundTripTypedNumbers: boolean): unknown {
  const marker = newMarker();
  const marked = MAY_HOLD_LARGE_INTEGER.test(text) ? markLargeIntegers(text, marker) : null;
  if (marked === null) return JSON.parse(text);
  const document = JSON.parse(marked) as { data?: unknown } | null;
  const holder = { document };
  if (Array.isArray(document?.data)) {
    const nodes = document.data as Array<{ path?: unknown; attributes?: unknown } | null>;
    // The stored digest of a baked node covers its attributes as JSON.parse reads them.
    const baked = bakedNodePaths(nodes);
    for (const node of nodes) {
      const attributes = paramRecord(node?.attributes);
      if (attributes && !baked.has(node?.path)) keepPropertyDigits(attributes, marker, preserveRoundTripTypedNumbers);
    }
  }
  toNumbers(holder, marker);
  return holder.document;
}

/** `JSON.parse` for an IFCX document that keeps the digits of property integers beyond 2^53. Throws what `JSON.parse` throws. */
export function parseIfcxJson(text: string): unknown {
  return parseIfcxJsonInternal(text, false);
}

/**
 * `JSON.parse` for a content-addressed IFCX layer document (#15106).
 *
 * Preserves bare large-integer digits on `bsi::ifc::prop::*` and `user::*` keys,
 * quoted large-integer strings, and non-round-trippable unquoted typed integers,
 * while keeping unquoted typed integer numbers whose JSON spelling already
 * round-trips through JS `Number` (`String(Number(d)) === d`) numeric so stored
 * pre-#15106 layers keep their original `blake3` layer ID.
 */
export function parseIfcxLayerJson(text: string): unknown {
  return parseIfcxJsonInternal(text, true);
}

/** Canonical JSON integer literal for an in-memory large integer carried under a bare-value property key, or `null`. */
export function bareIntegerLiteral(key: string, value: unknown): string | null {
  if (!holdsBareValue(key) || namesQuantity(key) || !isTypedPropertyValue(value) || value.type !== 'IfcInteger') return null;
  const digits = largeIntegerDigits(value.value);
  // STEP writes `+1` and `01`; JSON has neither.
  return digits === null ? null : String(BigInt(digits));
}

/** `JSON.stringify` for an IFCX document, the inverse of {@link parseIfcxJson}. */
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
