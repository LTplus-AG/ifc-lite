/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFCX JSON parser with every digit of an integer beyond 2^53 (#14585, #15106).
 *
 * `JSON.parse` gives a double, which rounds such an integer. In memory a
 * property holds it as a typed record with its digits as text,
 * `{ type: 'IfcInteger', value: '1234567890123456789' }`, the form every other
 * writer here takes. A pset-qualified key holds that record in the file too, so
 * no JSON reader can round it. A flat official key and a `user::` key hold a
 * bare value, so there the file has the digits as a JSON number.
 */

import { holdsInteger, largeIntegerDigits } from '@ifc-lite/data';
import { paramRecord } from './integer-json-constants.js';
import {
  bakedNodePaths,
  bareIntegerLiteral,
  holdsBareValue,
  ifcxPropertyValue,
  integerRounding,
  namesQuantity,
  newMarker,
  stringifyIfcx,
  type RoundedInteger,
} from './integer-json-write.js';
import { isTypedPropertyValue, parseV5aKey, type TypedPropertyValue } from './types.js';

export { bakedNodePaths, bareIntegerLiteral, ifcxPropertyValue, integerRounding, stringifyIfcx, type RoundedInteger };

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
