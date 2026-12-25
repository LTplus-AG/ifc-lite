/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView, Mutation } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { resolve as translate } from '@/i18n/registry';
import { editedAttribute } from './sent-edits.js';

/** A message has room for a few names; the count tells the rest. */
const NAMED = 5;

/** An edit as its author knows it: the element's name, and what was changed on it. */
export function describeEdit(mutation: Mutation, view: MutablePropertyView, store: IfcDataStore): string {
  const { entityId, psetName, propName, entityType } = mutation;
  const type = view.getNewEntityType(entityId) ?? store.entities.getTypeName(entityId);
  const what = psetName ? [psetName, propName].filter(Boolean).join('.') : editedAttribute(mutation, view, store) ?? entityType;
  const name = store.entities.getName(entityId) || type;
  return what ? `${name} (${what})` : name;
}

export function droppedEditsNotice(edits: readonly string[]): string {
  const names = edits.slice(0, NAMED).join(', ') + (edits.length > NAMED ? ', …' : '');
  return translate('notices.collab.editsDropped', { count: edits.length, edits: names });
}
