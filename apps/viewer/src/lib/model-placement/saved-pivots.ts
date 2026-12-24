/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The pivot of a saved heading, taken into the frame its model really stands in and back (#14889).
 *
 * What is saved for a workspace frame holds its pivots in that frame. Adding a model can change the workspace frame at
 * once, while the models that were open already are moved onto it a moment later. Until then such a model stands in its
 * own frame: a pivot taken as it was saved would turn it about a point far away, and the move onto the shared frame,
 * which takes every pivot along (`rebasePlacementPivots`), would shift that point once more and save it.
 */

import type { CoordinateInfo } from '@ifc-lite/geometry';
import { rtcRebaseDeltaYup } from '@ifc-lite/geometry/rtc-rebase';
import { modelsToConverge } from '@/hooks/ingest/federationRtcRebase';
import type { FederatedModel, ViewerState } from '@/store';
import { placementFrameCoordinateInfo, restoreWorkspacePlacements } from './persistence';
import { rotateWorkspacePoint, ZERO_ROTATION } from './rotation';
import type { ModelPlacement } from './state';
import { addTranslation, equalTranslation, fromRenderTranslation, subtractTranslation, ZERO_TRANSLATION, type Translation } from './translation';

type Frame = CoordinateInfo | null | undefined;

/** How far a point on a model moves in the workspace when the model goes from one render frame to another. */
export function frameMove(from: Frame, to: Frame): Translation {
  return subtractTranslation(ZERO_TRANSLATION, fromRenderTranslation(rtcRebaseDeltaYup(from?.wasmRtcOffset, to?.wasmRtcOffset ?? { x: 0, y: 0, z: 0 })));
}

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

/** Metres around a model in which a point counts as given for it: the centre of a group it was turned with, a corner of its site. */
const BESIDE_MODEL = 1000;

/**
 * Whether a saved heading turns `model` about a point that earlier viewers had shifted (#14889): every time they opened
 * it before the model that gives the workspace its offset, they took the saved pivot along by that offset once more.
 *
 * Such a pivot lies whole multiples of the offset away from the model, on the side away from the model the offset
 * belongs to, and nowhere else. Taking them back must lead to the model itself, give or take {@link BESIDE_MODEL}. A
 * pivot given by hand is on the model, beside it, or on another open model, and those are in the other direction.
 * Offsets that are not much longer than the model are left alone, and so is a model that was moved back by hand since.
 */
function pivotWasShifted({ rotation, translation }: ModelPlacement, model: FederatedModel | undefined, workspace: Frame): boolean {
  const offset = workspace?.wasmRtcOffset, bounds = model?.geometryResult?.coordinateInfo?.shiftedBounds;
  if (rotation.angle === 0 || !offset || !bounds) return false;
  const min = fromRenderTranslation(bounds.min), max = fromRenderTranslation(bounds.max);
  const centre: Translation = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, 0];
  const near = Math.hypot(max[0] - min[0], max[1] - min[1]) / 2 + BESIDE_MODEL, length = Math.hypot(offset.x, offset.y);
  if (!(length > 4 * near)) return false;
  const x = centre[0] - rotation.pivot[0], y = centre[1] - rotation.pivot[1];
  const times = Math.round((x * offset.x + y * offset.y) / length ** 2);
  if (times < 1 || Math.hypot(x - times * offset.x, y - times * offset.y) > near) return false;
  const turned = rotateWorkspacePoint(centre, rotation);
  const drawnAway = Math.hypot(turned[0] - centre[0], turned[1] - centre[1]);
  return Math.hypot(turned[0] + translation[0] - centre[0], turned[1] + translation[1] - centre[1]) > drawnAway / 2;
}

/**
 * What is saved for the models that have no place yet, as they stand now. `unturned` are the ones whose heading was
 * saved about a shifted point: they keep the rest of their place and stand unturned, because the right point is lost.
 */
export function savedPlacements(storage: Pick<Storage, 'getItem'>, state: ViewerState): { placements: Map<string, ModelPlacement>; unturned: string[] } {
  const placements = placementsInFrame(restoreWorkspacePlacements(storage, state), state, 'model'), workspace = placementFrameCoordinateInfo(state);
  const unturned = [...placements].filter(([id, placement]) => pivotWasShifted(placement, state.models.get(id), workspace)).map(([id]) => id);
  for (const id of unturned) placements.set(id, { ...placements.get(id)!, rotation: ZERO_ROTATION });
  return { placements, unturned };
}
