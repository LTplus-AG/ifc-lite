/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { readAttributes } from './placement-core.js';
import { refToken } from '../copy-frame.js';
import { sourceAssociationCandidates } from '../source-relationships.js';
import { refList } from '../style-entity-reader.js';

/** The slot of `RelatedObjects`, or of `RelatedBuildings`: the spaces and storeys that a system serves. */
const LISTS = { IFCRELASSIGNSTOGROUP: 4, IFCRELASSIGNSTOGROUPBYFACTOR: 4, IFCRELSERVICESBUILDINGS: 5 } as const;

/**
 * Put the pieces cut from `sourceId` in its zones, systems and other groups, and let the systems that serve it serve
 * them too. Each piece keeps the factor of an `IfcRelAssignsToGroupByFactor`: it weighs every member on its own.
 *
 * This is for a split, where the pieces together are what the source was. A copy is a further object, and whether it
 * belongs to the same groups is not decided here.
 */
export function joinSplitMemberships(dataStore: IfcDataStore, editor: StoreEditor, sourceId: number, pieces: readonly number[]): void {
  const view = editor.getMutationView();
  for (const { expressId, type } of [...sourceAssociationCandidates(dataStore, view, sourceId, Object.keys(LISTS))]) {
    const slot = LISTS[type.toUpperCase() as keyof typeof LISTS];
    const members = refList(readAttributes(dataStore, view, editor, expressId)?.[slot]);
    if (!members.includes(sourceId)) continue;
    const joining = pieces.filter(id => !members.includes(id));
    if (joining.length > 0) editor.setPositionalAttribute(expressId, slot, [...members, ...joining].map(refToken));
  }
}
