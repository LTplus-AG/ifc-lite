/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The turn the renderer has applied to a model's repeated (GPU-instanced) shapes. It is the declared heading, except
 * while the models are aligned again: `withModelRotationsUnbaked` takes every turn out until that is over. If memory
 * runs out then, they stay out until the next change that puts them back (#14787).
 */

import type { ModelRotation } from './rotation';
import { ZERO_ROTATION } from './rotation';
import { placementFor, type PlacementState } from './state';

let takenOut = false;

export const instanceTurnsTakenOut = (): boolean => takenOut;
/** Only for what takes the renderer's turns out or puts them all back (`useModelRotationSync.ts`). */
export function setInstanceTurnsTakenOut(value: boolean): void { takenOut = value; }

export function drawnInstanceRotation(placements: PlacementState, modelId: string): ModelRotation {
  return takenOut ? ZERO_ROTATION : placementFor(placements, modelId).rotation;
}
