/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Side-effect-free constants and leaf predicates shared by `integer-json.ts`
 * and `canonical.ts` so eager layer-codec consumers do not pull in param
 * hashing (`@noble/hashes/sha2`), JCS, embedded definitions, or quantity tables.
 */

import { PARAMETER_VALUES_SET } from '@ifc-lite/data';

export const PARAM_BAKED = 'ifcxparam::baked';

/** `user::<Set>::<Name>`: a property of a set that has no official key. `user-key.ts` writes and reads such keys. */
export const USER_PREFIX = 'user::';

/**
 * Where an export without parametric data puts the values, so that its file
 * reopens with an ordinary set and does not claim the reserved name.
 */
export const EXPORTED_VALUES_PREFIX = `${USER_PREFIX}${PARAMETER_VALUES_SET}::`;

export function paramRecord(value: unknown): Record<string, unknown> | undefined {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

const QUANTITY_NAME = /(?:Volume|Area|Length|Weight|Mass|Count|Perimeter)$|^(?:Width|Height|Depth|Thickness)$/;

/** Whether a flat key with this last segment holds a quantity: a common quantity name, or a compound one such as `GrossArea`. */
export function isQuantityProperty(propName: string): boolean {
  return QUANTITY_NAME.test(propName);
}
