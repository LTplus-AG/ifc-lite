/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extractAllMaterialsOnDemand, extractClassificationsOnDemand, extractRelationshipsOnDemand } from '@ifc-lite/parser';
import type { Key } from '../core/ids.js';
import type { State } from '../core/opened-file.js';
import type { Details } from '../types/model.js';
import { attributesOf } from './attributes.js';
import { elementOf } from './element.js';
import { setReader } from './sets.js';

/** Everything about one element in one state. The own sets precede those of its type. */
export async function detailsOf(state: State, key: Key): Promise<Details> {
  const { ids, store } = state;
  const element = await elementOf(state, key);
  const { sets, unread } = setReader(state)(key);
  const attributes = attributesOf(state, key, element, unread);
  const materials: Details['materials'] = [];
  for (const material of extractAllMaterialsOnDemand(store, key)) {
    if (material.unresolved) unread.add('IfcRelAssociatesMaterial');
    for (const item of material.layers ?? material.profiles ?? material.constituents ?? material.materials ?? [material]) {
      const name = ('materialName' in item && item.materialName) || item.name;
      if (name) materials.push({ name, thickness: 'thickness' in item ? item.thickness ?? null : null });
      else unread.add('IfcRelAssociatesMaterial');
    }
  }
  const classifications = extractClassificationsOnDemand(store, key).map((entry) => {
    if (entry.unresolved) unread.add('IfcRelAssociatesClassification');
    return { system: entry.system ?? '', code: entry.identification ?? '', name: entry.name ?? null };
  });
  const groups = new Map<string, Set<string>>();
  for (const edge of extractRelationshipsOnDemand(store, key).relations ?? []) {
    const id = ids.id(edge.entity.id);
    if (id === undefined) continue;
    const relation = edge.relationshipType;
    if (!groups.has(relation)) groups.set(relation, new Set());
    groups.get(relation)!.add(id);
  }
  const links = [...groups].map(([relation, linked]) => ({ relation, ids: [...linked] }));
  return { ...element, record: ids.record(key), attributes, sets, materials, classifications, links, unread: [...unread] };
}
