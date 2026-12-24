/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A point given on models as they were drawn at one moment, taken along to a later one (#14787).
 *
 * A turn of a reopened model waits until its shapes are read. Meanwhile the model can get another place: it joins
 * the frame of a model that was added, gets its saved place, or is moved. The pivot was read off the model, so it has
 * to go with it, or the model turns about a place that can be kilometres away. The workspace frame key does not tell:
 * it names the frame of a newly added model before the others are brought onto it.
 */

import type { CoordinateInfo } from '@ifc-lite/geometry';
import { rtcRebaseDeltaYup } from '@ifc-lite/geometry/rtc-rebase';
import type { ViewerState } from '@/store';
import { displayedTranslation } from './state.js';
import { addTranslation, fromRenderTranslation, subtractTranslation, ZERO_TRANSLATION, type Translation } from './translation.js';

type DrawnState = Pick<ViewerState, 'models' | 'modelPlacement'>;
/** Per model the frame it was drawn in and how far it was moved in it, a pending move included. */
export type DrawnModels = ReadonlyMap<string, { frame: CoordinateInfo | undefined; translation: Translation }>;

const ORIGIN = { x: 0, y: 0, z: 0 };
/** Two models moved by the same command differ by rounding alone, far below what can be drawn. */
const SAME_PLACE = 1e-6;

export function drawnModels(state: DrawnState, ids: Iterable<string>): DrawnModels {
  return new Map([...ids].map((id) => [id, {
    frame: state.models.get(id)?.geometryResult?.coordinateInfo, translation: displayedTranslation(state.modelPlacement, id),
  }]));
}

/** How far a point on a model moves in the workspace when the model goes from one render frame to another. */
export function frameMove(from: CoordinateInfo | null | undefined, to: CoordinateInfo | null | undefined): Translation {
  return subtractTranslation(ZERO_TRANSLATION, fromRenderTranslation(rtcRebaseDeltaYup(from?.wasmRtcOffset, to?.wasmRtcOffset ?? ORIGIN)));
}

/** Where `point`, given on all these models as they were `drawn`, is in `state`. Null when they no longer moved together. */
export function pointSince(point: Translation, drawn: DrawnModels, state: DrawnState): Translation | null {
  let moved: Translation | undefined;
  for (const [id, now] of drawnModels(state, drawn.keys())) {
    const before = drawn.get(id);
    if (!before) return null;
    const own = addTranslation(subtractTranslation(now.translation, before.translation), frameMove(before.frame, now.frame));
    if (moved?.some((value, axis) => Math.abs(value - own[axis]) > SAME_PLACE)) return null;
    moved ??= own;
  }
  return moved ? addTranslation(point, moved) : point;
}
