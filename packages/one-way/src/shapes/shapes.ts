/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isSpatialStructureTypeName } from '@ifc-lite/data';
import { choose, classMembers } from '../core/choose.js';
import type { Key } from '../core/ids.js';
import type { OpenedFile, State } from '../core/opened-file.js';
import { treeOf } from '../core/tree.js';
import type { Part, Problem } from '../types/model.js';

const said = new WeakMap<State, Set<string>>();

/** A stream has no `problems` of its own, so they go to those of the model. Each one once, however often somebody asks. */
function report(state: State, problem: Problem): void {
  const before = said.get(state) ?? new Set();
  said.set(state, before);
  const text = `${problem.code} ${problem.message} ${problem.ids.join(' ')}`;
  if (before.has(text)) return;
  before.add(text);
  state.reports.add(problem);
}

/** All types of a file that has no building, only a collection of types. null = it has one, or at least a room. */
export function onlyTypeKeys(state: State): ReadonlySet<Key> | null {
  for (const key of classMembers(state, 'IfcProduct').keys) {
    const name = state.store.entities.getTypeName(key);
    if (name === 'IfcSpace' || !isSpatialStructureTypeName(name)) return null;
  }
  return classMembers(state, 'IfcTypeProduct').keys;
}

/** Nothing came without an argument. If that's because the file is only a collection of types, say how to see them. */
async function onlyTypes(state: State, signal: AbortSignal): Promise<Problem | null> {
  const keys = onlyTypeKeys(state);
  if (!keys) return null;
  for await (const part of state.shapes.parts(keys, { detail: 'full', signal })) {
    void part;
    return { code: 'unclear', ids: [], message: "This file has only types, no building. Ask for 'IfcTypeProduct' to see them." };
  }
  return null;
}

export async function* shapes(file: OpenedFile, what?: string | readonly string[]): AsyncGenerator<Part, void, undefined> {
  const state = await file.now();
  const { ids } = state;
  let keys: ReadonlySet<Key> | null = null;
  if (what !== undefined) {
    const chosen = await choose(state, what);
    for (const problem of chosen.problems) report(state, problem);
    keys = chosen.keys;
  }
  const tree = await treeOf(state);
  let any = false;
  for await (const { key, ...part } of state.shapes.parts(keys, { detail: 'full', signal: file.ended })) {
    any = true;
    const id = ids.id(key);
    if (id === undefined) {
      report(state, { code: 'not-read', ids: [], message: `Record #${key} has a shape, but couldn't be read as an element. Its shape is left out.` });
      continue;
    }
    const record = ids.record(key);
    yield { id, partOf: tree.wholes(key).map((whole) => ids.id(whole)!), ...part, ...(record === null ? {} : { record }) };
  }
  if (any || what !== undefined) return;
  const problem = await onlyTypes(state, file.ended);
  if (problem) report(state, problem);
}
