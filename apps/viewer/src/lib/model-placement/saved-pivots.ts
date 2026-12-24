/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The pivot of a saved heading, taken into the frame its model really stands in and back (#14787).
 *
 * What is saved for a workspace frame holds its pivots in that frame. Adding a model can change the workspace frame at
 * once, while the models that were open already are moved onto it only later, a reopened one after its shapes are read.
 * Until then such a model stands in its own frame: a pivot taken as it was saved would turn it about a point far away,
 * and the move onto the shared frame, which takes every pivot along (`rebasePlacementPivots`), would shift it twice.
 */

import type { CoordinateInfo } from '@ifc-lite/geometry';
import { modelsToConverge } from '@/hooks/ingest/federationRtcRebase';
import type { ViewerState } from '@/store';
import { frameMove } from './drawn-models';
import { placementFrameCoordinateInfo } from './persistence';
import type { ModelPlacement } from './state';
import { addTranslation, equalTranslation, ZERO_TRANSLATION } from './translation';

type Frame = CoordinateInfo | null | undefined;

/** `placement`, saved or asked for in one render frame, in another one. A translation is the same in both. */
export function placementInFrame(placement: ModelPlacement, from: Frame, to: Frame): ModelPlacement {
  const { angle, pivot } = placement.rotation, move = frameMove(from, to);
  if (angle === 0 || equalTranslation(move, ZERO_TRANSLATION)) return placement;
  return { ...placement, rotation: { angle, pivot: addTranslation(pivot, move) } };
}

/** `placements` of the current workspace frame, for the models as they stand now, or the other way round. */
export function placementsInFrame(placements: ReadonlyMap<string, ModelPlacement>, state: ViewerState, to: 'model' | 'workspace'): Map<string, ModelPlacement> {
  const workspace = placementFrameCoordinateInfo(state);
  let waiting: Set<string> | undefined;
  return new Map([...placements].map(([id, placement]) => {
    const own = state.models.get(id)?.geometryResult?.coordinateInfo;
    const changed = to === 'model' ? placementInFrame(placement, workspace, own) : placementInFrame(placement, own, workspace);
    if (changed === placement) return [id, placement];
    // One that is never moved, such as a scan, keeps its pivots in its own frame, saved ones too.
    waiting ??= new Set(modelsToConverge().map((model) => model.id));
    return [id, waiting.has(id) ? changed : placement];
  }));
}
