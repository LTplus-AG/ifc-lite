/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { generateIfcGuid } from '@ifc-lite/encoding';
import type { StoreEditor } from '@ifc-lite/mutations';
import { getSchemaRegistryForVersion, type IfcDataStore } from '@ifc-lite/parser';
import { readRelationAttributes } from './placement-core.js';
import type { AuthoringGuidOptions } from '../anchor.js';
import { refToken } from '../copy-frame.js';
import { conformsTo } from '../schema-attributes.js';
import { sourceAssociationCandidates } from '../source-relationships.js';
import { asRef, refList } from '../style-entity-reader.js';

/** The slot of `RelatedObjects`, of `RelatedBuildings` (the spaces and storeys that a system serves), and of `RelatedElements`. */
const LISTS = { IFCRELASSIGNSTOGROUP: 4, IFCRELASSIGNSTOGROUPBYFACTOR: 4, IFCRELSERVICESBUILDINGS: 5, IFCRELREFERENCEDINSPATIALSTRUCTURE: 4 } as const;
const STRUCTURE = 5;

export interface SplitMembershipOptions extends AuthoringGuidOptions {
  /** A column, beam or member was cut across its axis, so a piece need not reach a further storey that the source did. */
  readonly acrossAxis?: boolean;
}

/**
 * Put the pieces cut from `sourceId` in its zones, systems and other groups, and let the systems that serve it serve
 * them too. Each piece keeps the factor of an `IfcRelAssignsToGroupByFactor`: it weighs every member on its own.
 *
 * This is for a split, where the pieces together are what the source was. A copy is a further object, and whether it
 * belongs to the same groups is not decided here.
 *
 * What says where the source reaches stays with the source, because each piece reaches only a part of it and the file
 * does not say which: the elements that reach into a split room, its boundaries, and the rooms and parts of a facility
 * that a split element reaches into. A further storey does get the pieces of a cut in plan: each is as high as before.
 */
export function joinSplitMemberships(dataStore: IfcDataStore, editor: StoreEditor, sourceId: number, pieces: readonly number[], options: SplitMembershipOptions = {}): void {
  const view = editor.getMutationView();
  for (const { expressId, type } of [...sourceAssociationCandidates(dataStore, view, sourceId, Object.keys(LISTS))]) {
    const kind = type.toUpperCase() as keyof typeof LISTS, attrs = readRelationAttributes(dataStore, view, editor, expressId);
    const members = refList(attrs?.[LISTS[kind]]);
    const structure = kind === 'IFCRELREFERENCEDINSPATIALSTRUCTURE' ? asRef(attrs?.[STRUCTURE]) : null;
    if (structure === sourceId) {
      // IFC4X3 names the systems that serve a space this way. The relation has one space, so each piece needs its own.
      const systems = members.filter(id => conformsTo(getSchemaRegistryForVersion('IFC4X3'), editor.getEntityType(id) ?? '', 'IfcGroup'));
      const owner = asRef(attrs?.[1]);
      if (systems.length > 0) for (const piece of pieces) {
        editor.addEntity('IfcRelReferencedInSpatialStructure', [generateIfcGuid(options.guidRandom), owner === null ? null : refToken(owner), null, null, systems.map(refToken), refToken(piece)]);
      }
      continue;
    }
    if (!members.includes(sourceId)) continue;
    const place = structure === null ? undefined : editor.getEntityType(structure)?.toUpperCase();
    if (structure !== null && place !== 'IFCSPATIALZONE' && (options.acrossAxis || place !== 'IFCBUILDINGSTOREY')) continue;
    const joining = pieces.filter(id => !members.includes(id));
    if (joining.length > 0) editor.setPositionalAttribute(expressId, LISTS[kind], [...members, ...joining].map(refToken));
  }
}
