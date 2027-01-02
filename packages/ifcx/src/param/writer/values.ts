/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The values a caller gives for inputs, in the stored form a node holds: SI numbers, member ids, `{ref}`. */

import { paramRecord } from '../inputs-hash.js';
import { isQuantity, quantityLiteral } from '../value-types.js';

/**
 * A literal for an input of `type` in stored form, or undefined when it is none. A quantity is a number in SI or
 * `{q, u}`, an enum member its id or `{enum, member}`, a material `{ref}` or `{uri}`, and text is in NFC. Whether the
 * value is allowed is for the evaluator to say.
 */
export function storedLiteral(type: unknown, literal: unknown): unknown {
  if (isQuantity(type)) {
    if (typeof literal === 'number') return Number.isFinite(literal) ? literal : undefined;
    return quantityLiteral(literal, type);
  }
  const given = paramRecord(literal);
  if (type === 'material') return typeof given?.ref === 'string' || typeof given?.uri === 'string' ? literal : undefined;
  if (type === 'integer') return Number.isSafeInteger(literal) ? literal : undefined;
  if (type === 'boolean') return typeof literal === 'boolean' ? literal : undefined;
  if (typeof literal === 'string') return type === 'string' ? literal.normalize('NFC') : literal;
  return paramRecord(type)?.enum !== undefined && typeof given?.member === 'string' ? given.member : undefined;
}
