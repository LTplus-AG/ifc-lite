/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { OpenedFile } from '../core/opened-file.js';
import { IfcError } from '../errors.js';
import type { Model } from '../types/model.js';
import { detailsOf } from './details.js';

export async function read(file: OpenedFile, id: string): ReturnType<Model['read']> {
  const state = await file.now();
  const key = state.ids.key(id);
  if (key === undefined) throw new IfcError('not-found', `No element has the id "${id}".`);
  return detailsOf(state, key);
}
