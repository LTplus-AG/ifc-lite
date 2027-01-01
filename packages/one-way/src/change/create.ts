/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { notBuilt } from '../errors.js';
import type { Model } from '../types/model.js';

export async function createModel(name: string): Promise<Model> {
  void name;
  return notBuilt('create');
}
