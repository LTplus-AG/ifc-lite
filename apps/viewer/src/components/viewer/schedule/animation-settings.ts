/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Boot-light 4D schedule animation settings types and defaults, separated from
 * `schedule-animator.ts` / `schedule-animator-phase.ts` so `playbackSlice`
 * does not pull frame evaluation into the initial startup bundle.
 */

export type RGBA = [number, number, number, number];

/**
 * All IfcTaskTypeEnum values (IFC4) plus an extra `PREPARATION` slot that
 * applies to every task during its look-ahead window, regardless of type.
 */
export type TaskPaletteKey =
  | 'ATTENDANCE' | 'CONSTRUCTION' | 'DEMOLITION' | 'DISMANTLE'
  | 'DISPOSAL' | 'INSTALLATION' | 'LOGISTIC' | 'MAINTENANCE'
  | 'MOVE' | 'OPERATION' | 'REMOVAL' | 'RENOVATION'
  | 'USERDEFINED' | 'NOTDEFINED'
  | 'PREPARATION'
  | 'COMPLETED';

export type TaskPalette = Record<TaskPaletteKey, RGBA>;

/**
 * Task-type palette aligned with Synchro's default conventions.
 *
 * RGB channels are chosen for decent contrast on both light and dark
 * viewport backgrounds; **alpha is 1.0 for task-type entries** because the
 * per-frame `paletteIntensity` setting (not the palette) is how users dial
 * how strongly the override paints over the real material.
 */
export const DEFAULT_PALETTE: TaskPalette = {
  CONSTRUCTION: [0.34, 0.76, 0.39, 1.0],
  INSTALLATION: [0.40, 0.60, 0.95, 1.0],
  DEMOLITION:   [0.88, 0.27, 0.27, 1.0],
  DISMANTLE:    [0.97, 0.55, 0.16, 1.0],
  REMOVAL:      [0.86, 0.40, 0.25, 1.0],
  DISPOSAL:     [0.55, 0.35, 0.18, 1.0],
  RENOVATION:   [0.62, 0.42, 0.88, 1.0],
  MAINTENANCE:  [0.92, 0.80, 0.22, 1.0],
  LOGISTIC:     [0.32, 0.78, 0.85, 1.0],
  MOVE:         [0.58, 0.66, 0.90, 1.0],
  OPERATION:    [0.45, 0.80, 0.58, 1.0],
  ATTENDANCE:   [0.75, 0.75, 0.80, 1.0],
  USERDEFINED:  [0.55, 0.72, 0.86, 1.0],
  NOTDEFINED:   [0.70, 0.70, 0.70, 1.0],
  PREPARATION:  [0.15, 0.17, 0.22, 0.55],
  COMPLETED:    [0.55, 0.58, 0.62, 0.25],
};

/** Distinguishable lifecycle phase names reported per animation frame. */
export type LifecyclePhase =
  | 'upcoming-far'
  | 'upcoming-preparation'
  | 'active-ramp-in'
  | 'active'
  | 'active-settling'
  | 'complete'
  | 'removal-active'
  | 'removal-complete';

export interface AnimationSettings {
  /** Days before task start that the preparation ghost is shown. */
  preparationDays: number;
  /** Fraction of the task window used for the ramp-in (0..0.5). */
  rampInFraction: number;
  /** Fraction of the task window used for the settling fade (0..0.5). */
  fadeOutFraction: number;
  /** Show ghost-blue preparation outline during the look-ahead window. */
  showPreparationGhost: boolean;
  /** Apply task-type colour during active phase. */
  colorizeByTaskType: boolean;
  /** 0 = no palette override; 1 = full palette alpha. */
  paletteIntensity: number;
  /** Animate DEMOLITION / DISMANTLE / REMOVAL / DISPOSAL as inverted fade. */
  animateDemolition: boolean;
  /** Hide products whose task hasn't started and isn't in the preparation window. */
  hideBeforePreparation: boolean;
  /** Hide products that have NO controlling task in the active schedule. */
  hideUntaskedProducts: boolean;
  /** Apply the COMPLETED palette tint to products whose task has finished. */
  showCompletedTint: boolean;
  /** RGBA palette indexed by TaskPaletteKey. Defaults to DEFAULT_PALETTE. */
  palette: TaskPalette;
}

export const DEFAULT_ANIMATION_SETTINGS: AnimationSettings = {
  preparationDays: 2,
  rampInFraction: 0.08,
  fadeOutFraction: 0.10,
  showPreparationGhost: false,
  colorizeByTaskType: false,
  paletteIntensity: 0,
  animateDemolition: true,
  hideBeforePreparation: true,
  hideUntaskedProducts: true,
  showCompletedTint: false,
  palette: DEFAULT_PALETTE,
};
