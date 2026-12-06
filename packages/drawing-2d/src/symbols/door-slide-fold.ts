/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Plan linework of sliding and folding doors (#12632). It is built in the
 * door's local frame: `u` runs along the opening (local X, left = -X as for
 * swing doors), `v` to the local +Y side, where the operation is drawn so it
 * stays off the leaf line.
 */

import type { Line2D, Point2D } from '../types.js';

/** Maps local (u, v) to the sheet, from the opening centre. */
type Local = (u: number, v: number) => Point2D;

function localFrame(center: Point2D, wallDir: Point2D, swingDir: Point2D): Local {
  return (u, v) => ({
    x: center.x + wallDir.x * u + swingDir.x * v,
    y: center.y + wallDir.y * u + swingDir.y * v,
  });
}

/** An arrow at offset `v` from `from` to `to` (local u), with its head at `to`. */
function arrow(at: Local, from: number, to: number, v: number, head: number): Line2D[] {
  const tip = at(to, v);
  const back = to + Math.sign(from - to) * head;
  return [
    { start: at(from, v), end: tip },
    { start: at(back, v + head / 2), end: tip },
    { start: at(back, v - head / 2), end: tip },
  ];
}

/**
 * The leaf across the opening and an arrow beside it in the slide direction
 * (`slide` -1 = to the left). A double sliding door has two leaves meeting at
 * the centre, each with an arrow pointing away from it.
 */
export function slidingDoorLines(
  center: Point2D,
  width: number,
  wallDir: Point2D,
  swingDir: Point2D,
  slide: 1 | -1 | 'both',
): Line2D[] {
  const at = localFrame(center, wallDir, swingDir);
  const half = width / 2;
  const [v, head] = [width * 0.15, width * 0.1];
  if (slide === 'both') {
    return [
      { start: at(-half, 0), end: at(0, 0) },
      { start: at(0, 0), end: at(half, 0) },
      ...arrow(at, -width * 0.1, -width * 0.4, v, head),
      ...arrow(at, width * 0.1, width * 0.4, v, head),
    ];
  }
  return [
    { start: at(-half, 0), end: at(half, 0) },
    ...arrow(at, -slide * width * 0.3, slide * width * 0.3, v, head),
  ];
}

/** Panels of a folding door, drawn half folded against the jamb it folds to. */
export const FOLDING_PANEL_COUNT = 4;

/**
 * One connected zigzag of {@link FOLDING_PANEL_COUNT} equal panels, from the
 * jamb on the `fold` side (-1 = left) to the centre of the opening, folded to
 * the local +Y side.
 */
export function foldingDoorLines(
  center: Point2D,
  width: number,
  wallDir: Point2D,
  swingDir: Point2D,
  fold: 1 | -1,
): Line2D[] {
  const at = localFrame(center, wallDir, swingDir);
  const panel = width / FOLDING_PANEL_COUNT;
  const step = width / (2 * FOLDING_PANEL_COUNT);
  const depth = Math.sqrt(panel * panel - step * step);
  const lines: Line2D[] = [];
  let from = at((fold * width) / 2, 0);
  for (let i = 1; i <= FOLDING_PANEL_COUNT; i++) {
    const to = at(fold * (width / 2 - i * step), i % 2 === 1 ? depth : 0);
    lines.push({ start: from, end: to });
    from = to;
  }
  return lines;
}
