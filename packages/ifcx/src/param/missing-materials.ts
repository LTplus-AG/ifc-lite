/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Stored materials whose node is in no layer (ifcx-param `spec/value-resolution.md`, Material nodes). */

import type { ComposedNode } from '../types.js';
import { ownKeys } from './carrier.js';
import { paramRecord } from './inputs-hash.js';
import { pointerToken } from './derived-record.js';

export interface MissingMaterial {
  /** The node that holds the key itself, and not one that inherits it. */
  node: string;
  attribute: string;
  /** For a material in a slot value, the JSON Pointer to it within the value of the key. */
  pointer?: string;
  /** The path that names no node. */
  material: string;
}

/** The path of a material in its stored form: an object whose one member `ref` is a string. */
function materialRef(value: unknown): string | undefined {
  const record = paramRecord(value);
  return record && Object.keys(record).length === 1 && typeof record.ref === 'string' ? record.ref : undefined;
}

/**
 * The stored materials whose `ref` names no node, one for each key that holds one. It is a warning only: the value is
 * valid, and the geometry is the same. No definition is needed.
 *
 * @param composed the nodes of all layers, since the node may be in another layer than the value.
 * @param known the paths that a layer describes. `composed` also has an empty node where an edge leads to none.
 */
export function missingMaterials(
  composed: ReadonlyMap<string, ComposedNode>, known: Pick<ReadonlyMap<string, unknown>, 'has'>,
): MissingMaterial[] {
  const missing: MissingMaterial[] = [];
  for (const [node, content] of composed) {
    const own = ownKeys(content);
    for (const [attribute, stored] of content.attributes) {
      const isSlot = attribute.startsWith('ifcxparam::slot::');
      if (!own.has(attribute) || !(isSlot || attribute.startsWith('ifcxparam::value::'))) continue;
      const check = (value: unknown, pointer?: string): boolean => {
        const material = materialRef(value);
        if (material !== undefined && !known.has(material)) missing.push({ node, attribute, ...(pointer !== undefined && { pointer }), material });
        return material !== undefined;
      };
      if (!isSlot) {
        check(stored);
        continue;
      }
      // The values of a slot value may hold slot values.
      const slots: [string, unknown][] = [['', stored]];
      for (let slot = slots.pop(); slot; slot = slots.pop()) {
        const [at, value] = slot;
        for (const [id, inner] of Object.entries(paramRecord(paramRecord(value)?.values) ?? {})) {
          const pointer = `${at}/values/${pointerToken(id)}`;
          if (!check(inner, pointer)) slots.push([pointer, inner]);
        }
      }
    }
  }
  return missing;
}
