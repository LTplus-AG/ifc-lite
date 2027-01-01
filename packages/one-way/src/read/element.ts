/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Key } from '../core/ids.js';
import type { State } from '../core/opened-file.js';
import { notBuilt } from '../errors.js';
import type { Element } from '../types/model.js';

/** One element as list() gives it, without values: for a click, a difference, a name in a message. Quick, also in a large model. */
export async function elementOf(state: State, key: Key): Promise<Element> {
  void state; void key;
  return notBuilt('elementOf');
}
