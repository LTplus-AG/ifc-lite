/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PropertySet } from './encodingUtils';

type DisplayProperty = { name: string; value: unknown; isMutated: boolean; type?: number; dataType?: string };
export type DisplayPropertySet = {
  name: string;
  properties: DisplayProperty[];
  isNewPset: boolean;
  source?: PropertySet['source'];
  /** Read-only: its values are attributes of the IFC record (see `PropertySet.predefined`). */
  predefined?: true;
  /** The set record's GlobalId, when the reader had one: a predefined record's identity. */
  globalId?: string;
};

export function mergePropertySetLists(base: DisplayPropertySet[], incoming: DisplayPropertySet[]): DisplayPropertySet[] {
  const merged = base.map(pset => ({ ...pset, properties: [...pset.properties] }));
  // A predefined set and an ordinary one of the same name are two instances:
  // merging them would lock the ordinary properties or unlock the predefined ones.
  // Predefined records are read-only attribute views keyed by name and GlobalId, so
  // distinct records sharing a name (a file that breaks the unique-name rule) stay
  // distinct whichever list carries them, even when their values agree, and a record
  // both lists carry still merges once. A record read without a GlobalId falls back
  // to its name and every member (name and value).
  // Ordinary sets of one name keep merging their properties.
  const keyOf = (p: DisplayPropertySet): string => !p.predefined
    ? `o\0${p.name}`
    : p.globalId
      ? `i\0${p.name}\0${p.globalId}`
      : `p\0${p.name}\0${JSON.stringify(p.properties.map(q => [q.name, String(q.value)]))}`;
  const psetMap = new Map(merged.map((pset) => [keyOf(pset), pset] as const));

  for (const incomingPset of incoming) {
    const key = keyOf(incomingPset);
    const existing = psetMap.get(key);
    if (!existing) {
      const copy = { ...incomingPset, properties: [...incomingPset.properties] };
      merged.push(copy);
      psetMap.set(key, copy);
      continue;
    }

    const existingPropMap = new Set(existing.properties.map(prop => prop.name));
    for (const prop of incomingPset.properties) {
      if (!existingPropMap.has(prop.name)) {
        existing.properties.push(prop);
      }
    }
  }

  return merged;
}
