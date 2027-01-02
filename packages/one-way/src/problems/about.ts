/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Key } from '../core/ids.js';
import type { State } from '../core/opened-file.js';
import { notBuilt } from '../errors.js';
import type { Problem } from '../types/model.js';

/**
 * What a result made from `keys` lacks, for every call that gives `problems`. null = made from the whole model.
 * `shapes`: whether the result needs shapes, and in which detail; 'no' never makes them be computed.
 * A problem with only some of its ids in `keys` comes with those. One about the whole file always comes along.
 */
export async function problemsAbout(
  state: State, keys: ReadonlySet<Key> | null, needs: { shapes: 'no' | 'full' | 'quick'; signal: AbortSignal },
): Promise<readonly Problem[]> {
  void state; void keys; void needs;
  return notBuilt('problemsAbout');
}
