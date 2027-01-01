/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { notBuilt } from '../errors.js';
import type { MapPosition, Problem } from '../types/model.js';
import type { Alignment } from './alignment.js';
import type { OpenedFile } from './opened-file.js';

/** A map position with the two names that decide whether two of them can be put together. null = the file doesn't name one. */
export interface KnownPosition extends MapPosition { geodeticDatum: string | null; verticalDatum: string | null }

/** `alignment` turns the coordinates named first into the ones named second. */
export interface Placed { alignment: Alignment; problems: readonly Problem[] }

/**
 * From a model's own project coordinates into the shared ones of `base`, by both map positions with turning and scale. For
 * open({ alignTo }), where the model isn't put together yet: so it takes the position, not the model. null = the file doesn't say.
 * If it isn't possible, its own coordinates count as the shared ones and `problems` says `not-aligned`.
 */
export async function placeOwn(position: KnownPosition | null, base: OpenedFile): Promise<Placed> {
  void position; void base;
  return notBuilt('placeOwn');
}

/**
 * From the coordinates in which the parts of `other` come into those in which the parts of `base` come, for compare(), clash()
 * and viewer.compare(). Two models that are already aligned to each other stay where they are. Everything a caller gets back
 * is then turned into the own coordinates of its model with that model's `alignment`.
 */
export async function placeParts(other: OpenedFile, base: OpenedFile): Promise<Placed> {
  void other; void base;
  return notBuilt('placeParts');
}
