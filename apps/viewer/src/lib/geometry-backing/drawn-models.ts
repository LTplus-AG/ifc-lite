/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Models as they were when a file of them was started, so that a file which takes a while (a view PDF, the pictures of
 * an IDS export) is refused rather than made of two states (#14770, #14845).
 */

import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { placementSnapshot, placementSnapshotIsCurrent } from '@/lib/model-placement/placement-snapshot';
import { captureLevelLift, type CapturedLevelLift } from '@/lib/level-lift-fence';
import type { ViewerState } from '@/store';
import { ModelShapesChangedError, shapeEdits, shapesEditedSince, type ShapeEdits } from './stored-flat-meshes';

/**
 * `frame` is a new object after every rewrite of the meshes in place (a turn, a move to a shared frame, a re-alignment).
 * A model can be drawn without `geometryResult`; its place, storeys and edits are then what is compared.
 */
export interface DrawnModel {
  id: string; name: string; meshes?: readonly MeshData[]; count?: number; frame?: CoordinateInfo;
  place: ReturnType<typeof placementSnapshot>; edits: ShapeEdits;
  /** Exploded storeys move the shapes where they are and change none of the above. */
  lift: CapturedLevelLift;
  /** Whether a move or a turn had yet to reach the shapes, which it does in the next render. */
  moving: boolean;
}

/** The storeys of one model. */
const levelsOf = (state: ViewerState, id: string) => ({
  models: new Map([...state.models].filter(([modelId]) => modelId === id)), appliedEntityLevelOffsets: state.appliedEntityLevelOffsets });

/** A move or a turn is recorded as an edit at once, and rewrites the shapes in place later. */
function isMoving(state: ViewerState, id: string): boolean {
  for (const pending of [state.pendingMeshTranslations, state.pendingMeshRotations]) {
    for (const entity of pending?.keys() ?? []) if (state.resolveGlobalIdInModel(id, entity)) return true;
  }
  return false;
}

export function drawnModels(state: ViewerState, ids: Iterable<string>): DrawnModel[] {
  return [...ids].flatMap((id) => {
    const model = state.models.get(id), geometry = model?.geometryResult;
    return model ? [{ id, name: model.name, meshes: geometry?.meshes, count: geometry?.meshes.length, frame: geometry?.coordinateInfo,
      place: placementSnapshot(state, [id], false), edits: shapeEdits(state, id),
      lift: captureLevelLift(levelsOf(state, id)), moving: isMoving(state, id) }] : [];
  });
}

/**
 * Refuse when one of the models was closed, loaded again, turned, moved, exploded or edited in a way that can change a shape since.
 * Property edits, which arrive all the time in a shared session, do not count. Each model by its own state:
 * `geometryContentVersion` also counts the changes of models that are not in `drawn`.
 */
export function assertDrawnModelsCurrent(drawn: readonly DrawnModel[], state: ViewerState): void {
  for (const model of drawn) {
    const { id, meshes, count, frame, place, edits, lift, moving } = model, now = state.models.get(id)?.geometryResult;
    if (now?.meshes !== meshes || now?.meshes.length !== count || now?.coordinateInfo !== frame || shapesEditedSince(edits, state, id)
      || !placementSnapshotIsCurrent(place, state) || !lift.current(levelsOf(state, id)) || isMoving(state, id) !== moving) throw new ModelShapesChangedError(model);
  }
}
