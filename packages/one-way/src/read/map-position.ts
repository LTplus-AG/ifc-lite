/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { OpenedFile } from '../core/opened-file.js';
import { notBuilt } from '../errors.js';
import type { Model } from '../types/model.js';

export async function mapPosition(file: OpenedFile, ...args: Parameters<Model['mapPosition']>): ReturnType<Model['mapPosition']> {
  void file; void args;
  return notBuilt('mapPosition');
}
