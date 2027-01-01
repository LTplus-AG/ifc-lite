/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Key } from '../core/ids.js';
import type { State } from '../core/opened-file.js';
import { notBuilt } from '../errors.js';
import type { Details } from '../types/model.js';

/**
 * Everything about one element in one state, as read() gives it. `unread` names, as 'Set.Name', what stands in the file but
 * couldn't be read: it is null in `sets`, and an edit may not write over it. The own sets come before those of the type.
 */
export async function detailsOf(state: State, key: Key): Promise<Details> {
  void state; void key;
  return notBuilt('detailsOf');
}
