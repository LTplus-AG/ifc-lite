/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { jcsCanonicalBytes } from './jcs.js';

export class CarrierError extends Error {
  constructor(readonly code: string, key: string) {
    super(`${code} on ${key}`);
  }
}

export const PARAM_REF = 'ifcxparam::ref';
export const PARAM_BAKED = 'ifcxparam::baked';
export const PARAM_DERIVED = 'ifcxparam::derived';

export function paramRecord(value: unknown): Record<string, unknown> | undefined {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

export function sha256Digest(bytes: Uint8Array): string {
  return `sha256-${bytesToHex(sha256(bytes))}`;
}

/** The key segment of a definition id: `example.org/sanitary/wall-basin` gives `org.example::sanitary.wall-basin`. */
export function definitionKeyOf(id: string): string {
  const [domain, ...path] = id.split('/');
  return `${domain.split('.').reverse().join('.')}::${path.join('.')}`;
}

/** Hash the stored attributes of a composed v1.0 occurrence and project its supplied values. */
export function hashInputs(
  attributes: ReadonlyMap<string, unknown>,
  definition: { id: string; inputs: Readonly<Record<string, unknown>> },
  typedOwn?: ReadonlySet<string>,
): { inputsHash: string; values: Record<string, unknown> } {
  const definitionKey = definitionKeyOf(definition.id);
  const declared = new Map<string, string>();
  for (const [id, input] of Object.entries(definition.inputs)) {
    const type = paramRecord(input)?.type;
    const family = Object.hasOwn(paramRecord(type) ?? {}, 'slot') ? 'slot' : 'value';
    declared.set(`ifcxparam::${family}::${definitionKey}::${id}`, id);
  }

  const stored: Record<string, unknown> = Object.create(null);
  const values: Record<string, unknown> = Object.create(null);
  for (const [key, value] of attributes) {
    if (key === PARAM_REF || key === 'ifcxparam::row') {
      stored[key] = value;
    } else if (/^ifcxparam::(?:value|slot|bind)::/.test(key)) {
      const id = declared.get(key);
      if (id === undefined) throw new Error(`Undeclared parametric input key ${key}`);
      stored[key] = value;
      if (typedOwn?.has(key) && paramRecord(definition.inputs[id])?.scope !== 'instance') {
        throw new CarrierError('typeOverride', key);
      }
      values[id] = value;
    }
  }
  const inputsHash = sha256Digest(jcsCanonicalBytes({ v: 'ifcx-param-inputs/1', attributes: stored }));
  return { inputsHash, values };
}
