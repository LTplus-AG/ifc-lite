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
};

export function mergePropertySetLists(base: DisplayPropertySet[], incoming: DisplayPropertySet[]): DisplayPropertySet[] {
  const merged = base.map(pset => ({ ...pset, properties: [...pset.properties] }));
  // A predefined set and an ordinary one of the same name are two instances:
  // merging them would lock the ordinary properties or unlock the predefined ones.
  // Two predefined records sharing a name (a file that breaks the unique-name rule)
  // are told apart by their position among that name's predefined records in their
  // own list, so a record present in both lists still pairs with its counterpart.
  // Ordinary sets of one name keep merging.
  const keysOf = (list: DisplayPropertySet[]): string[] => {
    const seen = new Map<string, number>();
    return list.map(pset => {
      if (!pset.predefined) return `ordinary\0${pset.name}`;
      const ordinal = seen.get(pset.name) ?? 0;
      seen.set(pset.name, ordinal + 1);
      return `predefined\0${pset.name}\0${ordinal}`;
    });
  };
  const baseKeys = keysOf(base);
  const psetMap = new Map(merged.map((pset, i) => [baseKeys[i], pset] as const));
  const incomingKeys = keysOf(incoming);

  incoming.forEach((incomingPset, i) => {
    const key = incomingKeys[i];
    const existing = psetMap.get(key);
    if (!existing) {
      const copy = { ...incomingPset, properties: [...incomingPset.properties] };
      merged.push(copy);
      psetMap.set(key, copy);
      return;
    }

    const existingPropMap = new Set(existing.properties.map(prop => prop.name));
    for (const prop of incomingPset.properties) {
      if (!existingPropMap.has(prop.name)) {
        existing.properties.push(prop);
      }
    }
  });

  return merged;
}
