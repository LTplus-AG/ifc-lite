/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pen colours for the DXF export (#12698). The writer stays R12 (see
 * `writer.ts`), and R12 has no lineweight: group 370 arrives with R2000. So
 * each ISO 128 weight class is written as its own ACI colour, the way a CAD
 * plot style table (CTB) assigns pens; the drawing-2d guide lists the table.
 */

import { aciToCss } from './aci-colors.js';

/** Weight class in mm and its ACI pen, thinnest first. */
const DXF_PENS: readonly { readonly weightMm: number; readonly aci: number }[] = [
  { weightMm: 0.13, aci: 8 },
  { weightMm: 0.18, aci: 1 },
  { weightMm: 0.25, aci: 7 },
  { weightMm: 0.35, aci: 3 },
  { weightMm: 0.5, aci: 4 },
  { weightMm: 0.7, aci: 6 },
  { weightMm: 1, aci: 5 },
];

const PEN_CSS = DXF_PENS.map((pen) => aciToCss(pen.aci));

/**
 * The pen of the weight class nearest `weightMm`, as the CSS colour the writer
 * takes. An exact tie (within float noise) goes to the thinner class.
 */
function dxfPenColor(weightMm: number): string {
  let best = 0;
  for (let i = 1; i < DXF_PENS.length; i++) {
    if (Math.abs(DXF_PENS[i].weightMm - weightMm) < Math.abs(DXF_PENS[best].weightMm - weightMm) - 1e-9) best = i;
  }
  return PEN_CSS[best];
}

export type DrawingDxfColor = (appearance: string, weightMm: number) => string;

export function drawingDxfColor(plotPenColors: boolean): DrawingDxfColor {
  return plotPenColors
    ? (_appearance, weightMm) => dxfPenColor(weightMm)
    : (appearance) => appearance;
}
