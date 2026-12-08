/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SymbolicDrawingLine } from './symbolic-drawing-lines.js';
import type { FlatSymbolic } from './symbolic-flat.js';

/** A symbolic line of an IfcGridAxis, carrying the axis's AxisTag (#12776). */
export type GridAxisLine = SymbolicDrawingLine & { gridTag?: string };

/** The bubble outline the symbolic stream writes beside each tag (U+25EF); the tag is the other text. */
const BUBBLE_GLYPH = '◯';

/**
 * Stamps each IfcGridAxis line of an `'all'`-mode flatten with its AxisTag. The stream
 * carries the tag only as a text owned by the axis, one beside each bubble, and the
 * drawing's line builder keeps no texts.
 */
export function tagGridAxisLines(flat: FlatSymbolic, lines: SymbolicDrawingLine[]): void {
  const tags = new Map<number, string>();
  for (let i = 0; i < flat.textOwner.length; i++) {
    if (flat.typeNames[flat.textType[i]] !== 'IfcGridAxis') continue;
    const content = flat.textContent[i];
    if (content !== BUBBLE_GLYPH && !tags.has(flat.textOwner[i])) tags.set(flat.textOwner[i], content);
  }
  if (tags.size === 0) return;
  for (const line of lines) {
    const tag = line.ifcType === 'IfcGridAxis' && line.entityId !== undefined ? tags.get(line.entityId) : undefined;
    if (tag !== undefined) (line as GridAxisLine).gridTag = tag;
  }
}
