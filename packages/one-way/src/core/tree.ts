/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { notBuilt } from '../errors.js';
import type { Problem } from '../types/model.js';
import type { Key } from './ids.js';
import type { State } from './opened-file.js';

/** How the elements of a model belong together, by their number inside. Every answer covers all depths and names nothing twice. */
export interface Tree {
  /** All pieces a whole is put together from, without the whole. Empty = it isn't a whole. */
  pieces(key: Key): readonly Key[];
  /** The wholes an element belongs to, nearest first. */
  wholes(key: Key): readonly Key[];
  /** Everything that stands in a storey, room, building or site, with pieces and with what sits in its rooms. */
  within(key: Key): readonly Key[];
  /** What it sits in: an element, a room, a storey or a building. null = in nothing. */
  parent(key: Key): Key | null;
  /** The storey it stands in, also if only its whole or its room says so. */
  storey(key: Key): Key | null;
  /** For example a ring, where two elements contain each other. */
  readonly problems: readonly Problem[];
}

/** The same tree for everybody, built once for each state. */
export async function treeOf(state: State): Promise<Tree> {
  void state;
  return notBuilt('treeOf');
}
