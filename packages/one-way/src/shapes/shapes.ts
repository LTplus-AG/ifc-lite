/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { choose } from '../core/choose.js';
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
  for await (const { key, ...part } of state.shapes.parts(keys, { detail: 'full', signal: file.ended })) {
    const id = ids.id(key);
    if (id === undefined) {
      report(state, { code: 'not-read', ids: [], message: `Record #${key} has a shape, but couldn't be read as an element. Its shape is left out.` });
      continue;
    }
    const record = ids.record(key);
    yield { id, partOf: tree.wholes(key).map((whole) => ids.id(whole)!), ...part, ...(record === null ? {} : { record }) };
  }
}
