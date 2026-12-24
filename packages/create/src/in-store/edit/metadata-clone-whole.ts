/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { effectiveStoreyResolver, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { effectiveSpatialContext } from './effective-storey.js';
import { readRelationAttributes } from './placement-core.js';
import { refToken } from '../copy-frame.js';
import { sourceAssociationCandidates } from '../source-relationships.js';
import { asRef, refList } from '../style-entity-reader.js';

/** `IfcRelAggregates.RelatingObject` and `RelatedObjects`. */
const RELATING_OBJECT = 4, RELATED_OBJECTS = 5;

/**
 * An object is a part in at most one IfcRelAggregates
 * (`IfcObjectDefinition.Decomposes SET [0:1]`), and a builder may already have
 * written the new piece's: `addSpaceToStore` aggregates a room under its storey
 * (#14636). Such a piece keeps that relation and never joins the source's too.
 * When the source is a part of something else, such as a space that groups
 * rooms, the piece's own relation is pointed at that whole, provided the whole
 * is on the storey the piece was built on.
 *
 * `none`: the piece is no part yet, so it may join the source's relation.
 */
export function settleOwnWhole(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  editor: StoreEditor,
  target: number,
  sourceWhole: number | null,
): 'none' | 'kept' | 'moved' {
  for (const { expressId: relId } of sourceAssociationCandidates(dataStore, view, target, ['IFCRELAGGREGATES'])) {
    const attrs = readRelationAttributes(dataStore, view, editor, relId);
    const parts = refList(attrs?.[RELATED_OBJECTS]);
    if (!attrs || !parts.includes(target)) continue;
    // A relation with other parts is not the piece's alone to move.
    if (sourceWhole === null || asRef(attrs[RELATING_OBJECT]) === sourceWhole || parts.length > 1) return 'kept';
    const storeyOf = effectiveStoreyResolver(dataStore, effectiveSpatialContext(dataStore, view));
    const storey = storeyOf(target);
    if (sourceWhole !== storey && storeyOf(sourceWhole) !== storey) return 'kept';
    editor.setPositionalAttribute(relId, RELATING_OBJECT, refToken(sourceWhole));
    return 'moved';
  }
  return 'none';
}
