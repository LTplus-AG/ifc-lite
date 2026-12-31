/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { PARAM_BAKED, paramRecord } from '../integer-json-constants.js';
import { jcsCanonicalBytes } from './jcs.js';

export { PARAM_BAKED, paramRecord };

export class CarrierError extends Error {
  constructor(readonly code: string, readonly key: string, readonly edge?: string) {
    super(`${code} on ${key}${edge === undefined ? '' : ` at its edge ${edge}`}`);
  }
}

export const PARAM_REF = 'ifcxparam::ref';
export const PARAM_DERIVED = 'ifcxparam::derived';

/** Whether a derived record is of a release that this reader can check. A record that names none is. */
export const isKnownRelease = (language: unknown): boolean => language === undefined || language === 'ifcx-param/1.0';

/** The releases whose inputs and properties are declared as in 1.0. Whether this reader can check a bake of them is another matter. */
const DECLARED_ALIKE = new Set<unknown>([undefined, 'ifcx-param/1.0', 'ifcx-param/1.1', 'ifcx-param/1.2', 'ifcx-param/1.3']);
export const canReadDeclarations = (language: unknown): boolean => DECLARED_ALIKE.has(language);

export function sha256Digest(bytes: Uint8Array): string {
  return `sha256-${bytesToHex(sha256(bytes))}`;
}

/** The key segment of a definition id: `example.org/sanitary/wall-basin` gives `org.example::sanitary.wall-basin`. */
export function definitionKeyOf(id: string): string {
  const [domain, ...path] = id.split('/');
  return `${domain.split('.').reverse().join('.')}::${path.join('.')}`;
}

const HASHED_INPUT = /^ifcxparam::(?:value|slot|bind)::/;

/** Whether `inputsHash` covers the key. */
export const isHashedKey = (key: string): boolean => key === PARAM_REF || key === 'ifcxparam::row' || HASHED_INPUT.test(key);

/**
 * The hash of the inputs a composed occurrence stores, whether or not its definition is at hand. It equals
 * `hashInputs`, which also checks each key against the definition.
 */
export function storedInputsHash(attributes: ReadonlyMap<string, unknown>): string {
  const stored = Object.fromEntries([...attributes].filter(([key]) => isHashedKey(key)));
  return sha256Digest(jcsCanonicalBytes({ v: 'ifcx-param-inputs/1', attributes: stored }));
}

/** Hash the stored attributes of a composed v1.0 occurrence and project its supplied values. */
export function hashInputs(
  attributes: ReadonlyMap<string, unknown>,
  definition: { id: string; inputs: Readonly<Record<string, unknown>> },
  typedOwn?: Pick<ReadonlySet<string>, 'has'>,
): { inputsHash: string; values: Record<string, unknown> } {
  const definitionKey = definitionKeyOf(definition.id);
  const declared = new Map<string, string>();
  for (const [id, input] of Object.entries(definition.inputs)) {
    const type = paramRecord(input)?.type;
    const family = Object.hasOwn(paramRecord(type) ?? {}, 'slot') ? 'slot' : 'value';
    declared.set(`ifcxparam::${family}::${definitionKey}::${id}`, id);
  }

  const values: Record<string, unknown> = Object.create(null);
  for (const [key, value] of attributes) {
    if (HASHED_INPUT.test(key)) {
      const id = declared.get(key);
      if (id === undefined) throw new Error(`Undeclared parametric input key ${key}`);
      if (typedOwn?.has(key) && paramRecord(definition.inputs[id])?.scope !== 'instance') {
        throw new CarrierError('typeOverride', key);
      }
      values[id] = value;
    }
  }
  return { inputsHash: storedInputsHash(attributes), values };
}
