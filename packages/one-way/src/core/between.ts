/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { positionOf } from '../read/map-position.js';
import type { MapPosition, Problem } from '../types/model.js';
import { makeAlignment, notMoved, oneAfterTheOther, theOtherWay, type Alignment } from './alignment.js';
import type { OpenedFile } from './opened-file.js';

/** A map position with the two names that decide whether two of them can be put together. null = the file doesn't name one. */
export interface KnownPosition extends MapPosition { geodeticDatum: string | null; verticalDatum: string | null }

/** `alignment` turns the coordinates named first into the ones named second. */
export interface Placed { alignment: Alignment; problems: readonly Problem[] }

function failed(message: string): Placed {
  return { alignment: notMoved, problems: [{ code: 'not-aligned', ids: [], message }] };
}

function place(source: KnownPosition | null, target: KnownPosition | null, base: Alignment): Placed {
  if (!source?.system || !target?.system) return failed('A model lacks a usable map position or coordinate system.');
  if (source.system !== target.system || (source.geodeticDatum && target.geodeticDatum && source.geodeticDatum !== target.geodeticDatum)) {
    return failed('The models use different map systems.');
  }
  const problems: Problem[] = [];
  if (source.verticalDatum !== target.verticalDatum) {
    if (source.verticalDatum && target.verticalDatum) return failed('The models use different height references.');
    problems.push({ code: 'unclear', ids: [], message: 'Only one model names a height reference. The heights may count from different zeros.' });
  }
  // Subtract the large offsets first, so a small displacement is never added to a map coordinate.
  const move = { x: source.east - target.east, y: source.north - target.north, height: source.height - target.height };
  try {
    const first = makeAlignment({ move, rotation: source.rotation, scale: source.scale });
    const second = makeAlignment({ move: { x: 0, y: 0, height: 0 }, rotation: target.rotation, scale: target.scale });
    return { alignment: oneAfterTheOther(oneAfterTheOther(first, theOtherWay(second)), base), problems };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return failed('The scale or position cannot be used in both directions.');
  }
}

/**
 * From a model's own project coordinates into the shared ones of `base`, by both map positions with turning and scale. For
 * open({ alignTo }), where the model isn't put together yet: so it takes the position, not the model. null = the file doesn't say.
 * If it isn't possible, its own coordinates count as the shared ones and `problems` says `not-aligned`.
 */
export async function placeOwn(position: KnownPosition | null, base: OpenedFile): Promise<Placed> {
  const [target, alignment] = await Promise.all([base.now(), base.alignment]);
  return place(position, positionOf(target), alignment);
}

/**
 * From the coordinates in which the parts of `other` come into those in which the parts of `base` come, for compare(), clash()
 * and viewer.compare(). Two models that are already aligned to each other stay where they are. Everything a caller gets back
 * is then turned into the own coordinates of its model with that model's `alignment`.
 */
export async function placeParts(other: OpenedFile, base: OpenedFile): Promise<Placed> {
  if (other === base) return { alignment: notMoved, problems: [] };
  const [from, to, earlier, later] = await Promise.all([other.now(), base.now(), other.alignment, base.alignment]);
  const placed = place(positionOf(from), positionOf(to), later);
  if (placed.problems.some((problem) => problem.code === 'not-aligned')) return placed;
  const alignment = oneAfterTheOther(theOtherWay(earlier), placed.alignment);
  const same = alignment.affine.move.every((n) => Math.abs(n) < 1e-10)
    && alignment.affine.matrix.every((n, i) => Math.abs(n - notMoved.affine.matrix[i]) < 1e-12);
  return { alignment: same ? notMoved : alignment, problems: placed.problems };
}
