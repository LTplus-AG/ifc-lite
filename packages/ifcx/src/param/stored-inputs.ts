/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Which stored inputs a node reads, by the resolution table of ifcx-param (spec/value-resolution.md). */

import type { ComposedNode } from '../types.js';
import { ownKeys } from './carrier.js';
import { isHashedKey, PARAM_REF } from './inputs-hash.js';

/** A type node reads the keys of its composed node. */
export function typeInputs(type: ComposedNode): Map<string, unknown> {
  return new Map([...type.attributes].filter(([key]) => isHashedKey(key)));
}

/**
 * An occurrence reads its own keys, then those of the composed type node. What another edge supplies is no source,
 * except for the pin, which comes through any edge. These are the keys that `inputsHash` covers.
 */
export function occurrenceInputs(node: ComposedNode, type: ComposedNode | undefined): Map<string, unknown> {
  const inputs = type ? typeInputs(type) : new Map<string, unknown>();
  const own = ownKeys(node);
  for (const [key, value] of node.attributes) if (key === PARAM_REF || (isHashedKey(key) && own.has(key))) inputs.set(key, value);
  return inputs;
}
