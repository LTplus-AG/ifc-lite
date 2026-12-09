/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { photorealRenderSettings, type PhotorealSettings } from './photoreal-settings.js';

/**
 * The trace settings a new revision applies outside `engine.update()`: quality
 * lives on the render loop, so an unchanged commit cannot tell that it changed.
 * Grading is left out because presenting the kept image applies it.
 */
export function photorealLoopSettingsKey(settings: PhotorealSettings): string {
  return JSON.stringify(photorealRenderSettings(settings));
}

export interface PhotorealRunChange {
  /** `engine.update()` committed new inputs; MuTracer restarts on its own. */
  committed: boolean;
  /** `PhotorealEnvironment.apply()` changed something traced. */
  environmentChanged: boolean;
  resized: boolean;
  /** The loop settings key matches the previous revision's. */
  sameLoopSettings: boolean;
  /** The previous revision finished, so its image is on the canvas. */
  finished: boolean;
}

/**
 * What a new revision does with the image on the canvas: `restart` the loop
 * when the environment, loop settings or the size changed outside a commit,
 * `keep` a finished image when nothing traced changed (#12609), otherwise
 * `trace` on: after a commit MuTracer restarts itself, and an unfinished image
 * whose inputs did not change keeps its samples.
 */
export function photorealRunOutcome(change: PhotorealRunChange): 'trace' | 'restart' | 'keep' {
  if (change.committed) return 'trace';
  if (change.environmentChanged || change.resized || !change.sameLoopSettings) return 'restart';
  return change.finished ? 'keep' : 'trace';
}
