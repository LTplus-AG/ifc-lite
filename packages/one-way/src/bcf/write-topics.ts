/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { notBuilt } from '../errors.js';
import type { Topic } from '../types/bcf.js';

export async function writeTopics(topics: readonly Topic[]): Promise<Blob> {
  void topics;
  return notBuilt('writeBcf');
}
