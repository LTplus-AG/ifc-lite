/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { exactTypeName, expandTypeNamesToDescendants, isSpatialStructureTypeName } from '@ifc-lite/data';
import { getCanonicalEntityName, getSchemaRegistryForVersion, isKnownType, normalizeIfcTypeName } from '@ifc-lite/parser';
import { IfcError } from '../errors.js';
import { treeOf, type Tree } from './tree.js';
import type { Problem } from '../types/model.js';
import type { Key } from './ids.js';
import type { State } from './opened-file.js';

export interface Chosen {
  keys: ReadonlySet<Key>;
  /** For example a class that the schema of this file doesn't have. */
  problems: readonly Problem[];
}

const indexes = new WeakMap<State, Map<string, Key[]>>();

function byClass(state: State): Map<string, Key[]> {
  let index = indexes.get(state);
  if (index) return index;
  index = new Map();
  const { entities } = state.store;
  // @raw-entity-enumeration-ok the state already includes all edits
  for (let row = 0; row < entities.count; row++) {
    const key = entities.expressId[row];
    if (state.ids.id(key) === undefined) continue;
    const name = exactTypeName(entities, key).toUpperCase();
    const bucket = index.get(name);
    if (bucket) bucket.push(key);
    else index.set(name, [key]);
  }
  indexes.set(state, index);
  return index;
}

/** Just the rows of list(), before adding the pieces of each whole. */
export function classMembers(state: State, name: string): Chosen {
  if (!isKnownType(name) || normalizeIfcTypeName(name) !== name) {
    throw new IfcError('unknown-name', `Unknown IFC class "${name}".`);
  }
  const { schemaVersion } = state.store;
  const types = expandTypeNamesToDescendants([name], schemaVersion);
  const keys = new Set<Key>();
  const problems: Problem[] = [];
  if (schemaVersion !== 'IFC5') {
    const schema = getSchemaRegistryForVersion(schemaVersion);
    if (!getCanonicalEntityName(schema, name)) {
      // A rename is the only descendant relation that holds in both directions.
      const same = types.find((type) => getCanonicalEntityName(schema, type)
        && expandTypeNamesToDescendants([type], schemaVersion).includes(name.toUpperCase()));
      const old = same ? getCanonicalEntityName(schema, same) : undefined;
      const hint = old ? ` This schema calls it ${old}.` : '';
      problems.push({ code: 'unknown-name', ids: [], message: `${schemaVersion} has no ${name}.${hint}` });
      return { keys, problems };
    }
  }
  const index = byClass(state);
  for (const type of types) for (const key of index.get(type) ?? []) keys.add(key);
  return { keys, problems };
}

/** The other elements selected by one id. Also used by synchronous viewer styles. */
export function membersOf(state: State, tree: Tree, key: Key): readonly Key[] {
  return isSpatialStructureTypeName(state.store.entities.getTypeName(key)) ? tree.within(key) : tree.pieces(key);
}

/**
 * What `what` stands for, the same in shapes(), measure(), write(), clash() and style(): a class with its subclasses, an
 * element with all its pieces, a storey, room or building with everything in it. An empty list gives nothing.
 * An id this model doesn't have, or a class that no IFC version has, is an IfcError.
 */
export async function choose(state: State, what: string | readonly string[]): Promise<Chosen> {
  const keys = new Set<Key>();
  const problems: Problem[] = [];
  const names = new Set(typeof what === 'string' ? [what] : what);
  if (names.size === 0) return { keys, problems };
  const tree = await treeOf(state);
  const { ids, store } = state;
  const spatial = new Set<Key>();
  const add = (key: Key) => {
    if (keys.has(key)) return;
    keys.add(key);
    for (const piece of tree.pieces(key)) keys.add(piece);
  };
  for (const name of names) {
    const key = ids.key(name);
    if (key !== undefined) {
      keys.add(key);
      for (const child of membersOf(state, tree, key)) keys.add(child);
      continue;
    }
    if (!/^ifc/i.test(name)) throw new IfcError('not-found', `No element has the id "${name}".`);
    const members = classMembers(state, name);
    problems.push(...members.problems);
    for (const member of members.keys) {
      add(member);
      const type = store.entities.getTypeName(member);
      if (isSpatialStructureTypeName(type) && type !== 'IfcSpace' && !store.entities.hasGeometry(member)) spatial.add(member);
    }
  }
  const omitted = [...spatial].filter((key) => tree.within(key).some((child) => !keys.has(child)));
  if (omitted.length) {
    problems.push({
      code: 'unclear', ids: omitted.map((key) => ids.id(key)!),
      message: 'These containers have no shape of their own. Give their ids to include everything inside.',
    });
  }
  for (const problem of tree.problems) {
    if (problem.ids.some((id) => keys.has(ids.key(id)!))) problems.push(problem);
  }
  return { keys, problems };
}
