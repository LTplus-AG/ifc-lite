/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { notBuilt } from '../errors.js';
import type { Problem } from '../types/model.js';
import type { Key } from './ids.js';
import type { State } from './opened-file.js';

export interface Chosen {
  keys: ReadonlySet<Key>;
  /** For example a class that the schema of this file doesn't have. */
  problems: readonly Problem[];
}

/**
 * What `what` stands for, the same in shapes(), measure(), write(), clash() and style(): a class with its subclasses, an
 * element with all its pieces, a storey, room or building with everything in it. An empty list gives nothing.
 * An id this model doesn't have, or a class that no IFC version has, is an IfcError.
 */
export async function choose(state: State, what: string | readonly string[]): Promise<Chosen> {
  void state; void what;
  return notBuilt('choose');
}
