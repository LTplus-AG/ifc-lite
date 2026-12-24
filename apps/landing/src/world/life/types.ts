/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/** What a level hands over so that its picture lives while the visitor stands still. See README.md beside this file. */
import type { PerspectiveCamera, Scene } from 'three';

interface LifeFrame {
  /** Seconds lived: runs only while awake, slows down before sleep, never jumps. */
  time: number;
  dt: number;
  /** Share of the effect to show, 0 to 1. It fades with the distance from the rest pose. */
  strength: number;
  /**
   * Pointer over the picture, eased, x and y in -1..1 with y up. `near` is 1 while there is one and falls to 0 when it
   * leaves; on touch screens it stays 0.
   */
  pointer: { x: number; y: number; near: number };
  /** The level's own camera, in level units. */
  camera: PerspectiveCamera;
}

export interface Life {
  /**
   * Level units. Everything in it writes into one layer over the picture: rgb is scene-linear light that is added, alpha
   * the share of the picture that stays (1 leaves it alone, 0 covers it, 0.4 is a shadow). Use `overlay` for materials.
   */
  scene: Scene;
  /** Resolution of the layer against the picture, for soft effects. Default 1. */
  share?: number;
  update(frame: LifeFrame): void;
  dispose(): void;
}

/** What the engine knows about a moment. */
export interface Moment {
  /** performance.now() */
  now: number;
  /** Distance of the shown level from its rest pose. */
  t: number;
  /** Pointer in fractions of the canvas from its top left corner, null when there is none. */
  place: { x: number; y: number } | null;
  /** The visitor asked for no motion. */
  still: boolean;
}
