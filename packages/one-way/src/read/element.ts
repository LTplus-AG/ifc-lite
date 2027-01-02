/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { exactTypeName, RelationshipType } from '@ifc-lite/data';
import { normalizeIfcTypeName } from '@ifc-lite/parser';
import type { Key } from '../core/ids.js';
import type { State } from '../core/opened-file.js';
import { treeOf, type Tree } from '../core/tree.js';
import { IfcError } from '../errors.js';
import type { Element } from '../types/model.js';
import { storeyOf } from './storeys.js';

export function typeKey(state: State, key: Key): Key | undefined {
  return state.store.relationships.getRelated(key, RelationshipType.DefinesByType, 'inverse')[0];
}

/** Synchronous inner loop for list(), with the same tree for every row. */
export function elementRow(state: State, tree: Tree, key: Key): Element {
  const { ids, store } = state;
  const id = ids.id(key);
  if (id === undefined) throw new IfcError('not-found', `No element has key #${key}.`);
  const name = (k: Key) => store.entities.getName(k).trim() || null;
  const type = typeKey(state, key);
  const typeId = type === undefined ? undefined : ids.id(type);
  const parent = tree.parent(key);
  const floor = tree.storey(key);
  return {
    id, ifcClass: normalizeIfcTypeName(exactTypeName(store.entities, key)), name: name(key),
    type: typeId !== undefined ? { id: typeId, name: name(type!) } : null,
    parent: parent === null ? null : ids.id(parent) ?? null,
    storey: floor === null ? null : storeyOf(state, tree, floor),
    values: {}, unread: [],
  };
}

/** One element as list() gives it, without values: for a click, a difference, a name in a message. */
export async function elementOf(state: State, key: Key): Promise<Element> {
  return elementRow(state, await treeOf(state), key);
}
