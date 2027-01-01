/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { notBuilt } from '../errors.js';
import type { Problem } from '../types/model.js';
import type { Alignment } from './alignment.js';
import type { OpenedFile } from './opened-file.js';

/**
 * How `other` lies over `base`, for compare(), clash(), viewer.compare() and alignTo: by their map positions, with turning
 * and scale. If that isn't possible, both keep their own project coordinates and `problems` says `not-aligned`.
 * `alignment.toShared` turns a point of `other` into one of `base`; what open({ alignTo }) already did is taken into account.
 */
export async function placeOver(other: OpenedFile, base: OpenedFile): Promise<{ alignment: Alignment; problems: readonly Problem[] }> {
  void other; void base;
  return notBuilt('placeOver');
}
