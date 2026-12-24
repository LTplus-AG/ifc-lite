/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Exploded lift an asynchronous upload captured (#10264): released geometry
 * replayed from the backing must arrive at the same level as a resident upload
 * would (`placeNewMeshesAtCurrentLevel`). The applied offsets live in Maps that
 * may be mutated in place, so the fence compares the recomputed lift entry by
 * entry, never the Map identity.
 */

import type { FederatedModel } from '@/store/types';
import type { AppliedEntityLevelOffsets } from '@/store/slices/levelDisplaySlice';
import { currentLevelYForModels, sceneLevelY, type SceneLevelState } from './level-arrival.js';

interface LevelState { models: ReadonlyMap<string, FederatedModel>; appliedEntityLevelOffsets: AppliedEntityLevelOffsets }
const appliedLevelY = (state: LevelState) => currentLevelYForModels(state.models, state.appliedEntityLevelOffsets);

export interface CapturedLevelLift<S = LevelState> {
  /** The lift captured now: per global id, the Y offset to apply at arrival. */
  readonly lift: ReadonlyMap<number, number>;
  /** Whether `state` still lifts exactly as captured. */
  current(state: S): boolean;
}

/** The lifts the scene holds now, below those applied while moves wait: for shapes that those moves will still reach. */
export const captureSceneLift = (state: SceneLevelState): CapturedLevelLift<SceneLevelState> => capture(state, sceneLevelY);
/** The applied lifts: for shapes that no waiting move reaches. */
export const captureLevelLift = (state: LevelState): CapturedLevelLift => capture(state, appliedLevelY);

function capture<S>(state: S, read: (state: S) => ReadonlyMap<number, number>): CapturedLevelLift<S> {
  const lift = read(state);
  const entries = [...lift];
  return {
    lift,
    current(now) {
      const live = read(now);
      return live.size === entries.length && entries.every(([id, y]) => live.get(id) === y);
    },
  };
}
