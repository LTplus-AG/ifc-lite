/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What one frame shows: the composer says it, the pipeline draws it. */
import type { Texture } from 'three';
import type { Mode } from './contract.js';
import type { LevelScene } from './scene.js';

export interface PlateView {
  texture: Texture;
  /** Plate coordinates from screen ones: scale x, y and shift x, y, both in -1..1 space. */
  frame: [number, number, number, number];
  /** How much of it lies over the photograph: at rest it takes the place of the live one. */
  alpha: number;
  /** How much of it lies over the drawing or the meshes: only as far as it stands in for a level that is not there. */
  instead: number;
  feather: number;
}

/** Everything one frame needs. Weights and looks are already blended by the caller. */
export interface Shot {
  parent: LevelScene;
  child: LevelScene | null;
  parentWeight: number;
  childWeight: number;
  /** Set when the child is the first level seen inside the last. */
  portal: { window: number; flood: number } | null;
  bloom: number;
  occlusion: number;
  focus: { at: number; strength: number };
  modeFrom: Mode;
  modeTo: Mode;
  wipe: number;
  plates: PlateView[];
}
