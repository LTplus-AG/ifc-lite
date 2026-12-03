/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which way a sheet's north arrow points (#12571).
 *
 * A plan is drawn project +Y up. The model's IfcGeometricRepresentationContext
 * TrueNorth is the direction of true north in that XY plane, so the arrow is
 * turned from "up" to TrueNorth: clockwise, in degrees, which is the sense of
 * an SVG `rotate()` and of the canvas `rotate()` the on-screen preview uses.
 * The preview and the export both resolve the arrow through
 * {@link resolveNorthArrow}, so they cannot disagree.
 */

import type { NorthArrowConfig } from './scale-bar-types.js';

/**
 * Clockwise degrees (-180, 180] from sheet-up (project +Y) to a TrueNorth
 * vector: (0, 1) is 0, (1, 0) is 90 (north to the right), (-1, 0) is -90.
 * Absent, non-finite or zero-length vectors give 0, the arrow's default.
 */
export function northArrowRotationFromTrueNorth(trueNorth: { x: number; y: number } | undefined | null): number {
  if (!trueNorth || !Number.isFinite(trueNorth.x) || !Number.isFinite(trueNorth.y)) return 0;
  if (trueNorth.x === 0 && trueNorth.y === 0) return 0;
  const degrees = (Math.atan2(trueNorth.x, trueNorth.y) * 180) / Math.PI;
  const rounded = Math.round(degrees * 1000) / 1000;
  return rounded === -180 ? 180 : rounded + 0; // + 0 turns -0 into 0
}

/**
 * The north arrow a drawing is printed with. Only a plan (`isPlan`) follows
 * the model's TrueNorth: a section or elevation looks sideways, where a plan
 * north has no meaning, so it keeps the stored arrow. A rotation the user set
 * (`rotationManual`, or any nonzero stored rotation) always wins.
 */
export function resolveNorthArrow(
  arrow: NorthArrowConfig,
  view: { isPlan: boolean; trueNorth?: { x: number; y: number } | null },
): NorthArrowConfig {
  if (!view.isPlan || arrow.rotationManual === true || arrow.rotation !== 0) return arrow;
  const rotation = northArrowRotationFromTrueNorth(view.trueNorth);
  return rotation === arrow.rotation ? arrow : { ...arrow, rotation };
}
